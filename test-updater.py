#!/usr/bin/python3
"""Exercise the GitHub updater with synthetic archives and disposable paths."""
import gzip
import hashlib
import importlib.machinery
import io
import json
import os
import sys
import tarfile
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
directory = Path(__file__).parent
r = importlib.machinery.SourceFileLoader("system_runner_update_test", str(directory / "cockpit-settings-runner")).load_module()
u = importlib.machinery.SourceFileLoader("system_ui_update_test", str(directory / "updater.py")).load_module()

def archive(version="0.1.2", extra=None):
    files = {n: ("new " + n).encode() for n in u.EXPECTED}
    files["VERSION"] = (version + "\n").encode()
    files["cockpit-settings-runner"] = f'#!/usr/bin/python3 -I\nVERSION = "{version}"\n'.encode()
    raw = io.BytesIO()
    with tarfile.open(fileobj=raw, mode="w") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo("cockpit-settings/" + name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        if extra:
            info = tarfile.TarInfo(extra)
            info.size = 1
            tar.addfile(info, io.BytesIO(b"x"))
    return gzip.compress(raw.getvalue())

with tempfile.TemporaryDirectory(prefix="cockpit-settings-updater-test-") as directory:
    root = Path(directory)
    packed = [archive()]
    def download(url, limit, timeout=30):
        if url.endswith("SHA256SUMS"):
            digest = hashlib.sha256(packed[0]).hexdigest()
            return f"{digest}  cockpit-settings-v0.1.2.tar.gz\n".encode()
        return packed[0]
    u.download = download
    u.DEST, u.BACKUPS = root / "user/plugin", root / "user/backups"
    u.DEST.mkdir(parents=True)
    for name in u.UI_FILES:
        (u.DEST / name).write_text("0.1.1\n" if name == "VERSION" else "old " + name)
    staged = u.prepare("v0.1.2")
    assert staged["version"] == "0.1.2"
    result = u.apply("v0.1.2", staged["stage"])
    assert (u.DEST / "app.js").read_text() == "new app.js"
    assert (Path(result["backup"]) / "app.js").read_text() == "old app.js"
    try:
        u.prepare("v0.1.2")
        raise AssertionError("same-version overwrite was accepted")
    except RuntimeError:
        pass
    (u.DEST / "VERSION").write_text("0.1.1\n")
    (u.DEST / "app.js").write_text("old app.js")
    retry = u.prepare("v0.1.2")
    original_replace = os.replace
    def fail_app(src, dst):
        if str(dst).endswith("/app.js"):
            raise OSError("simulated rename failure")
        return original_replace(src, dst)
    u.os.replace = fail_app
    try:
        try:
            u.apply("v0.1.2", retry["stage"])
            raise AssertionError("simulated failure accepted")
        except OSError:
            pass
    finally:
        u.os.replace = original_replace
    assert (u.DEST / "VERSION").read_text() == "0.1.1\n"
    assert (u.DEST / "app.js").read_text() == "old app.js"
    packed[0] = archive(extra="../unsafe")
    try:
        u.verify_archive("v0.1.2")
        raise AssertionError("unsafe archive accepted")
    except RuntimeError:
        pass
    packed[0] = archive()
    u.download = lambda url, limit, timeout=30: b"0" * 64 + b"  cockpit-settings-v0.1.2.tar.gz\n" if url.endswith("SHA256SUMS") else packed[0]
    try:
        u.verify_archive("v0.1.2")
        raise AssertionError("incorrect checksum accepted")
    except RuntimeError:
        pass

    r.STATE, r.LOGS, r.RUN = root / "state", root / "logs", root / "run"
    binpath = root / "rootbin"
    binpath.mkdir()
    r.RUNNER = str(binpath / "cockpit-settings-runner")
    Path(r.RUNNER).write_text('#!/usr/bin/python3 -I\nVERSION = "0.1.1"\n')
    r.VERSION = "0.1.1"
    r.https_bytes = download
    lock = r.take_lock()
    try:
        try:
            r.self_update("v0.1.2")
            raise AssertionError("helper updated while a job held the lock")
        except RuntimeError:
            pass
        assert '"0.1.1"' in Path(r.RUNNER).read_text()
    finally:
        os.close(lock)
    upgraded = r.self_update("v0.1.2")
    assert upgraded["version"] == "0.1.2" and Path(upgraded["backup"]).is_file()
    assert '"0.1.2"' in Path(r.RUNNER).read_text()
    r.VERSION = "0.1.2"
    assert r.self_update("v0.1.2")["already"]
    Path(r.RUNNER).write_text("different")
    try:
        r.self_update("v0.1.2")
        raise AssertionError("same-version mismatched helper accepted")
    except RuntimeError:
        pass
    print("Synthetic checksum, archive safety, UI backup, version and locked helper updater tests passed.")
