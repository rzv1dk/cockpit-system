#!/usr/bin/python3
"""Verify a locally built release through both archive validators, without network."""
import importlib.machinery
import sys
from pathlib import Path

sys.dont_write_bytecode = True
root = Path(__file__).parent
r = importlib.machinery.SourceFileLoader("system_bundle_runner", str(root / "cockpit-settings-runner")).load_module()
u = importlib.machinery.SourceFileLoader("system_bundle_ui", str(root / "updater.py")).load_module()
asset, checksums = Path(sys.argv[1]), Path(sys.argv[2])
tag = "v" + (root / "VERSION").read_text().strip()
assert asset.name == f"cockpit-settings-{tag}.tar.gz"

def fetch(url, limit, timeout=30):
    data = checksums.read_bytes() if url.endswith("SHA256SUMS") else asset.read_bytes()
    if len(data) > limit:
        raise RuntimeError("test asset too large")
    return data

r.https_bytes = fetch
u.download = fetch
root_files = r.release_archive(tag)
user_files = u.verify_archive(tag)
assert root_files == user_files
assert root_files["VERSION"].decode().strip() == tag[1:]
print("Release archive and checksum validated by both updater implementations.")
