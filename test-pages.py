#!/usr/bin/python3
"""Lists and removes Cockpit pages for real: a temporary account's page, a page added by
hand, and pages from two tiny test packages installed with dpkg. Needs root in a disposable
environment (it installs and removes test packages under /usr/share/cockpit and a test
account); everything it creates is removed again."""
import importlib.machinery
import importlib.util
import json
import os
import pwd
import shutil
import subprocess
import tempfile
from pathlib import Path

here = Path(__file__).resolve().parent
assert os.geteuid() == 0, "run as root, in a disposable environment"
loader = importlib.machinery.SourceFileLoader("runner", str(here / "cockpit-system-runner"))
spec = importlib.util.spec_from_loader("runner", loader)
runner = importlib.util.module_from_spec(spec)
loader.exec_module(runner)
USER = "pages-test-user"
MENU = lambda label: json.dumps({"menu": {"index": {"label": label}}})  # noqa: E731
HAND = Path("/usr/local/share/cockpit/hand-tool")
LIBRARY = Path("/usr/local/share/cockpit/lib-only")
PACKAGES = ("cockpit-testneeds", "cockpit-testpage")


def deb(folder, name, page, depends=""):
    root = folder / name
    (root / "DEBIAN").mkdir(parents=True)
    (root / "DEBIAN/control").write_text(f"Package: {name}\nVersion: 1.0\nArchitecture: all\nMaintainer: test <t@example.org>\n"
                                         + (f"Depends: {depends}\n" if depends else "") + "Description: test page\n")
    if page:
        (root / f"usr/share/cockpit/{page}").mkdir(parents=True)
        (root / f"usr/share/cockpit/{page}/manifest.json").write_text(MENU("Test Page"))
    subprocess.run(["dpkg-deb", "--root-owner-group", "--build", str(root), str(folder / f"{name}.deb")], check=True, capture_output=True)
    return folder / f"{name}.deb"


def cleanup():
    subprocess.run(["dpkg", "--purge", *PACKAGES], capture_output=True)
    subprocess.run(["userdel", "-r", USER], capture_output=True)
    for path in (HAND, LIBRARY):
        shutil.rmtree(path, ignore_errors=True)


cleanup()
subprocess.run(["useradd", "-m", "-s", "/bin/sh", USER], check=True)
try:
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        runner.REMOVED_PAGES = folder / "removed-pages"
        home = Path(pwd.getpwnam(USER).pw_dir)
        data = home / ".local/share/cockpit"
        for name, label in (("my-tool", "My Tool"), ("cloud-sync", "Cloud Sync"), ("test-page", "My Copy")):
            (data / name).mkdir(parents=True)
            (data / name / "manifest.json").write_text(MENU(label))
        subprocess.run(["chown", "-R", f"{USER}:{USER}", str(home / ".local")], check=True)
        HAND.mkdir(parents=True)
        (HAND / "manifest.json").write_text(MENU("Hand Tool"))
        LIBRARY.mkdir(parents=True)
        (LIBRARY / "manifest.json").write_text(json.dumps({"requires": {"cockpit": "300"}}))
        subprocess.run(["dpkg", "-i", str(deb(folder, "cockpit-testpage", "test-page")),
                        str(deb(folder, "cockpit-testneeds", None, "cockpit-testpage"))], check=True, capture_output=True)

        pages = {p["name"]: p for p in runner.cockpit_pages(USER)}
        assert pages["my-tool"]["kind"] == "account" and pages["my-tool"]["labels"] == ["My Tool"]
        assert pages["hand-tool"]["kind"] == "files" and pages["cloud-sync"]["kind"] == "collection"
        assert "lib-only" not in pages, "libraries without a menu entry aren't pages"
        assert pages["test-page"]["where"] == "account", "the account's copy is the one Cockpit loads"
        # This collection's plugins are removed with the installer; core pages not at all.
        for name, message in (("cloud-sync", "plugin list above"), ("../etc", "Invalid page name"), ("nothing", "no Cockpit page")):
            try:
                runner.remove_page(USER, name, True)
                raise AssertionError(f"removed {name}")
            except RuntimeError as error:
                assert message in str(error), error
        # Previews change nothing.
        plan = runner.remove_page(USER, "my-tool", True)
        assert plan["moveTo"].startswith(str(data / "my-tool-backups")) and (data / "my-tool").exists()
        # The account's page is moved aside as the account; it can be put back.
        done = runner.remove_page(USER, "my-tool", False)
        assert not (data / "my-tool").exists() and (Path(done["moveTo"]) / "manifest.json").exists()
        assert Path(done["moveTo"]).stat().st_uid == pwd.getpwnam(USER).pw_uid
        # A page added by hand is moved to System's own folder.
        done = runner.remove_page(USER, "hand-tool", False)
        assert not HAND.exists() and Path(done["moveTo"]).parent == runner.REMOVED_PAGES
        # Removing the account's copy uncovers the packaged page.
        runner.remove_page(USER, "test-page", False)
        page = {p["name"]: p for p in runner.cockpit_pages(USER)}["test-page"]
        assert page["kind"] == "package" and page["owner"] == "cockpit-testpage", page
        # apt is asked first; a package whose removal would take Cockpit with it is refused.
        runner.COCKPIT_CORE.add("cockpit-testneeds")
        try:
            runner.remove_page(USER, "test-page", True)
            raise AssertionError("allowed removing part of Cockpit")
        except RuntimeError as error:
            assert "cockpit-testneeds, which Cockpit needs" in str(error), error
        runner.COCKPIT_CORE.discard("cockpit-testneeds")
        plan = runner.remove_page(USER, "test-page", True)
        assert plan["packages"] == ["cockpit-testneeds", "cockpit-testpage"], plan
        assert Path("/usr/share/cockpit/test-page/manifest.json").exists(), "a preview removes nothing"
        runner.remove_page(USER, "test-page", False)
        assert not Path("/usr/share/cockpit/test-page").exists()
        status = subprocess.run(["dpkg-query", "-W", "-f", "${Status}", "cockpit-testpage"], capture_output=True, text=True).stdout
        assert "installed" not in status.replace("not-installed", ""), status
        # A link planted in place of the account's Cockpit folder can't make root move other things.
        target = folder / "root-owned"
        (target / "evil").mkdir(parents=True)
        (target / "evil/manifest.json").write_text(MENU("Evil"))
        os.chmod(folder, 0o755)
        shutil.rmtree(data)
        data.symlink_to(target)
        try:
            runner.remove_page(USER, "evil", False)
            raise AssertionError("moved a root-owned folder")
        except RuntimeError:
            pass
        assert (target / "evil/manifest.json").exists()
        for bad in ("root", "no-such-user-x", "a;b"):
            try:
                runner.cockpit_pages(bad)
                raise AssertionError(f"listed pages for {bad}")
            except RuntimeError:
                pass
finally:
    cleanup()
print("Cockpit pages listing, account/hand/package removal, apt preview, Cockpit protection and planted-link tests passed.")
