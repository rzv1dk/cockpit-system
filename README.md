> [!IMPORTANT]
> **This repository is retired.** The plugin was renamed **Settings** in version 0.2.7 and lives at [rzv1dk/cockpit-settings](https://github.com/rzv1dk/cockpit-settings). It gets no further updates or releases here. Installing Settings moves an existing System install over by itself.

# Settings

Settings (called System before version 0.2.7) is a local Cockpit plugin for Debian and Ubuntu package patching and for managing the other Cockpit plugins. It is independent of Cloud Sync and Storage Console, but uses their layout and colors.

## What it does

- Refresh APT package indexes, preview available package upgrades, and run `apt-get upgrade` as separate actions.
- Show the number and names of available upgrades on the page using a read-only APT simulation against cached package indexes. Held-back or phased packages are reported separately. Refresh indexes explicitly to check for newer repository data.
- Show whether the next Ubuntu release is offered by the official release upgrader, or whether Debian's official stable major version is newer. This is informational and does not replace a release-upgrade preflight.
- Optionally schedule a daily index refresh and package upgrade using only `/etc/cron.d/cockpit-settings`. The schedule is disabled until explicitly enabled and uses the server's local time. It does not alter shared cron or other schedules.
- Run operations through a root-owned helper, serialize this plugin's jobs, capture logs, and clear its completed logs and history after confirmation. Logs may contain sensitive repository URLs and are readable only by administrators.
- Show warnings when `apt-daily-upgrade.timer` is active, or when another site patch job described in `/etc/cockpit-settings/other-patcher.json` is active. That optional file names the job and its systemd timer and service, for example `{"name": "Nightly patch script", "timer": "nightly-patch.timer", "service": "nightly-patch.service", "lock": "/run/lock/nightly-patch.lock"}`. When a `lock` is given, Settings jobs also take that lock, so one job may wait or fail while the other runs. The Settings plugin does not disable or change the other job, which may have its own reboot policy.
- For Ubuntu, run an explicit preflight and then offer a separately confirmed one-click upgrade to the **next** release offered by `do-release-upgrade`. Debian package updates are supported, but one-click Debian distribution release upgrades are not implemented; they need the official interactive release procedure and review of APT sources. A kernel package upgrade is a routine APT upgrade, not necessarily a distribution release upgrade.
- Check for a newer published GitHub release under Settings and, after confirmation, update the per-user interface and privileged helper. The updater validates `SHA256SUMS` over HTTPS and makes separate backups. These checksums are not independent signatures; only update if you trust the repository owner.
- Select **Generate and download system extract** on the Overview page to save a private timestamped `.tar.gz` under `~/system-extracts/` as the logged-in account and start a browser download of the same file. **Download again** retries without generating another archive. Use **Saved extracts** to download earlier archives. Extract each archive to a separate directory and compare `configuration.json` with `diff -u`. The file includes package versions and selection, service enablement, mount targets/types, network addresses and routes, selected kernel settings, and available container limits. The archive also includes resource summaries and a bounded folder listing. It does not collect raw service configuration, repository credentials, mount options, or file data; migrate those separately where needed.

- The sidebar opens on **Overview**, followed by **Updates** (Package Updates, Release Upgrade, Automatic Updates, Logs) and **System** (Plugins, Settings), as in Storage Console and Cloud Sync.
- **Plugins** lists the Cockpit plugins from this collection (Storage Console, Cloud Sync, Settings, Media Manager and Tailscale): the version Cockpit loads for you, and the newest version on GitHub, which is the latest release or the main branch when that is newer. With administrative access, **Install**, **Update** and **Remove** act on one plugin and **Update all** on every plugin, showing the installer's output, and each run's output is kept in **Logs**; they run `install-all.sh` (below), which the installer keeps root-owned at `/usr/local/sbin/cockpit-plugins-update`. The page checks GitHub for newer versions each time it opens, and Update all appears only when there is something to update. Below the plugins, **Cockpit pages** lists every page in Cockpit's menu and where it comes from. **Disable** hides a page from Cockpit for every account without deleting anything, using a Cockpit override file in `/etc/cockpit` (an existing override is kept and restored); **Enable** brings it back. **Remove** deletes a page: pages from an Ubuntu package are removed with apt after showing what apt will remove. Cockpit's own pages (from the cockpit-system, cockpit-ws or cockpit-bridge) are marked **Built-in**: they can be disabled but not removed separately, and Overview and Settings always stay enabled. Listing plugins and checking versions needs no administrative access; listing and removing pages does.

## Safety and limitations

**Settings → Cockpit web access** can redirect TCP 80 and 443 on local addresses to Cockpit's standard port 9090. Cockpit handles HTTP-to-HTTPS and presents its existing certificate. The option starts disabled, requires nftables, and refuses to enable if a service is already listening on either port. Its systemd service owns a separate firewall table; a firewall reload that flushes all tables can remove the redirect. In that case, use **Restore redirect** from port 9090.

Routine upgrades use `apt-get upgrade --with-new-pkgs --no-remove`, noninteractive package prompts and configuration-file preservation options. They do not intentionally request a reboot; package scripts may still restart services. Held-back packages can remain, and a package may request a reboot.

Ubuntu release preflight refreshes package indexes, checks `dpkg --audit`, simulates routine upgrades, checks held packages and root free space, and asks the official release upgrader for the next release. The result expires after 30 minutes and is checked again immediately before upgrade. A 5 GiB free-space threshold is only a minimum, not a guarantee. It does not verify backups, predict release-upgrade package removals, validate third-party repositories, or guarantee success.

The Ubuntu release action uses `DistUpgradeViewNonInteractive`, which automatically accepts prompts. It may remove packages, disable third-party repositories, restart services, or reboot. It is **never scheduled**. Before starting, the user must acknowledge the risks, affirm that a restorable backup or snapshot has been verified, and type the target release. The tool cannot verify the backup. Multiple sequential release upgrades may be needed to reach a later version; unsupported development releases are not requested.

Clearing logs deletes only this plugin's completed log files and its history records. It refuses to run while a Settings plugin operation holds its lock. It does not clear APT, dpkg or other plugins' logs.

## Install or update everything

One command installs or updates all five plugins (Media Manager, Storage Console, Cloud Sync, Settings and Tailscale) from their latest releases on Debian or Ubuntu. Replace `yourname` with the account you sign in to Cockpit with:

```sh
curl -fsSL https://raw.githubusercontent.com/rzv1dk/cockpit-settings/main/install-all.sh | sudo sh -s -- --user yourname
```

Run the same command again whenever you want to update. For each plugin it compares what Cockpit actually loads for your account with the latest release and with the code on the main branch, and installs whichever is newest; anything already current is left alone and nothing is downgraded. Release downloads are checked against the SHA-256 checksum published with them; code from the main branch has no release checksum, and is used only when it is newer than the latest release or no release has installable files. A failed checksum never falls back to the code, and a plugin that fails doesn't stop the others.

Media Manager and Storage Console are installed for the whole system (Storage Console as a `.deb` where apt is used). Cockpit prefers plugins in your own `~/.local/share/cockpit`, so an older copy there would hide the new version; the command moves such copies to `NAME-backups` beside them. Cloud Sync and Settings are installed for your account, keeping the previous three copies in `~/.local/share/cockpit/NAME-backups`. Settings, jobs, media and logs are never touched. At the end it lists the version and folder Cockpit now loads for each plugin. Each run's output is also kept in `/var/log/cockpit-settings`, readable only by root, so it appears in Settings' **Logs** beside package updates, where it can be viewed and cleared.

Options go after `--user yourname`: `--only media-manager,cloud-sync` or `--skip storage-console` to choose plugins, and `--no-deps` to skip installing packages with apt. `--remove media-manager` (or a comma-separated list) removes plugins instead, deleting their program files: Media Manager and Storage Console first with their own uninstallers. Settings, jobs, schedules, media and logs are kept. After installing, open Cloud Sync once with administrative access so it can install its job runner.

## Local installation

Use the in-app GitHub updater only when Cockpit is loading the signed-in user's copy, including a custom `XDG_DATA_HOME`. For a system-wide or custom installation, update the interface and root helper together using the original installation method. Settings links to the release downloads.

The plugin is installed per user at `~/.local/share/cockpit/cockpit-settings/`; its root-owned helper is `/usr/local/sbin/cockpit-settings-runner`. The helper stores logs and history in `/var/log/cockpit-settings`, preflight state in `/var/lib/cockpit-settings`, and operation locks in `/run/cockpit-settings`. All privileged actions require Cockpit administrative access. System extracts are written to the Cockpit user's own `~/system-extracts/` directory, owned by that user and readable only by them.

The helper and interface do not perform upgrades or enable a schedule merely by being installed or opened. APT actions and schedule changes require an explicit button confirmation.

The page performs a read-only APT simulation and an official network release-availability check when opened, then periodically refreshes those checks. These checks do not install packages or perform a distribution upgrade. The preflight separately refreshes APT indexes when explicitly requested.

Keep the browser open during a GitHub update. The helper is updated first; if the interface update fails, a version-mismatch warning blocks package actions. You can retry the same release, or inspect the root helper backup in `/var/lib/cockpit-settings/backups` and the user interface backups in `~/.local/share/cockpit/cockpit-settings-backups`. Schedules, package state and logs are not intentionally modified by the updater.

## Tests

`python3 test-runner.py` and `node test-ui.js` use temporary directories and mocked commands. They do not install packages, modify real cron entries, perform release upgrades, create accounts or write extracts into a real user profile. These tests do not replace real-browser, cross-distribution or real release-upgrade testing.

`python3 test-updater.py` checks release archive validation, checksums, backup and rollback behavior using temporary paths and synthetic data. It must run as root in an isolated test environment to exercise root-owned helper checks; it does not access the real helper.

`sudo python3 test-install-all.py` runs `install-all.sh` against local test releases with a temporary account, including checksum, archive and planted-link refusals. It must run as root in a disposable environment.

`sudo python3 test-pages.py` lists and removes Cockpit pages for real, including two tiny test packages it installs and removes with dpkg and apt. It must run as root in a disposable environment.

`python3 test-release-bundle.py <archive> <SHA256SUMS>` validates a built release using both updater implementations without network access.

## Verifying a release

Every release file published from now on is signed by GitHub Actions with a build provenance attestation, which records the repository, workflow and commit that built it. Unlike `SHA256SUMS`, the signature is not stored in this repository, so it also shows the file came from this repository's own release workflow. With the [GitHub CLI](https://cli.github.com/):

```sh
gh attestation verify cockpit-settings-vX.Y.Z.tar.gz --repo rzv1dk/cockpit-settings
```

Releases published before this change carry only their checksums.

## License

Apache License 2.0. The stylesheet shares the palette and layout from the author's Cloud Sync and Storage Console plugins.

## Renamed from System

Before version 0.2.7 this plugin was called System, in the `rzv1dk/cockpit-system` repository (GitHub forwards the old address). Installing or updating Settings moves everything over by itself: the daily update schedule, logs and history, the standard web ports redirect and pages turned off with Disable. Then it deletes the old System copy and helper. The installer still accepts `system` as the plugin's name.
