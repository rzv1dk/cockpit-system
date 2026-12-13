#!/usr/bin/python3
"""User-side, release-only updater. The root helper is updated separately."""
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tarfile
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

REPO = "rzv1dk/cockpit-settings"
DATA_HOME = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
if not DATA_HOME.is_absolute():
    DATA_HOME = Path.home() / ".local/share"
DEST = DATA_HOME / "cockpit/cockpit-settings"
BACKUPS = DATA_HOME / "cockpit/cockpit-settings-backups"
UI_FILES = {"app.js", "system.js", "app.css", "index.html", "manifest.json", "README.md", "VERSION", "updater.py"}
EXPECTED = UI_FILES | {"cockpit-settings-runner"}

class HTTPSRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, url):
        if urllib.parse.urlparse(url).scheme != "https":
            raise RuntimeError("Refusing a non-HTTPS redirect.")
        return super().redirect_request(req, fp, code, msg, headers, url)

def download(url, limit, timeout=30):
    if urllib.parse.urlparse(url).scheme != "https":
        raise RuntimeError("Only HTTPS URLs are allowed.")
    req = urllib.request.Request(url, headers={"User-Agent": "cockpit-settings"})
    with urllib.request.build_opener(HTTPSRedirect).open(req, timeout=timeout) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise RuntimeError("Downloaded response is too large.")
    return data

def validate_tag(tag):
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise RuntimeError("Invalid release tag.")
    return tag[1:]

def version(text):
    if not re.fullmatch(r"\d+\.\d+\.\d+", text):
        raise RuntimeError("Installed version is unknown; refusing to replace it.")
    return tuple(map(int, text.split(".")))

def check_dirs():
    if DEST.is_symlink() or not DEST.is_dir() or DEST.stat().st_uid != os.getuid():
        raise RuntimeError("The user-owned System plugin directory is not available.")
    BACKUPS.mkdir(parents=True, exist_ok=True, mode=0o700)
    if BACKUPS.is_symlink() or not BACKUPS.is_dir() or BACKUPS.stat().st_uid != os.getuid():
        raise RuntimeError("The user backup directory is unsafe.")

def verify_archive(tag):
    number = validate_tag(tag)
    asset = f"cockpit-settings-{tag}.tar.gz"
    base = f"https://github.com/{REPO}/releases/download/{tag}/"
    checksums = download(base + "SHA256SUMS", 128 * 1024).decode("ascii", "strict")
    match = re.search(r"(?m)^([0-9a-fA-F]{64}) [ *]" + re.escape(asset) + r"$", checksums)
    if not match:
        raise RuntimeError("Release checksum is missing.")
    archive = download(base + asset, 5 * 1024 * 1024, 60)
    if hashlib.sha256(archive).hexdigest() != match[1].lower():
        raise RuntimeError("Release checksum verification failed.")
    with gzip.GzipFile(fileobj=io.BytesIO(archive)) as stream:
        raw = stream.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise RuntimeError("Release archive is too large.")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tf:
        for member in tf.getmembers():
            name = member.name.rstrip("/")
            if name == "cockpit-settings" and member.isdir():
                continue
            if not name.startswith("cockpit-settings/") or not member.isfile():
                raise RuntimeError("Unexpected file in release archive.")
            short = name.removeprefix("cockpit-settings/")
            if short not in EXPECTED or short in files or member.size > 2 * 1024 * 1024:
                raise RuntimeError("Invalid or duplicate release file.")
            files[short] = tf.extractfile(member).read()
    if set(files) != EXPECTED or files["VERSION"].decode("ascii").strip() != number:
        raise RuntimeError("Release contents or version do not match.")
    return files

def prepare(tag):
    check_dirs()
    number = validate_tag(tag)
    installed = (DEST / "VERSION")
    if installed.is_symlink() or not installed.is_file():
        raise RuntimeError("Installed version file is unavailable or unsafe.")
    if version(number) <= version(installed.read_text().strip()):
        raise RuntimeError("GitHub release is not newer than the installed interface.")
    files = verify_archive(tag)
    stage = Path(tempfile.mkdtemp(prefix="stage-", dir=BACKUPS))
    for name, content in files.items():
        (stage / name).write_bytes(content)
        os.chmod(stage / name, 0o600)
    return {"stage": stage.name, "version": number}

def apply(tag, token):
    check_dirs()
    number = validate_tag(tag)
    if not re.fullmatch(r"stage-[A-Za-z0-9_]+", token):
        raise RuntimeError("Invalid update stage.")
    stage = BACKUPS / token
    if stage.is_symlink() or not stage.is_dir() or stage.stat().st_uid != os.getuid():
        raise RuntimeError("Update stage is unavailable or unsafe.")
    installed = DEST / "VERSION"
    if installed.is_symlink() or not installed.is_file():
        raise RuntimeError("Installed version file is unavailable or unsafe.")
    if version(number) <= version(installed.read_text().strip()):
        raise RuntimeError("GitHub release is not newer than the installed interface.")
    for name in EXPECTED:
        p = stage / name
        if p.is_symlink() or not p.is_file() or p.stat().st_uid != os.getuid():
            raise RuntimeError(f"Staged file is unavailable or unsafe: {name}")
    if (stage / "VERSION").read_text().strip() != number:
        raise RuntimeError("Staged version does not match.")
    backup = Path(tempfile.mkdtemp(prefix="backup-", dir=BACKUPS))
    prepared, original, replaced = {}, {}, []
    try:
        for name in sorted(UI_FILES):
            old = DEST / name
            if old.is_symlink():
                raise RuntimeError(f"Refusing to overwrite a symlink: {name}")
            original[name] = old.exists()
            if original[name]:
                if not old.is_file():
                    raise RuntimeError(f"Not a regular file: {name}")
                shutil.copy2(old, backup / name)
            fd, temp = tempfile.mkstemp(prefix=".system-update-", dir=DEST)
            prepared[name] = temp
            with os.fdopen(fd, "wb") as f:
                f.write((stage / name).read_bytes())
                f.flush()
                os.fsync(f.fileno())
            os.chmod(temp, 0o644)
        for name in sorted(UI_FILES):
            os.replace(prepared[name], DEST / name)
            replaced.append(name)
        return {"version": number, "backup": str(backup)}
    except Exception:
        for name in reversed(replaced):
            if original[name]:
                shutil.copy2(backup / name, DEST / name)
            else:
                (DEST / name).unlink(missing_ok=True)
        raise
    finally:
        for temp in prepared.values():
            if os.path.exists(temp):
                os.unlink(temp)

def main(args):
    if os.geteuid() == 0:
        raise RuntimeError("The interface updater must run as the signed-in non-root user.")
    if len(args) == 2 and args[0] == "prepare":
        print(json.dumps(prepare(args[1])))
    elif len(args) == 3 and args[0] == "apply":
        print(json.dumps(apply(args[1], args[2])))
    else:
        raise RuntimeError("Invalid updater operation.")

if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as e:
        print(str(e), file=sys.stderr)
        sys.exit(1)
