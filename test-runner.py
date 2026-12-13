#!/usr/bin/python3
"""Disposable mocked tests: no real package, service, account or cron changes."""
import importlib.machinery
import json
import os
import sys
import tarfile
import tempfile
from pathlib import Path
from types import SimpleNamespace

sys.dont_write_bytecode = True
m = importlib.machinery.SourceFileLoader("cockpit_settings_test", str(Path(__file__).with_name("cockpit-settings-runner"))).load_module()

with tempfile.TemporaryDirectory(prefix="cockpit-settings-test-") as folder:
    root = Path(folder)
    m.STATE, m.LOGS, m.RUN, m.CRON = root / "state", root / "logs", root / "run", root / "cron"
    m.osinfo = lambda: {"id": "ubuntu", "version": "26.04", "name": "Ubuntu", "host": "test"}
    m.shutil.which = lambda cmd: "/usr/bin/do-release-upgrade"
    m.shutil.disk_usage = lambda p: SimpleNamespace(free=12 * 1024**3)
    m.systemctl = lambda *args: "inactive"
    calls = []
    hold = [False]
    offered = ["26.10"]
    def fake_capture(args, timeout=180, limit=65536):
        calls.append(("capture", args))
        if args[0] == "dpkg":
            return 0, ""
        if args[0] == "apt-mark":
            return 0, "held-package\n" if hold[0] else ""
        if args[0] == "do-release-upgrade":
            return 0, f"New release '{offered[0]}' available.\n"
        if "--simulate" in args:
            return 0, "0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n"
        return 0, "Updated indexes\n"
    def fake_execute(args, log, timeout=None):
        calls.append(("execute", args))
        log.write("simulated command\n")
    m.capture, m.execute = fake_capture, fake_execute

    summary = m.updates_info()
    assert summary["upgraded"] == 0 and summary["new"] == 0 and summary["held"] == 0 and summary["complete"]
    def updates_capture(args, timeout=180, limit=65536):
        return 0, ("Inst example [1.0] (2.0 Ubuntu:stable [amd64])\n"
                   "Inst new-dependency (3.0 Ubuntu:stable [amd64])\n"
                   "1 upgraded, 1 newly installed, 0 to remove and 2 not upgraded.\n")
    m.capture = updates_capture
    summary = m.updates_info()
    assert summary["upgraded"] == 1 and summary["new"] == 1 and summary["held"] == 2
    assert [p["name"] for p in summary["packages"]] == ["example", "new-dependency"]
    assert summary["packages"][0]["installed"] == "1.0" and summary["packages"][1]["action"] == "new dependency"
    m.capture = lambda *args, **kwargs: (1, "Could not read package lists")
    try:
        m.updates_info()
        raise AssertionError("failed simulation reported as no updates")
    except RuntimeError:
        pass
    m.capture = lambda *args, **kwargs: (0, "New release '26.10' available.\n")
    assert m.release_availability()["state"] == "available"
    m.capture = lambda *args, **kwargs: (1, "No new release found.\n")
    assert m.release_availability()["state"] == "none"
    m.capture = lambda *args, **kwargs: (1, "Failed to connect\nNo new release found.\n")
    assert m.release_availability()["state"] == "unknown"
    m.osinfo = lambda: {"id": "debian", "version": "12", "name": "Debian", "host": "test"}
    m.https_bytes = lambda *args, **kwargs: b"Version: 13.2\nCodename: trixie\n"
    assert m.release_availability()["state"] == "available"
    m.osinfo = lambda: {"id": "ubuntu", "version": "26.04", "name": "Ubuntu", "host": "test"}
    m.capture = fake_capture

    assert not m.schedule_info()["enabled"]
    m.schedule("enable", "02:45")
    assert m.schedule_info() == {"enabled": True, "time": "02:45"}
    original = m.CRON.read_text()
    m.CRON.write_text(original + "# externally edited\n")
    try:
        m.schedule("disable")
        raise AssertionError("modified schedule must be preserved")
    except RuntimeError:
        pass
    assert m.CRON.read_text() == original + "# externally edited\n"
    m.CRON.write_text(original)
    m.schedule("disable")
    assert not m.CRON.exists()
    other = root / "other-cron"
    other.write_text(original)
    m.CRON.symlink_to(other)
    try:
        m.schedule("disable")
        raise AssertionError("symlink schedule accepted")
    except RuntimeError:
        pass
    assert other.read_text() == original
    m.CRON.unlink()
    try:
        m.schedule("enable", "25:90")
        raise AssertionError("invalid schedule accepted")
    except RuntimeError:
        pass

    m.ensure()
    try:
        m.job("release", "26.10")
        raise AssertionError("release without preflight accepted")
    except RuntimeError:
        pass
    assert not any(a[0] == "execute" and a[1][0] == "do-release-upgrade" for a in calls)
    m.job("preflight")
    pre = json.loads((m.STATE / "preflight.json").read_text())
    assert pre["ready"] and pre["target"] == "26.10"
    m.job("release", "26.10")
    assert any(a[0] == "execute" and a[1] == ["do-release-upgrade", "-f", "DistUpgradeViewNonInteractive"] for a in calls)
    assert not (m.STATE / "preflight.json").exists()
    m.job("preflight")
    pre = json.loads((m.STATE / "preflight.json").read_text())
    pre["timestamp"] -= 3601
    m.write_json(m.STATE / "preflight.json", pre)
    before = len([a for kind, a in calls if kind == "execute" and a[0] == "do-release-upgrade"])
    try:
        m.job("release", "26.10")
        raise AssertionError("stale preflight accepted")
    except RuntimeError:
        pass
    assert len([a for kind, a in calls if kind == "execute" and a[0] == "do-release-upgrade"]) == before
    m.job("preflight")
    offered[0] = "27.04"
    try:
        m.job("release", "26.10")
        raise AssertionError("changed target accepted")
    except RuntimeError:
        pass
    assert len([a for kind, a in calls if kind == "execute" and a[0] == "do-release-upgrade"]) == before
    offered[0] = "26.10"

    m.job("scheduled")
    executed = [a for kind, a in calls if kind == "execute"]
    upgrade = next(a for a in executed if "--assume-yes" in a)
    assert "--no-remove" in upgrade and "--with-new-pkgs" in upgrade
    assert "--force-confold" in " ".join(upgrade)
    m.job("preview")
    assert any("--simulate" in a for kind, a in calls if kind == "execute")

    hold[0] = True
    m.job("preflight")
    pre = json.loads((m.STATE / "preflight.json").read_text())
    assert not pre["ready"] and any("Held packages" in e for e in pre["errors"])
    try:
        m.job("release", "26.10")
        raise AssertionError("blocked preflight accepted")
    except RuntimeError:
        pass
    hold[0] = False
    m.osinfo = lambda: {"id": "debian", "version": "13", "name": "Debian", "host": "test"}
    m.job("preflight")
    assert not json.loads((m.STATE / "preflight.json").read_text())["ready"]

    lock = m.take_lock()
    try:
        try:
            m.clear()
            raise AssertionError("clear allowed during active lock")
        except RuntimeError:
            pass
        try:
            m.job("update")
            raise AssertionError("overlapping job accepted")
        except RuntimeError:
            pass
        assert any(json.loads(p.read_text())["status"] == "skipped" for p in m.LOGS.glob("*.json"))
    finally:
        os.close(lock)
    outside = root / "outside"
    outside.write_text("keep")
    (m.LOGS / "20260101T010101Z-00000000.log").symlink_to(outside)
    (m.LOGS / "unrelated.txt").write_text("keep")
    assert m.clear()["removed"] > 0
    assert outside.read_text() == "keep" and (m.LOGS / "unrelated.txt").exists()
    assert (m.LOGS / "20260101T010101Z-00000000.log").is_symlink()

    fake_home = root / "home" / "tester"
    fake_home.mkdir(parents=True, exist_ok=True)
    class FakePassword:
        pw_name = "tester"
        pw_dir = str(fake_home)
        pw_uid = fake_home.stat().st_uid
        pw_gid = fake_home.stat().st_gid
    m.pwd.getpwuid = lambda uid: FakePassword()
    m.osinfo = lambda: {"id": "ubuntu", "version": "26.10", "name": "Ubuntu", "host": "test"}
    m.machine_id = lambda: "0123456789abcdef" * 2
    m.tree_lines = lambda base, depth, skip_top=(): "d etc\nf os-release\n"
    m.plugin_list = lambda home: "cockpit-settings\t0.1.2\n"
    m.apt_sources_text = lambda: "sources.list\thttps://example.test\n"
    assert "***:***@" in m.redact("deb https://user:pass@example.test stable main\n")
    assert m.redact("token=abc123\n") == "token=REDACTED\n"
    result = m.generate_extract(detailed=True)
    archive = Path(result["path"])
    assert archive.is_file() and result["size"] > 0 and result["user"] == "tester"
    assert archive.parent == root / "home" / "tester" / "system-extracts"
    if os.geteuid() == 0:
        assert archive.stat().st_uid == FakePassword.pw_uid
    with tarfile.open(archive, "r:gz") as tf:
        names = tf.getnames()
        assert {"manifest.json", "checksums.sha256", "installed-packages.txt", "folder-structure.txt",
                "apt-sources.txt", "configuration.json", "COMPARE.txt"} <= set(names)
        manifest = json.load(tf.extractfile("manifest.json"))
        assert manifest["user"] == "tester" and manifest["generator"] == "cockpit-settings " + m.VERSION
        assert b"https://example.test" in tf.extractfile("apt-sources.txt").read()
        assert b"d etc" in tf.extractfile("folder-structure.txt").read()
        inventory = json.load(tf.extractfile("configuration.json"))
        assert inventory["schema"] == 1
        assert manifest["systemName"] == inventory["systemName"] == "test"
        assert manifest["machineId"] == inventory["machineId"] == m.machine_id()
        assert manifest["createdAt"] == inventory["createdAt"] == result["createdAt"]
        assert result["name"].startswith(f"system-configuration-test_{m.machine_id()}_")
    legacy = archive.parent / "system-extract-20200101-000000-ab12.tar.gz"
    legacy.touch()
    assert [entry["name"] for entry in m.saved_extracts()] == [archive.name, legacy.name]
    m.OTHER_PATCHER = root / "other-patcher.json"
    assert m.other_patcher() is None
    m.OTHER_PATCHER.write_text(json.dumps({"name": "Nightly patch", "timer": "nightly.timer",
                                           "service": "nightly.service", "lock": "/run/lock/nightly.lock"}))
    assert m.other_patcher()["name"] == "Nightly patch"
    for bad in ({"name": "x", "timer": "x.service", "service": "x.service"},
                {"name": "x", "timer": "x.timer", "service": "x.service", "lock": "/tmp/x.lock"},
                {"name": "x", "timer": "../x.timer", "service": "x.service"}):
        m.OTHER_PATCHER.write_text(json.dumps(bad))
        try:
            m.other_patcher()
            raise AssertionError(f"accepted {bad}")
        except RuntimeError:
            pass
    m.OTHER_PATCHER.unlink()
    print("Mocked package, preflight, release gating, scheduling, overlap, log safety and system extract tests passed.")

