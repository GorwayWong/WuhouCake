"""从 IP 部署宿主机验证网关可用性，记录内存回收和 I/O 压力。"""

import argparse
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import subprocess
import syslog
import tempfile
import time


ROOT = Path(__file__).resolve().parent
MAINTENANCE = ROOT / "maintenance"
STATE = MAINTENANCE / "gateway-health.json"
GATEWAY = "wuhou-ip-gateway-1"
MIB = 1024 * 1024


def report(message, priority=syslog.LOG_WARNING):
    syslog.syslog(priority, message)
    print(message, flush=True)


def inspect_gateway():
    # 从宿主机取运行信息，不在内存紧张的网关内创建额外进程。
    template = ('{{.Id}} {{.State.Status}} {{.State.Pid}} {{.State.StartedAt}} {{.HostConfig.Memory}} '
                '{{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}}')
    fields = subprocess.check_output(["docker", "inspect", "--format", template, GATEWAY],
                                     text=True, timeout=5, stderr=subprocess.DEVNULL).split()
    identifier, status, pid, started, limit, project, service = fields
    if (project, service) != ("wuhou-ip", "gateway") or status != "running" or int(pid) <= 0:
        raise ValueError("gateway unavailable")
    return {"container": identifier, "started": started, "pid": int(pid), "limit": int(limit)}


def pressure(pid):
    group = Path(f"/proc/{pid}/cgroup").read_text().strip()
    if not group.startswith("0::/") or group == "0::/":
        raise ValueError("cgroup v2 required")
    root = Path("/sys/fs/cgroup") / group[4:]
    events = dict(line.split() for line in (root / "memory.events").read_text().splitlines())
    stats = dict(line.split() for line in (root / "memory.stat").read_text().splitlines())
    io = (root / "io.pressure").read_text().splitlines()[0].split()
    return {"current": int((root / "memory.current").read_text()), "anon": int(stats["anon"]),
            "file": int(stats["file"]), "max": int(events["max"]), "oom": int(events["oom_kill"]),
            "refault": int(stats["workingset_refault_file"]), "io10": float(dict(v.split("=") for v in io[1:])["avg10"])}


def ready():
    try:
        body = subprocess.check_output(["curl", "--disable", "--noproxy", "*", "--fail", "--silent",
                                        "--max-time", "3", "--max-filesize", "8192",
                                        "http://127.0.0.1:8080/actuator/health/readiness"], timeout=5)
        data = json.loads(body)
        return isinstance(data, dict) and data.get("status") == "UP"
    except (ValueError, OSError, subprocess.SubprocessError):
        return False


def probe(address):
    # curl 的总期限覆盖握手和正文。证书错误、错误页面与网络超时分别记录。
    result = subprocess.run(["curl", "--disable", "--noproxy", "*", "--silent", "--connect-timeout", "3",
                             "--max-time", "4", "--max-filesize", "65536", "--connect-to",
                             f"{address}:443:127.0.0.1:443", "--write-out", "\n%{http_code}", f"https://{address}/"],
                            capture_output=True, timeout=6)
    if result.returncode == 28:
        return "timeout"
    if result.returncode:
        return f"curl_{result.returncode}"
    body, _, status = result.stdout.rpartition(b"\n")
    return "ok" if status == b"200" and b"<script" in body else "invalid_home"


def check_home(address):
    for attempt in range(1, 4):
        outcome = probe(address)
        if outcome not in ("timeout", "curl_7", "curl_52") or attempt == 3:
            return outcome, attempt
        time.sleep(2)


def alerts(current, previous):
    warnings = []
    if current["limit"] < 96 * MIB:
        warnings.append("limit_below_96m")
    if current["site"] != "ok":
        warnings.append(current["site"])
    if not current["ready"]:
        warnings.append("app_not_ready")
    if current["available"] < 128 * MIB:
        warnings.append("host_memory_low")
    if "max" not in current:
        warnings.append("pressure_unavailable")
    elif previous.get("started") == current["started"] and "max" in previous:
        hits = current["max"] - previous["max"]
        if current["oom"] > previous["oom"]:
            warnings.append("oom_kill")
        if hits > 0 and (current["io10"] >= 10 or current["refault"] - previous["refault"] >= 1024):
            warnings.append("reclaim_stall")
        elif hits >= 100:
            warnings.append("memory_limit_hits")
        # 只看 current 会把可回收的文件缓存误报为进程膨胀。
        if current["anon"] >= 56 * MIB and previous.get("anon", 0) >= 56 * MIB:
            warnings.append("anonymous_memory_high")
    return warnings


def save(data):
    with tempfile.NamedTemporaryFile(mode="w", dir=MAINTENANCE, delete=False) as stream:
        temp = Path(stream.name)
        try:
            json.dump(data, stream)
            stream.flush()
            os.fsync(stream.fileno())
            temp.replace(STATE)
        finally:
            temp.unlink(missing_ok=True)


def check(address):
    try:
        previous = json.loads(STATE.read_text())
        if not isinstance(previous, dict) or not all(isinstance(previous.get(k), int) for k in ("max", "oom", "refault", "anon")):
            previous = {}
    except (FileNotFoundError, ValueError):
        previous = {}
    current = inspect_gateway()
    current["time"] = int(time.time())
    current["site"], current["attempts"] = check_home(address)
    current["ready"] = ready()
    meminfo = dict(line.split(":", 1) for line in Path("/proc/meminfo").read_text().splitlines())
    current["available"] = int(meminfo["MemAvailable"].split()[0]) * 1024
    try:
        current.update(pressure(current["pid"]))
    except (OSError, ValueError, KeyError, IndexError):
        pass
    current["alerts"] = alerts(current, previous)
    save(current)
    if current["alerts"] and current["alerts"] != previous.get("alerts"):
        report("gateway_alert " + json.dumps(current, separators=(",", ":")))
    elif not current["alerts"] and previous.get("alerts"):
        report("gateway_recovered", syslog.LOG_NOTICE)
    elif current["attempts"] > 1 and current["site"] == "ok":
        report(f"gateway_transient attempts={current['attempts']}", syslog.LOG_NOTICE)
    return current


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("address", type=ipaddress.IPv4Address)
    options = parser.parse_args()
    syslog.openlog("wuhou-gateway")
    os.umask(0o077)
    try:
        with (MAINTENANCE / "gateway-health.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return int(bool(check(options.address)["alerts"]))
    except BlockingIOError:
        return 0
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as failure:
        report("gateway_probe_failed " + type(failure).__name__)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
