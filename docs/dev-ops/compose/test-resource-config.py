"""Validate resolved Compose resource contracts with synthetic configuration."""
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import tempfile
import unittest

COMPOSE = Path(__file__).resolve().parent
FIXTURE = {
    "POSTGRES_DB": "synthetic", "POSTGRES_USER": "synthetic",
    "POSTGRES_PASSWORD": "synthetic-db", "REDIS_PASSWORD": "synthetic-cache",
    "APP_IMAGE": "synthetic:local", "PUBLIC_IP": "192.0.2.10",
    "CUSTOMER_ENTRY_PUBLIC_ORIGIN": "https://192.0.2.10",
    "APP_UID": "10001", "APP_GID": "10001", "IDENTITY_KEY_DIR": "/synthetic/keys",
    "RELEASE_DIR": "/synthetic/release",
    "JAVA_TOOL_OPTIONS": "-Duser.timezone=Asia/Shanghai -Xmx900m",
    "JDK_JAVA_OPTIONS": "-Xss8m", "_JAVA_OPTIONS": "-Xmx900m",
}
MIB = 1024**2


def resolve_config(*files, development=False):
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "compose.env"
        values = {}
        if development:
            for line in (COMPOSE.parent / "env/dev.env.example").read_text().splitlines():
                if line and not line.startswith("#") and "=" in line:
                    key, value = line.split("=", 1)
                    values[key] = value
        if "scratch" in files:
            values["APP_SCRATCH_HOST_DIR"] = "/synthetic/scratch"
        path.write_text("".join(f"{key}={value}\n" for key, value in (FIXTURE | values).items()))
        env = {key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ}
        command = ["docker", "compose", "--env-file", str(path)]
        for file in files:
            command += ["-f", str(COMPOSE / f"docker-compose-{file}.yml")]
        subprocess.run(command + ["config", "--quiet"], env=env, check=True)
        config = subprocess.check_output(command + ["config", "--format", "json"], env=env)
        return json.loads(config)


def resolve(*files, development=False):
    return resolve_config(*files, development=development)["services"]