# Moving over from the old name, Cockpit System: state and logs, schedule, Disable overrides.
with tempfile.TemporaryDirectory(prefix="cockpit-settings-migrate-") as folder:
    t = Path(folder)
    old_lib, old_log, old_etc = t / "var/lib/cockpit-system", t / "var/log/cockpit-system", t / "etc/cockpit-system"
    new_lib, new_log, new_etc = t / "var/lib/cockpit-settings", t / "var/log/cockpit-settings", t / "etc/cockpit-settings"
    (old_lib / "page-overrides").mkdir(parents=True)
    (old_lib / "page-overrides/x.override.json").write_text("{}")
    old_log.mkdir(parents=True)
    (old_log / "old.log").write_text("old")
    new_log.mkdir(parents=True)
    (new_log / "new.log").write_text("new")
    old_etc.mkdir(parents=True)
    (old_etc / "other-patcher.json").write_text("{}")
    m.LEGACY_DIRS = ((old_lib, new_lib), (old_log, new_log), (old_etc, new_etc))
    (t / "cron").mkdir()
    m.LEGACY_CRON, m.CRON = t / "cron/cockpit-system", t / "cron/cockpit-settings"
    m.LEGACY_CRON.write_text("# Managed by Cockpit System. Package updates only.\nSHELL=/bin/sh\n"
                             "PATH=/usr/sbin:/usr/bin:/sbin:/bin\nMAILTO=\"\"\n"
                             "30 3 * * * root /usr/local/sbin/cockpit-system-runner scheduled\n")
    m.osinfo = lambda: {"id": "ubuntu", "version": "24.04", "name": "Ubuntu", "host": "x"}
    m.OVERRIDES = t / "cockpit"
    m.OVERRIDES.mkdir()
    (m.OVERRIDES / "tool.override.json").write_text('{"conditions": [{"path-exists": "/nonexistent/disabled-by-cockpit-system"}]}')
    (m.OVERRIDES / "other.override.json").write_text('{"menu": {"index": {"order": 5}}}')
    assert m.page_disabled("tool"), "old marker still counts as disabled"
    result = m.migrate()
    assert not result["problems"], result
    assert not old_lib.exists() and (new_lib / "page-overrides/x.override.json").exists()
    assert not old_log.exists() and (new_log / "old.log").read_text() == "old" and (new_log / "new.log").read_text() == "new"
    assert not old_etc.exists() and (new_etc / "other-patcher.json").exists()
    assert not m.LEGACY_CRON.exists() and m.schedule_info() == {"enabled": True, "time": "03:30"}
    assert "disabled-by-cockpit-settings" in (m.OVERRIDES / "tool.override.json").read_text()
    assert (m.OVERRIDES / "other.override.json").read_text() == '{"menu": {"index": {"order": 5}}}'
    assert m.migrate() == {"done": [], "problems": []}, "running it again changes nothing"
    # A schedule changed by hand is left alone.
    m.CRON.unlink()
    m.LEGACY_CRON.write_text("0 1 * * * root something-else\n")
    assert m.migrate()["problems"] and m.LEGACY_CRON.exists() and not m.CRON.exists()
print("Migration from Cockpit System tests passed.")
