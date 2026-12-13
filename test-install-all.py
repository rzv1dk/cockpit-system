#!/usr/bin/python3
"""Runs install-all.sh for real against local test releases: a temporary account gets
Cloud Sync and System, and stand-in installers record how Media Manager's and Storage
Console's own installers are called. Needs root (it creates and removes a test account);
nothing outside a temporary folder and that account is changed."""
import hashlib
import io
import os
import pwd
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
script = here / "install-all.sh"
cloud_sync = here.parent / "cockpit-cloud-sync"  # optional: a real Cloud Sync checkout beside this one
assert os.geteuid() == 0, "run as root, in a disposable environment"
USER = "ia-test-user"


def sums(folder, *names):
    lines = [f"{hashlib.sha256((folder / n).read_bytes()).hexdigest()}  {n}\n" for n in names]
    (folder / "SHA256SUMS").write_text("".join(lines))


def archive(path, top, files, extra=None):
    with tarfile.open(path, "w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(f"{top}/{name}")
            info.size, info.mode = len(data), 0o755 if name.endswith("runner") else 0o644
            tar.addfile(info, io.BytesIO(data))
        if extra:
            extra(tar)


def source(base, version, log):
    """Stand-in main-branch archives, as GitHub serves them (one top folder)."""
    files = {
        "cockpit-media-manager": {
            "payload/VERSION": f"{version}\n",
            "package-release": ('out=$1; mkdir -p "$out"\n'
                                f'printf \'echo "media-manager-source $*" >> {log}\\nmkdir -p "$INSTALL_ALL_TEST_ROOT/opt/cockpit-media-manager/current"\\n'
                                f'echo {version} > "$INSTALL_ALL_TEST_ROOT/opt/cockpit-media-manager/current/VERSION"\\n\' > "$out/install.sh"\n'),
        },
        "cockpit-storage-console": {"src/manifest.json": "{}", "install.sh": f'echo "storage-console-source $*" >> {log}\n'},
        "cockpit-cloud-sync": {"manifest.json": "{}", "VERSION": f"{version}\n", "app.js": "//", "cloud-sync-run": "#!/bin/bash\n",
                               "tests/not-installed.js": "//"},
        "cockpit-system": {"manifest.json": "{}", "VERSION": f"{version}\n", "app.js": "//", "updater.py": "#",
                           "cockpit-system-runner": "#!/usr/bin/python3\n", "test-runner.py": "#"},
    }
    for repo, content in files.items():
        (base / repo).mkdir(parents=True, exist_ok=True)
        archive(base / repo / "source.tar.gz", f"{repo}-main", {k: v.encode() for k, v in content.items()})


def release(base, version, cloud=b"", broken=None):
    tag = f"v{version}"
    for repo in ("cockpit-media-manager", "cockpit-storage-console", "cockpit-cloud-sync", "cockpit-system"):
        d = base / repo
        shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True)
        (d / "latest").write_text(tag + "\n")
    log = base / "installers.log"
    source(base, "9.9.9", log)
    mm = base / "cockpit-media-manager"
    (mm / "install.sh").write_text(f'echo "media-manager $*" >> {log}\nmkdir -p "$INSTALL_ALL_TEST_ROOT/opt/cockpit-media-manager/current"\n'
                                   f'echo {version} > "$INSTALL_ALL_TEST_ROOT/opt/cockpit-media-manager/current/VERSION"\n')
    (mm / "install.sh.sha256").write_text(f"{hashlib.sha256((mm / 'install.sh').read_bytes()).hexdigest()}  install.sh\n")
    sc = base / "cockpit-storage-console"
    (sc / "install.sh").write_text(f'echo "storage-console $*" >> {log}\n')
    sums(sc, "install.sh")
    cs = base / "cockpit-cloud-sync"
    archive(cs / f"cockpit-cloud-sync-{tag}.tar.gz", "cockpit-cloud-sync",
            {"manifest.json": b"{}", "VERSION": f"{version}\n".encode(), "app.js": cloud or b"//", "cloud-sync-run": b"#!/bin/bash\n"},
            extra=broken)
    sums(cs, f"cockpit-cloud-sync-{tag}.tar.gz")
    sy = base / "cockpit-system"
    archive(sy / f"cockpit-system-{tag}.tar.gz", "cockpit-system",
            {"manifest.json": b"{}", "VERSION": f"{version}\n".encode(), "app.js": b"//", "cockpit-system-runner": b"#!/usr/bin/python3\n"})
    sums(sy, f"cockpit-system-{tag}.tar.gz")
    return log


