"""Run and monitor the IP deployment's local PostgreSQL backups."""

import argparse
from contextlib import contextmanager
from datetime import datetime, time, timedelta, timezone
import fcntl
import hashlib
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import selectors
import shutil
import signal
import socket
import ssl
import stat
import subprocess
import tempfile
from time import monotonic
from zoneinfo import ZoneInfo

BACKUPS = Path("backups")
MAINTENANCE = Path("maintenance")
STATUS = MAINTENANCE / "server-status" / "status.json"
COMPOSE = ("docker", "compose", "--env-file", ".env", "exec", "-T", "postgres")
GIB = 1024 ** 3
RESERVE = 2 * GIB
KINDS = ("daily", "predeploy")
NAME = re.compile(r"[0-9]{8}T[0-9]{12}Z")
SHOP_TIME = ZoneInfo("Asia/Shanghai")
INTEGRITY_MAX_AGE = timedelta(hours=26)


class BackupFailure(Exception):
    pass


def now():
    return datetime.now(timezone.utc)


def timestamp(value):
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)


def log(message, priority="notice"):
    print(message, flush=True)
    try:
        subprocess.run(("logger", "-t", "wuhou-backup", "-p", "user." + priority, "--", message),
                       stdin=subprocess.DEVNULL, check=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        print("wuhou-backup: 主机日志写入失败", flush=True)


def atomic_json(path, value):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, prefix=".status-", delete=False) as file:
        temporary = Path(file.name)
        try:
            json.dump(value, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def read_json(path):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return None


@contextmanager
def lock(name):
    with (MAINTENANCE / name).open("a") as file:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def disk_usage():
    stat = os.statvfs(BACKUPS)
    total = stat.f_blocks * stat.f_frsize
    if total <= 0:
        raise OSError("invalid backup filesystem size")
    return {"totalBytes": total, "availableBytes": max(0, min(total, stat.f_bavail * stat.f_frsize))}


def archive_paths(kind):
    directory = BACKUPS / kind
    try:
        paths = list(directory.iterdir())
    except FileNotFoundError:
        return []
    return sorted((path for path in paths if NAME.fullmatch(path.name)), reverse=True)


def archive_identity(path):
    identity = []
    for candidate in (path, path / "manifest.json", path / "database.dump"):
        try:
            entry = candidate.lstat()
        except FileNotFoundError:
            return None
        expected = stat.S_ISDIR if candidate == path else stat.S_ISREG
        if not expected(entry.st_mode):
            return None
        identity.append([entry.st_dev, entry.st_ino, entry.st_size, entry.st_mtime_ns, entry.st_ctime_ns])
    return identity


def check_archive(kind, path, deadline):
    identity = None
    try:
        identity = archive_identity(path)
        if identity is None:
            return {"identity": None, "state": "CORRUPT"}
        manifest = read_json(path / "manifest.json")
        verified = datetime.fromisoformat(manifest["verifiedAt"])
        if (verified.utcoffset() != timedelta(0) or verified > now() or manifest["kind"] != kind
                or type(manifest["bytes"]) is not int or manifest["bytes"] <= 0
                or manifest["bytes"] != identity[-1][2]
                or not re.fullmatch(r"[0-9a-f]{64}", manifest["sha256"])):
            return {"identity": identity, "state": "CORRUPT"}
        digest = hashlib.sha256()
        with (path / "database.dump").open("rb") as source:
            for block in iter(lambda: source.read(1024 * 1024), b""):
                if monotonic() >= deadline:
                    raise BackupFailure("INTEGRITY_TIMEOUT")
                digest.update(block)
        if archive_identity(path) != identity:
            return {"identity": identity, "state": "UNREADABLE"}
        if digest.hexdigest() != manifest["sha256"]:
            return {"identity": identity, "state": "CORRUPT"}
        return {"identity": identity, "state": "VALID",
                "backup": {key: manifest[key] for key in ("verifiedAt", "bytes")}}
    except (KeyError, TypeError, ValueError):
        return {"identity": identity, "state": "CORRUPT"}
    except OSError:
        return {"identity": identity, "state": "UNREADABLE"}


def integrity_file(kind):
    return MAINTENANCE / f"backup-integrity-{kind}.json"


def verify_archives(kind, deadline, verified=None):
    checked = {}
    for path in archive_paths(kind):
        entry = (verified or {}).get(path.name)
        checked[path.name] = entry if entry and current_entry(path, entry) == entry["state"] else check_archive(kind, path, deadline)
    atomic_json(integrity_file(kind), {"checkedAt": timestamp(now()), "archives": checked})
    return checked


def current_entry(path, entry):
    if not isinstance(entry, dict):
        return "UNREADABLE"
    try:
        if archive_identity(path) == entry["identity"]:
            return entry["state"]
    except (KeyError, OSError):
        pass
    return "UNREADABLE"


def integrity_status(kind, instant):
    try:
        report = read_json(integrity_file(kind))
        fresh = timedelta(0) <= instant - datetime.fromisoformat(report["checkedAt"]) <= INTEGRITY_MAX_AGE
        checked = report["archives"]
        if not isinstance(checked, dict):
            raise ValueError("invalid integrity report")
    except (KeyError, OSError, TypeError, ValueError):
        fresh, checked = False, {}
    latest = None
    corrupt = False
    unconfirmed = not fresh
    try:
        paths = archive_paths(kind)
    except OSError:
        return None, False, True
    for path in paths:
        entry = checked.get(path.name)
        state = current_entry(path, entry)
        if state == "CORRUPT":
            corrupt = True
        elif state == "VALID":
            if fresh and latest is None:
                try:
                    backup = entry["backup"]
                    verified = datetime.fromisoformat(backup["verifiedAt"])
                    if verified <= instant and type(backup["bytes"]) is int and backup["bytes"] > 0:
                        latest = backup
                    else:
                        unconfirmed = True
                except (KeyError, TypeError, ValueError):
                    unconfirmed = True
        else:
            unconfirmed = True
    return latest, corrupt, unconfirmed


def daily_required_since(instant):
    local = instant.astimezone(SHOP_TIME)
    due = datetime.combine(local.date(), time(3, 35), SHOP_TIME)
    return due if local >= due + timedelta(hours=1) else due - timedelta(days=1)


def collect(instant):
    disk = disk_usage()
    alerts = []
    integrity_alerts = []
    result = {"schema": 1, "observedAt": timestamp(instant), "disk": disk}
    if disk["availableBytes"] < 4 * GIB or disk["availableBytes"] * 100 < 15 * disk["totalBytes"]:
        alerts.append("DISK_LOW")
    for kind in KINDS:
        success, corrupt, unconfirmed = integrity_status(kind, instant)
        attempt = read_json(MAINTENANCE / f"backup-{kind}.json")
        result[kind] = {"latestAttempt": attempt, "lastSuccess": success}
        if corrupt:
            integrity_alerts.append(kind.upper() + "_BACKUP_CORRUPT")
        if unconfirmed:
            integrity_alerts.append(kind.upper() + "_INTEGRITY_UNCONFIRMED")
        if attempt and (attempt["state"] == "FAILED" or
                        (attempt["state"] == "RUNNING"
                         and instant - datetime.fromisoformat(attempt["startedAt"]) >= timedelta(minutes=25))):
            alerts.append(kind.upper() + "_FAILED")
        if kind == "daily" and (not success or
                                datetime.fromisoformat(success["verifiedAt"]) < daily_required_since(instant)):
            alerts.append("DAILY_OVERDUE")
    return result | {"alerts": alerts, "integrityAlerts": integrity_alerts}


def docker_output(*args):
    return subprocess.check_output(("docker", *args), timeout=6, text=True, stderr=subprocess.DEVNULL)


METRIC_ALERTS = ("WRITE_ERRORS", "STREAM_LIMIT", "LOGIN_LIMIT")
RUNTIME_ALERTS = ("SERVICE_DOWN", "SITE_DOWN", "TLS_EXPIRING", "METRICS_DOWN", *METRIC_ALERTS)


def prior_alerts(snapshot, field):
    values = snapshot.get(field)
    return {s for s in values if isinstance(s, str) and re.fullmatch("[A-Z_]{1,48}", s)} if isinstance(values, list) else set()


def runtime_health(previous, instant):
    alerts = []
    counters = {}
    prior = prior_alerts(previous, "alerts")
    errors = (OSError, ValueError, subprocess.SubprocessError, http.client.HTTPException)
    cert_checked = False
    try:
        services = ("app", "gateway", "image-worker", "postgres", "redis")
        states = docker_output("inspect", "--format",
                               "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} {{.State.OOMKilled}}",
                               *("wuhou-ip-" + service + "-1" for service in services)).splitlines()
        if len(states) != len(services) or any(
                line.split() != ["running", "healthy", "false"] and
                not (service == "gateway" and line.split() == ["running", "false"])
                for service, line in zip(services, states)):
            alerts.append("SERVICE_DOWN")
    except errors:
        alerts.append("SERVICE_DOWN")
    try:
        public_ip = '{{range .Config.Env}}{{if eq (index (split . "=") 0) "PUBLIC_IP"}}{{index (split . "=") 1}}{{end}}{{end}}'
        address = str(ipaddress.ip_address(docker_output("inspect", "--format", public_ip, "wuhou-ip-gateway-1").strip()))
        with socket.create_connection(("127.0.0.1", 443), timeout=4) as raw:
            with ssl.create_default_context().wrap_socket(raw, server_hostname=address) as tls:
                expiry = ssl.cert_time_to_seconds(tls.getpeercert().get("notAfter", ""))
                cert_checked = True
                if expiry - instant.timestamp() < 48 * 3600:
                    alerts.append("TLS_EXPIRING")
                tls.sendall(f"GET / HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n".encode())
                with http.client.HTTPResponse(tls) as response:
                    response.begin()
                    if response.status != 200 or b"<script" not in response.read(8192):
                        alerts.append("SITE_DOWN")
    except errors:
        alerts.append("SITE_DOWN")
        if not cert_checked and "TLS_EXPIRING" in prior:
            alerts.append("TLS_EXPIRING")

    # 采集失败、应用重启或采样间隔过长时，不用空计数宣告业务故障恢复。
    comparable = False
    try:
        body = docker_output("exec", "wuhou-ip-app-1", "wget", "-qO-", "http://127.0.0.1:8080/actuator/prometheus")
        counters = request_counts(body)
        old = previous.get("counters", {})
        if (isinstance(old, dict) and old.keys() == counters.keys()
                and 0 < instant.timestamp() - previous.get("sample", 0) <= 900
                and counters["start"] == old["start"] and all(0 <= old[k] <= v for k, v in counters.items())):
            comparable = True
            delta = {k: v - old[k] for k, v in counters.items()}
            if delta["writes"] >= 3:
                alerts.append("WRITE_ERRORS")
            if delta["streams"] >= 20 and delta["rejected"] > delta["streams"] * 0.05:
                alerts.append("STREAM_LIMIT")
            if delta["logins"] >= 5:
                alerts.append("LOGIN_LIMIT")
    except errors + (TypeError, OverflowError):
        alerts.append("METRICS_DOWN")
    if not comparable:
        alerts.extend(code for code in METRIC_ALERTS if code in prior)
    return {"sample": instant.timestamp(), "alerts": alerts, "counters": counters}


def request_counts(body):
    counts = dict(writes=0, streams=0, rejected=0, logins=0)
    has_requests = False
    for line in body.splitlines():
        if line.startswith("process_start_time_seconds "):
            counts["start"] = float(line.split()[1])
        if not line.startswith("http_server_requests_seconds_count{"):
            continue
        labels = dict(re.findall(r'(\w+)="([^"]*)"', line))
        uri, status = labels.get("uri", ""), labels.get("status", "")
        value = float(line.split()[-1])
        if not uri or not status or not value.is_integer() or value < 0:
            raise ValueError("invalid request count")
        has_requests = True
        n = int(value)
        if uri == "/api/orders/stream":
            counts["streams"] += n
            if status in ("429", "503"):
                counts["rejected"] += n
        elif uri == "/api/auth/login" and status == "429":
            counts["logins"] += n
        elif uri.startswith("/api/") and labels.get("method") in ("POST", "PUT", "PATCH", "DELETE") and status.startswith("5"):
            counts["writes"] += n
    if not has_requests or not math.isfinite(counts.get("start", 0)) or counts.get("start", 0) <= 0:
        raise ValueError("metrics unavailable")
    return counts


def saved_runtime(previous, instant):
    # 备份和探针共用状态文件。只继承已知字段，不能让损坏的旧状态阻断备份摘要。
    runtime = previous.get("runtime")
    if not isinstance(runtime, dict):
        runtime = {}
    sample = runtime.get("sample")
    counters = runtime.get("counters")
    alerts = prior_alerts(runtime, "alerts")
    if (type(sample) not in (float, int) or not 0 < sample <= instant.timestamp() + 30
            or not isinstance(runtime.get("alerts"), list) or not alerts.issubset(RUNTIME_ALERTS)
            or len(alerts) != len(runtime["alerts"])):
        return {"sample": 0, "alerts": sorted(prior_alerts(previous, "runtimeAlerts").intersection(RUNTIME_ALERTS)), "counters": {}}
    if (not isinstance(counters, dict) or set(counters) != {"writes", "streams", "rejected", "logins", "start"}
            or not all(type(v) in (float, int) and 0 <= v < 2**63 for v in counters.values())):
        counters = {}
    return {"sample": sample, "alerts": runtime["alerts"], "counters": counters}


def publish_status(probe=False):
    try:
        with lock("backup-status.lock"):
            try:
                previous = read_json(STATUS) if STATUS.is_file() and STATUS.stat().st_size <= 8192 else {}
            except (OSError, ValueError, RecursionError):
                previous = {}
            instant = now()
            current = collect(instant)
            if not isinstance(previous, dict):
                previous = {}
            runtime = saved_runtime(previous, instant)
            if probe:
                runtime = runtime_health(runtime, instant)
            current["runtime"] = runtime
            current["runtimeAlerts"] = list(runtime["alerts"])
            if instant.timestamp() - runtime["sample"] >= 900:
                current["runtimeAlerts"].append("PROBE_STALE")
            atomic_json(STATUS, current)
            active = set(current["alerts"] + current["integrityAlerts"] + current.get("runtimeAlerts", []))
            old = set().union(*(prior_alerts(previous, key) for key in ("alerts", "integrityAlerts", "runtimeAlerts")))
            for code in sorted(active - old):
                log("backup_alert=" + code, "warning")
            for code in sorted(old - active):
                log("backup_recovered=" + code)
    except BlockingIOError:
        pass


def write_dump(target):
    checksum = hashlib.sha256()
    size = 0
    if disk_usage()["availableBytes"] <= RESERVE:
        raise BackupFailure("DISK_RESERVE")
    with subprocess.Popen((*COMPOSE, "pg_dump", "-U", "wuhou", "-d", "wuhou", "--format=custom"),
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as process:
        deadline = monotonic() + 600
        try:
            with target.open("xb") as file, selectors.DefaultSelector() as selector:
                selector.register(process.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - monotonic()
                    if remaining <= 0 or not selector.select(remaining):
                        raise BackupFailure("DUMP_TIMEOUT")
                    chunk = os.read(process.stdout.fileno(), 1024 * 1024)
                    if not chunk:
                        break
                    if disk_usage()["availableBytes"] - len(chunk) < RESERVE:
                        raise BackupFailure("DISK_RESERVE")
                    file.write(chunk)
                    checksum.update(chunk)
                    size += len(chunk)
                if process.wait(timeout=max(0, deadline - monotonic())) or size == 0:
                    raise BackupFailure("DUMP_FAILED")
                file.flush()
                os.fsync(file.fileno())
        except subprocess.TimeoutExpired as failure:
            raise BackupFailure("DUMP_TIMEOUT") from failure
        finally:
            if process.poll() is None:
                process.kill()
    return size, checksum.hexdigest()


def verify_dump(target):
    try:
        with target.open("rb") as file:
            subprocess.run((*COMPOSE, "pg_restore", "--exit-on-error", "--file=/dev/null"),
                           stdin=file, check=True, timeout=600)
    except (OSError, subprocess.SubprocessError) as failure:
        raise BackupFailure("VERIFY_FAILED") from failure


def rotate(kind, checked, instant):
    paths = archive_paths(kind)
    states = {path: current_entry(path, checked.get(path.name)) for path in paths}
    keep_predeploy = 2 if any(state != "VALID" for state in states.values()) else 1
    good = [path for path in paths if states[path] == "VALID"]
    for position, path in enumerate(good, 1):
        expired = datetime.fromisoformat(checked[path.name]["backup"]["verifiedAt"]) < instant - timedelta(days=30)
        if kind == "daily" and position > 14 or kind == "predeploy" and (position > 5 or position > keep_predeploy and expired):
            shutil.rmtree(path)


def sync_directory(path):
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def create_archive(kind, directory, name, deadline):
    # After taking the common lock these directories have no active writer.
    for path in directory.glob(".partial-*"):
        if path.is_dir() and not path.is_symlink():
            shutil.rmtree(path)
    with tempfile.TemporaryDirectory(dir=directory, prefix=".partial-") as temporary:
        work = Path(temporary)
        dump = work / "database.dump"
        size, checksum = write_dump(dump)
        verify_dump(dump)
        completed = now()
        atomic_json(work / "manifest.json", {"kind": kind, "verifiedAt": timestamp(completed),
                                             "bytes": size, "sha256": checksum})
        sync_directory(work)
        work.rename(directory / name)
        sync_directory(directory)
        return check_archive(kind, directory / name, deadline)


def scan_history(kind, deadline, verified=None):
    try:
        return verify_archives(kind, deadline, verified)
    except BackupFailure as error:
        if str(error) != "INTEGRITY_TIMEOUT":
            raise
        log("backup_integrity_failed kind=" + kind + " code=INTEGRITY_TIMEOUT", "warning")
    except (OSError, ValueError):
        log("backup_integrity_failed kind=" + kind, "warning")
    return None


def backup(kind, deadline):
    directory = BACKUPS / kind
    private_directory(directory)
    started = now()
    name = started.strftime("%Y%m%dT%H%M%S%fZ")
    attempt = {"state": "RUNNING", "startedAt": timestamp(started), "finishedAt": None, "error": None}
    attempt_file = MAINTENANCE / f"backup-{kind}.json"
    atomic_json(attempt_file, attempt)
    failure = None
    entry = None
    try:
        entry = create_archive(kind, directory, name, deadline)
        if entry["state"] != "VALID":
            failure = "VERIFY_FAILED"
    except BackupFailure as error:
        failure = "VERIFY_FAILED" if str(error) == "INTEGRITY_TIMEOUT" else str(error)
    except OSError:
        failure = "STORAGE_FAILED"
    try:
        checked = scan_history(kind, deadline, {name: entry})
        if not failure and current_entry(directory / name, entry) != "VALID":
            failure = "VERIFY_FAILED"
        if not failure and checked is not None:
            try:
                rotate(kind, checked, now())
            except OSError:
                log("backup_rotation_failed kind=" + kind, "warning")
    except BackupFailure as error:
        failure = failure or str(error)
    attempt |= {"state": "FAILED" if failure else "SUCCESS", "finishedAt": timestamp(now()), "error": failure}
    atomic_json(attempt_file, attempt)
    log(f"backup_{attempt['state'].lower()} kind={kind}" + (f" code={failure}" if failure else ""),
        "warning" if failure else "notice")
    return bool(failure)


def maintain(action, deadline):
    if action == "verify":
        results = [scan_history(kind, deadline) for kind in KINDS]
        for kind, result in zip(KINDS, results):
            if result == {}:
                log("backup_verify_empty kind=" + kind)
        return any(result is None or any(entry["state"] != "VALID" for entry in result.values())
                   for result in results)
    failed = backup(action, deadline)
    if action == "daily":
        scan_history("predeploy", deadline)
    return failed


def terminate(_signal, _frame):
    raise BackupFailure("INTERRUPTED")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=(*KINDS, "status", "verify"), nargs="?", default="daily")
    action = parser.parse_args().action
    # Leave time for the caller's 1250-second predeploy timeout.
    deadline = monotonic() + 1220 if action == "predeploy" else float("inf")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGHUP, terminate)
    signal.signal(signal.SIGINT, terminate)
    try:
        private_directory(BACKUPS)
        private_directory(STATUS.parent)
        if action == "status":
            publish_status(probe=True)
            return 0
        with lock("backup.lock"):
            failed = maintain(action, deadline)
        try:
            publish_status()
        except (OSError, ValueError, KeyError, TypeError):
            log("backup_status_failed", "warning")
        return int(failed)
    except BlockingIOError:
        log(f"backup_lock_busy action={action}", "warning")
    except (OSError, ValueError, BackupFailure, KeyError, TypeError):
        log(f"backup_command_failed action={action}", "warning")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