class ResourceContract(unittest.TestCase):
    def test_only_the_gateway_can_hold_the_trusted_entry_address(self):
        config = resolve_config("ip")
        services = config["services"]
        gateway = services["gateway"]["networks"]
        self.assertEqual({"entry"}, set(gateway))
        self.assertEqual({"app", "gateway"}, {name for name, service in services.items() if "entry" in service["networks"]})
        self.assertIn("default", services["app"]["networks"])
        address = gateway["entry"]["ipv4_address"]
        self.assertEqual(address, services["app"]["environment"]["CUSTOMER_ENTRY_TRUSTED_PROXIES"])
        pool, = config["networks"]["entry"]["ipam"]["config"]
        self.assertNotEqual(pool["gateway"], address)
        self.assertIn(ipaddress.ip_address(address), ipaddress.ip_network(pool["subnet"]))
        self.assertNotIn(ipaddress.ip_address(address), ipaddress.ip_network(pool["ip_range"]))

    def test_renew_retries_pending_reload_outside_serving_container(self):
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            for name in ("renew-ip-certificate.sh", "reload-ip-gateway.sh"):
                shutil.copy2(COMPOSE / name, work / name)
            pending = work / "letsencrypt/.caddy-reload-pending"
            pending.parent.mkdir()
            docker = work / "docker"
            docker.write_text("""#!/bin/sh
case "$1:$2" in
  compose:run) exit 0 ;;
  compose:ps) echo live-gateway ;;
  inspect:--format) echo sha256:running-image ;;
  exec:live-gateway) test "$3 $4" = 'printenv PUBLIC_IP' && echo 192.0.2.10 ;;
  run:--rm) printf '%s\n' "$@" > maintenance-args; exit "$RELOAD_EXIT" ;;
  *) exit 99 ;;
esac
""")
            docker.chmod(0o755)
            env = dict(os.environ, PATH=f"{work}:{os.environ['PATH']}", RELOAD_EXIT="1")
            renew = ["sh", str(work / "renew-ip-certificate.sh")]
            subprocess.run(renew, cwd=work, env=env, check=True)
            self.assertFalse((work / "maintenance-args").exists())
            pending.touch()
            self.assertNotEqual(0, subprocess.run(renew, cwd=work, env=env).returncode)
            self.assertTrue(pending.exists())
            subprocess.run(renew, cwd=work, env=dict(env, RELOAD_EXIT="0"), check=True)
            self.assertFalse(pending.exists())
            args = (work / "maintenance-args").read_text().splitlines()
            self.assertEqual("container:live-gateway", args[args.index("--network") + 1])
            self.assertEqual("live-gateway:ro", args[args.index("--volumes-from") + 1])
            self.assertEqual("96m", args[args.index("--memory") + 1])
            self.assertIn("sha256:running-image", args)
            self.assertTrue(any("caddy reload --force" in arg for arg in args))

    def test_gateway_only_extends_package_multipart_body_deadline(self):
        caddyfile = (COMPOSE / "Caddyfile.ip").read_text()
        self.assertRegex(caddyfile, r"(?m)^\s*read_body 30s$")
        package = re.search(r"(?ms)^  @packageUpload \{\n(.*?)^  }", caddyfile).group(1)
        self.assertIn("path /api/order-packages /api/order-packages/*", package)
        self.assertIn("method POST PUT", package)
        self.assertIn("header Content-Type multipart/form-data*", package)
        self.assertEqual(["max_size 65MiB", "read_timeout 90s"], [
            line.strip() for line in re.search(r"(?ms)^  request_body @packageUpload \{\n(.*?)^  }", caddyfile).group(1).splitlines()
        ])
        self.assertEqual(1, len(re.findall(r"(?m)^\s*read_timeout\b", caddyfile)))

    def test_app_entrypoint_prepares_local_scratch_for_disabled_mount(self):
        dockerfile = COMPOSE.parents[2] / "WuhouCake-bootstrap/Dockerfile"
        entrypoint = json.loads(next(line.removeprefix("ENTRYPOINT ") for line in dockerfile.read_text().splitlines()
                                     if line.startswith("ENTRYPOINT ")))
        with tempfile.TemporaryDirectory() as work:
            java = Path(work) / "java"
            java.write_text('#!/bin/sh\nprintf "%s\\n" "$1"\n')
            java.chmod(0o700)
            for index, value in enumerate((None, "false", "FALSE", "off", "0", " no ")):
                with self.subTest(value=value):
                    scratch = Path(work) / f"scratch-{index}"
                    shell, flags, script, arg0 = entrypoint
                    script = script.replace("/tmp/wuhoucake-app", shlex.quote(str(scratch)))
                    env = os.environ | {"PATH": f"{work}:{os.environ['PATH']}"}
                    env.pop("APP_SCRATCH_REQUIRE_MOUNT", None)
                    if value is not None:
                        env["APP_SCRATCH_REQUIRE_MOUNT"] = value
                    result = subprocess.check_output([shell, flags, script, arg0], env=env, text=True)
                    self.assertEqual(f"-Djava.io.tmpdir={scratch}", result.strip())
                    self.assertEqual(0o700, scratch.stat().st_mode & 0o777)

    def test_production_database_and_cache_budgets_agree(self):
        standard = resolve("environment")
        ip = resolve("ip")
        for name, memory in (("postgres", 256), ("redis", 96)):
            for config in (standard, ip):
                service = config[name]
                self.assertEqual(memory * MIB, int(service["mem_limit"]))
                self.assertGreater(float(service["cpus"]), 0)
                self.assertIn(int(service["pids_limit"]), range(16, 129))
            for setting in ("mem_limit", "cpus", "pids_limit"):
                self.assertEqual(standard[name][setting], ip[name][setting])
        for config in (standard, ip):
            self.assertIn("max_connections=24", config["postgres"]["command"])
            self.assertIn("shared_buffers=64MB", config["postgres"]["command"])
            self.assertIn("work_mem=2MB", config["postgres"]["command"])
            self.assertIn("temp_file_limit=64MB", config["postgres"]["command"])
            cache = config["redis"]
            for argument in ("--appendonly", "yes", "--maxmemory", "32mb", "noeviction"):
                self.assertIn(argument, cache["command"])
            self.assertTrue(any(v["source"] == "redis-data" and v["target"] == "/data"
                                for v in cache["volumes"]))
        steady = sum(int(config["mem_limit"]) for name, config in ip.items() if name != "certbot")
        self.assertLessEqual(steady, 0.85 * 1.6 * 1024 * MIB)

    def test_development_has_separate_budgets_and_loopback_ports(self):
        for example in (False, True):
            services = resolve("environment", "environment-dev", development=example)
            for name, production in (("postgres", 256), ("redis", 96)):
                self.assertGreater(int(services[name]["mem_limit"]), production * MIB)
                self.assertEqual("127.0.0.1", services[name]["ports"][0]["host_ip"])
            self.assertIn("max_connections=40", services["postgres"]["command"])

    def test_production_app_has_optional_scratch_mount_and_stays_off_public_interfaces(self):
        target = "/tmp/wuhoucake-app"
        for base in ("app", "ip"):
            with self.subTest(base=base):
                app = resolve(base)["app"]
                self.assertNotIn(target, [volume["target"] for volume in app["volumes"]])
                self.assertNotIn("APP_SCRATCH_REQUIRE_MOUNT", app["environment"])
                self.assertEqual("127.0.0.1", app["ports"][0]["host_ip"])
            mounted = resolve(base, "scratch")["app"]
            self.assertEqual("true", mounted["environment"]["APP_SCRATCH_REQUIRE_MOUNT"])
            volume = next(volume for volume in mounted["volumes"] if volume["target"] == target)
            self.assertEqual("/synthetic/scratch", volume["source"])
            self.assertEqual("bind", volume["type"])
            # Compose versions may omit false values from the resolved JSON.
            self.assertFalse(volume.get("bind", {}).get("create_host_path", False))

    def test_ip_app_only_mounts_the_status_summary(self):
        services = resolve("ip")
        app = services["app"]
        target = "/run/wuhou-server-status"
        status = next(mount for mount in app["volumes"] if mount["target"] == target)
        self.assertTrue(status["read_only"])
        self.assertFalse(status.get("bind", {}).get("create_host_path", False))
        self.assertTrue(status["source"].endswith("/maintenance/server-status"))
        self.assertEqual(target + "/status.json", app["environment"]["WUHOU_SERVER_STATUS_FILE"])
        self.assertNotIn(target, [mount["target"] for mount in services["image-worker"].get("volumes", [])])

    def test_compose_does_not_accept_inherited_jvm_overrides(self):
        for services in (resolve("app"), resolve("ip")):
            app = services["app"]["environment"]
            options = shlex.split(app["JAVA_TOOL_OPTIONS"])
            for required in ("-Xmx256m", "-XX:MaxMetaspaceSize=136m",
                             "-XX:MaxDirectMemorySize=24m", "-XX:ReservedCodeCacheSize=48m",
                             "-Xss512k", "-XX:ActiveProcessorCount=2"):
                self.assertIn(required, options)
            self.assertNotIn("-Xmx900m", options)
            worker = services["image-worker"]
            self.assertIn("-Xmx24m", worker["entrypoint"])
            for name in ("JDK_JAVA_OPTIONS", "_JAVA_OPTIONS"):
                self.assertFalse(app.get(name))
                self.assertFalse((worker.get("environment") or {}).get(name))
            self.assertFalse((worker.get("environment") or {}).get("JAVA_TOOL_OPTIONS"))


if __name__ == "__main__":
    unittest.main()