def run(base, root, *args, as_user=None):
    env = {"PATH": os.environ["PATH"], "INSTALL_ALL_TEST_RELEASES": str(base), "INSTALL_ALL_TEST_ROOT": str(root)}
    argv = ["sh", str(script), *args]
    if as_user:
        argv = ["runuser", "-u", as_user, "--", "env", *[f"{k}={v}" for k, v in env.items()], *argv]
    return subprocess.run(argv, env=env, capture_output=True, text=True, timeout=60)


subprocess.run(["userdel", "-r", USER], capture_output=True)
subprocess.run(["useradd", "-m", "-s", "/bin/sh", USER], check=True)
try:
    home = Path(pwd.getpwnam(USER).pw_dir)
    data = home / ".local/share/cockpit"
    with tempfile.TemporaryDirectory() as folder:
        base, root = Path(folder) / "releases", Path(folder) / "root"
        root.mkdir()
        os.chmod(folder, 0o755)
        log = release(base, "1.0.0")

        done = run(base, root, "--user", USER)
        assert done.returncode == 0, done.stdout + done.stderr
        assert (data / "cloud-sync/manifest.json").is_file() and (data / "cockpit-system/VERSION").read_text() == "1.0.0\n"
        assert not (data / "cockpit-system/cockpit-system-runner").exists(), "the root helper is not left in the user's copy"
        runner = root / "usr/local/sbin/cockpit-system-runner"
        assert runner.is_file() and runner.stat().st_mode & 0o777 == 0o755
        for path in (data / "cloud-sync", data / "cloud-sync/app.js", data / "cockpit-system"):
            assert path.stat().st_uid == pwd.getpwnam(USER).pw_uid, f"{path} must belong to the user"
        assert log.read_text().splitlines() == [f"media-manager --user {USER}", "storage-console "], log.read_text()
        assert "Installed or updated: media-manager storage-console cloud-sync system" in done.stdout

        # Running again changes nothing that is already current.
        again = run(base, root, "--user", USER)
        assert again.returncode == 0 and "already the latest" in again.stdout, again.stdout
        assert "Already up to date: media-manager cloud-sync system" in again.stdout, again.stdout
        assert not (data / "cloud-sync-backups").exists()

        # A new release updates, keeping the old copy; only the newest three backups stay.
        for n, version in enumerate(("1.1.0", "1.2.0", "1.3.0", "1.4.0")):
            release(base, version)
            step = run(base, root, "--user", USER, "--only", "cloud-sync", "--no-deps")
            assert step.returncode == 0, step.stdout + step.stderr
            assert (data / "cloud-sync/VERSION").read_text() == f"{version}\n"
        assert len(list((data / "cloud-sync-backups").iterdir())) == 3

        # A bad checksum stops that plugin only; the rest still install and the exit code reports it.
        log = release(base, "2.0.0")
        tampered = base / "cockpit-cloud-sync/cockpit-cloud-sync-v2.0.0.tar.gz"
        tampered.write_bytes(tampered.read_bytes() + b"x")
        bad = run(base, root, "--user", USER)
        assert bad.returncode == 1 and "checksum check failed" in bad.stdout and "Failed: cloud-sync" in bad.stdout, bad.stdout
        assert "main branch" not in bad.stdout, "a failed checksum must not fall back to the source"
        assert (data / "cloud-sync/VERSION").read_text() == "1.4.0\n", "the installed copy is untouched"
        assert (data / "cockpit-system/VERSION").read_text() == "2.0.0\n"

        # Archives with links or paths outside their folder are refused.
        def link(tar):
            info = tarfile.TarInfo("cockpit-cloud-sync/evil")
            info.type, info.linkname = tarfile.SYMTYPE, "/etc/shadow"
            tar.addfile(info)

        def escape(tar):
            info = tarfile.TarInfo("cockpit-cloud-sync/../../escape")
            info.size = 1
            tar.addfile(info, io.BytesIO(b"x"))
        for broken, message in ((link, "links or special files"), (escape, "unexpected paths")):
            release(base, "3.0.0", broken=broken)
            refused = run(base, root, "--user", USER, "--only", "cloud-sync")
            assert refused.returncode == 1 and message in refused.stdout, refused.stdout
        assert not Path(folder, "escape").exists() and (data / "cloud-sync/VERSION").read_text() == "1.4.0\n"

        # Choosing plugins, and refusing bad input.
        release(base, "4.0.0")
        log.unlink(missing_ok=True)
        some = run(base, root, "--user", USER, "--skip", "cloud-sync,system")
        assert some.returncode == 0 and log.read_text().splitlines() == [f"media-manager --user {USER}", "storage-console "]
        nodeps = run(base, root, "--user", USER, "--only", "media-manager", "--no-deps")
        assert "already the latest" in nodeps.stdout
        for args, message in ((["--user", "root"], "name the Cockpit account"), (["--user", "no-such-user-x"], "no such user"),
                              (["--user", "a;b"], "invalid user name"), (["--user", USER, "--only", "nope"], "unknown plugin"),
                              (["--user", USER, "--frobnicate"], "unknown option"), ([], "name the Cockpit account")):
            wrong = run(base, root, *args)
            assert wrong.returncode != 0 and message in wrong.stderr, (args, wrong.stderr)
        user_run = run(base, root, "--user", USER, as_user=USER)
        assert user_run.returncode != 0 and "run it with sudo" in user_run.stderr

        # No releases at all: everything is built from the main branch.
        for repo in base.iterdir():
            if repo.is_dir():
                (repo / "latest").unlink(missing_ok=True)
        log.unlink(missing_ok=True)
        fresh = run(base, root, "--user", USER)
        assert fresh.returncode == 0, fresh.stdout + fresh.stderr
        assert fresh.stdout.count("from the main branch") == 4, fresh.stdout
        calls = log.read_text().splitlines()
        assert len(calls) == 2 and calls[0].startswith(f"media-manager-source --user {USER} --from ") and calls[1] == "storage-console-source ", calls
        assert (data / "cloud-sync/VERSION").read_text() == "9.9.9\n" and (data / "cockpit-system/VERSION").read_text() == "9.9.9\n"
        assert not (data / "cloud-sync/tests").exists() and not (data / "cockpit-system/test-runner.py").exists(), "only plugin files"
        assert not (data / "cockpit-system/cockpit-system-runner").exists() and runner.is_file()
        rerun = run(base, root, "--user", USER, "--skip", "storage-console")
        assert rerun.returncode == 0 and "Already up to date: media-manager cloud-sync system" in rerun.stdout, rerun.stdout

        # A release with no files attached falls back too; an older release never downgrades.
        release(base, "1.0.0")
        (base / "cockpit-cloud-sync/cockpit-cloud-sync-v1.0.0.tar.gz").unlink()
        (data / "cloud-sync").rename(data / "cloud-sync-moved")
        empty = run(base, root, "--user", USER, "--only", "cloud-sync,system")
        assert empty.returncode == 0, empty.stdout
        assert "9.9.9 is newer than the latest release (1.0.0)" in empty.stdout, empty.stdout
        assert "installing 1.0.0" in empty.stdout and "installing 9.9.9 from the main branch" in empty.stdout, empty.stdout
        assert (data / "cloud-sync/VERSION").read_text() == "9.9.9\n"

        # The user's own folder is used through the user's permissions: a link planted in
        # place of the plugins folder can't make root write elsewhere.
        target = Path(folder) / "root-owned"
        target.mkdir(mode=0o755)
        shutil.rmtree(data)
        data.symlink_to(target)
        release(base, "5.0.0")
        planted = run(base, root, "--user", USER, "--only", "cloud-sync")
        assert planted.returncode == 1 and not any(target.iterdir()), planted.stdout + planted.stderr
finally:
    subprocess.run(["userdel", "-r", USER], capture_output=True)

print("install-all fresh install, rerun, update with backups, checksum and archive refusal, selection, input and ownership tests passed.")
