#!/bin/sh
# Install or update the Cockpit plugins from their latest GitHub releases:
# Media Manager, Storage Console, Cloud Sync, Settings and Tailscale. Running it again updates
# whatever is out of date; settings, jobs, media and logs are never touched.
#
#   curl -fsSL https://raw.githubusercontent.com/rzv1dk/cockpit-settings/main/install-all.sh | sudo sh -s -- --user NAME
#
# --user NAME   the Cockpit account you sign in with (default: the sudo user). Cloud Sync
#               and Settings are installed for this account; Media Manager's background
#               services run as it.
# --only LIST   only these, comma separated: media-manager,storage-console,cloud-sync,settings,tailscale
#               (settings was called system before it was renamed; that name still works)
# --skip LIST   all except these
# --no-deps     don't install packages with apt (Cockpit, Python, ffmpeg and so on)
# --remove LIST remove these plugins instead (see "Removing" below); settings and data stay
#
# Every release download is checked against the SHA-256 checksum published with it.
# A plugin with no installable release yet is built from its repository's main branch
# instead (no release checksum exists for that); releases are used again once published.
# shellcheck disable=SC2329  # do_* and the helpers they use are called through "$step"
set -eu

OWNER="rzv1dk"
ALL="media-manager storage-console cloud-sync settings tailscale"
user="${SUDO_USER:-}" only="" skip="" deps=1 remove=""
# Test hooks only: read releases from a local folder and install under a prefix.
RELEASES="${INSTALL_ALL_TEST_RELEASES:-}"
ROOT="${INSTALL_ALL_TEST_ROOT:-}"

say() { printf '%s\n' "$*"; }
die() { say "install-all: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
    case "$1" in
        --user) [ $# -ge 2 ] || die "--user needs a name"; user=$2; shift ;;
        --only) [ $# -ge 2 ] || die "--only needs a list"; only=$2; shift ;;
        --skip) [ $# -ge 2 ] || die "--skip needs a list"; skip=$2; shift ;;
        --no-deps) deps=0 ;;
        --remove) [ $# -ge 2 ] || die "--remove needs a list"; remove=$2; shift ;;
        -h|--help) sed -n '2,/^set -eu$/p' "$0" 2>/dev/null | sed '/^set -eu$/d; /^# shellcheck/d; s/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown option: $1 (see --help)" ;;
    esac
    shift
done

[ "$(id -u)" = 0 ] || die "run it with sudo"
case "$user" in
    ""|root) die "name the Cockpit account you sign in with: --user NAME" ;;
    -*|*[!A-Za-z0-9._-]*) die "invalid user name: $user" ;;
esac
entry=$(getent passwd "$user") || die "no such user: $user"
home=$(printf '%s' "$entry" | cut -d: -f6)
[ -d "$home" ] || die "$user has no home folder ($home)"
case "$home" in /*) ;; *) die "unexpected home folder for $user: $home" ;; esac

# --remove names exactly what to remove; it is checked before anything is selected.
if [ -n "$remove" ]; then
    [ -z "$only$skip" ] || die "--remove can't be combined with --only or --skip"
    only=$remove
fi
# Settings was called System before it was renamed; accept the old name.
renamed() { printf '%s' "$1" | tr ',' '\n' | sed 's/^system$/settings/' | tr '\n' ',' | sed 's/,$//'; }
only=$(renamed "$only") skip=$(renamed "$skip")
for name in $(printf '%s' "$only,$skip" | tr ',' ' '); do
    case " $ALL " in *" $name "*) ;; *) die "unknown plugin: $name (choose from: $ALL)" ;; esac
done
selected=""
for name in $ALL; do
    if [ -n "$only" ]; then case ",$only," in *",$name,"*) ;; *) continue ;; esac; fi
    case ",$skip," in *",$name,"*) continue ;; esac
    selected="$selected $name"
done
[ -n "$selected" ] || die "nothing selected"

if [ "$deps" = 1 ] && [ -z "$ROOT" ]; then
    missing=""
    for cmd in curl sha256sum tar runuser; do command -v "$cmd" >/dev/null 2>&1 || missing=1; done
    if [ -n "$missing" ]; then
        command -v apt-get >/dev/null 2>&1 || die "install curl, coreutils, tar and util-linux first"
        say "Installing curl and the basic tools…"
        DEBIAN_FRONTEND=noninteractive apt-get install -y curl ca-certificates coreutils tar util-linux >/dev/null
    fi
fi
for cmd in curl sha256sum tar runuser; do command -v "$cmd" >/dev/null 2>&1 || die "$cmd is required"; done

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT INT TERM
chmod 0755 "$TMP"   # the per-user steps read staged files as $user

# The latest release tag, from GitHub's /releases/latest redirect (no API key needed).
latest() {
    if [ -n "$RELEASES" ]; then cat "$RELEASES/$1/latest"; return; fi
    url=$(curl -fsSL -o /dev/null -w '%{url_effective}' "https://github.com/$OWNER/$1/releases/latest") || return 1
    tag=${url##*/tag/}
    case "$tag" in v[0-9]*.[0-9]*.[0-9]*) case "$tag" in *[!A-Za-z0-9._-]*) return 1 ;; esac; printf '%s\n' "$tag" ;; *) return 1 ;; esac
}

fetch() { # repo tag asset destination-folder
    if [ -n "$RELEASES" ]; then cp "$RELEASES/$1/$3" "$4/$3"; return; fi
    curl -fsSL --proto '=https' --tlsv1.2 -o "$4/$3" "https://github.com/$OWNER/$1/releases/download/$2/$3"
}

verify() { # folder sums-file asset: the asset must be listed and match
    (cd "$1" && awk -v f="$3" '$2 == f || $2 == "*" f' "$2" > "$3.sum" && [ -s "$3.sum" ] && sha256sum -c --status "$3.sum") ||
        { say "  checksum check failed for $3"; return 1; }
}

# Unpack a release archive whose files all sit in one top folder; no links, devices or ../
unpack() { # archive top-folder destination
    listing=$(tar -tvzf "$1") || return 1
    printf '%s\n' "$listing" | awk '{ t = substr($1, 1, 1); if (t != "-" && t != "d") bad = 1 } END { exit bad }' ||
        { say "  the archive holds links or special files"; return 1; }
    tar -tzf "$1" | while IFS= read -r path; do
        case "$path" in "$2"/*|"$2"/|"$2") ;; *) exit 1 ;; esac
        case "/$path/" in */../*) exit 1 ;; esac
    done || { say "  unexpected paths in the archive"; return 1; }
    mkdir -p "$3" && tar -xzf "$1" -C "$3" --no-same-owner --no-same-permissions && chmod -R a+rX "$3"
}

# Replace ~/.local/share/cockpit/NAME as the user, keeping the old copy in NAME-backups.
user_install() { # staged-folder plugin-folder-name
    # shellcheck disable=SC2016  # expanded by the user's shell, not this one
    runuser -u "$user" -- env HOME="$home" SRC="$1" NAME="$2" STAMP="$(date +%Y%m%d-%H%M%S)" sh -eu -c '
        base="${XDG_DATA_HOME:-$HOME/.local/share}/cockpit"
        mkdir -p "$base"
        if [ -e "$base/$NAME" ] || [ -L "$base/$NAME" ]; then
            mkdir -p "$base/$NAME-backups"
            dest="$base/$NAME-backups/$STAMP" n=1
            while [ -e "$dest" ]; do dest="$base/$NAME-backups/$STAMP-$n"; n=$((n + 1)); done
            mv "$base/$NAME" "$dest"
        fi
        cp -R "$SRC" "$base/$NAME.new"
        chmod -R u+rwX,go+rX,go-w "$base/$NAME.new"
        mv "$base/$NAME.new" "$base/$NAME"
        ls -1d "$base/$NAME-backups"/* 2>/dev/null | head -n -3 | while IFS= read -r old; do rm -rf "$old"; done
    '
}

run_installer() { # repo tag sums-asset installer-args...
    repo=$1 tag=$2 sums=$3; shift 3
    dir="$TMP/$repo"; mkdir -p "$dir"
    if ! { fetch "$repo" "$tag" install.sh "$dir" && fetch "$repo" "$tag" "$sums" "$dir"; } 2>/dev/null; then return 2; fi
    verify "$dir" "$sums" install.sh || return 1
    sh "$dir/install.sh" "$@" || return 1
}

do_media_manager() {
    tag=$1
    args="--user $user"
    [ "$deps" = 1 ] || args="$args --no-deps"
    # shellcheck disable=SC2086  # args holds separate words
    run_installer cockpit-media-manager "$tag" install.sh.sha256 $args
}

do_storage_console() {
    run_installer cockpit-storage-console "$1" SHA256SUMS
}

per_user_archive() { # repo tag archive top-folder
    repo=$1 tag=$2 archive=$3 top=$4
    dir="$TMP/$repo"; mkdir -p "$dir"
    if ! { fetch "$repo" "$tag" "$archive" "$dir" && fetch "$repo" "$tag" SHA256SUMS "$dir"; } 2>/dev/null; then return 2; fi
    verify "$dir" SHA256SUMS "$archive" || return 1
    unpack "$dir/$archive" "$top" "$dir/x" || return 1
    [ -f "$dir/x/$top/manifest.json" ] || { say "  the archive has no manifest.json"; return 1; }
}

do_cloud_sync() {
    tag=$1
    per_user_archive cockpit-cloud-sync "$tag" "cockpit-cloud-sync-$tag.tar.gz" cockpit-cloud-sync || return
    finish_cloud_sync "$TMP/cockpit-cloud-sync/x/cockpit-cloud-sync"
}

finish_cloud_sync() {
    user_install "$1" cloud-sync || return 1
    say "  Open Cloud Sync in Cockpit once with administrative access to install or update its job runner."
}

do_settings() {
    tag=$1
    per_user_archive cockpit-settings "$tag" "cockpit-settings-$tag.tar.gz" cockpit-settings || return
    finish_settings "$TMP/cockpit-settings/x/cockpit-settings"
}

do_tailscale() {
    tag=$1
    per_user_archive cockpit-tailscale "$tag" "cockpit-tailscale-$tag.tar.gz" cockpit-tailscale || return
    user_install "$TMP/cockpit-tailscale/x/cockpit-tailscale" tailscale
}

finish_settings() {
    stage=$1
    [ -f "$stage/cockpit-settings-runner" ] || { say "  cockpit-settings-runner is missing"; return 1; }
    # The interface goes in first: if that fails, the helper it talks to is unchanged.
    mv "$stage/cockpit-settings-runner" "$TMP/settings-runner" || return 1
    user_install "$stage" cockpit-settings || return 1
    install -d -m 0755 "$ROOT/usr/local/sbin" || return 1
    install -m 0755 "$TMP/settings-runner" "$ROOT/usr/local/sbin/cockpit-settings-runner.new" || return 1
    if [ -z "$ROOT" ]; then chown root:root "$ROOT/usr/local/sbin/cockpit-settings-runner.new" || return 1; fi
    mv "$ROOT/usr/local/sbin/cockpit-settings-runner.new" "$ROOT/usr/local/sbin/cockpit-settings-runner" || return 1
    move_from_old_name
}

# Settings was called System (package cockpit-system) before it was renamed. Carry its
# schedule, logs, web ports redirect and Disable overrides over, then delete the old copy.
move_from_old_name() {
    if [ -z "$ROOT" ]; then
        if out=$("$ROOT/usr/local/sbin/cockpit-settings-runner" migrate 2>&1); then
            printf '%s\n' "$out" | grep -q '"done": \[\]' || say "  moved over from System: $out"
        else
            say "  could not move everything over from System: $out"; return 1
        fi
    fi
    delete_from_account cockpit-system || return 1
    for path in "$ROOT/usr/local/sbin/cockpit-system-runner" "$ROOT/etc/cron.d/cockpit-system"; do
        if [ -e "$path" ] || [ -L "$path" ]; then rm -f -- "$path"; say "  deleted $path"; fi
    done
}


# ---------- the code on GitHub, used when it is newer than the latest release ----------

# Download the main branch once and unpack it; prints the unpacked folder.
source_tree() { # repo
    dir="$TMP/$1-source"
    if [ -f "$dir/top" ]; then printf '%s\n' "$dir/x/$(cat "$dir/top")"; return; fi
    mkdir -p "$dir"
    if [ -n "$RELEASES" ]; then
        cp "$RELEASES/$1/source.tar.gz" "$dir/source.tar.gz" 2>/dev/null || return 1
    else
        curl -fsSL --proto '=https' --tlsv1.2 -o "$dir/source.tar.gz" \
            "https://github.com/$OWNER/$1/archive/refs/heads/main.tar.gz" 2>/dev/null || return 1
    fi
    top=$(tar -tzf "$dir/source.tar.gz" | head -n 1 | cut -d/ -f1)
    case "$top" in ""|.|..|*[!A-Za-z0-9._-]*) say "  unexpected source archive" >&2; return 1 ;; esac
    unpack "$dir/source.tar.gz" "$top" "$dir/x" >&2 || return 1
    printf '%s\n' "$top" > "$dir/top"
    printf '%s\n' "$dir/x/$top"
}

clean_version() { tr -cd '0-9.' | head -c 32; }

# The version a plugin folder holds (the same rules Settings' Plugins page uses).
folder_version() { # package-id folder
    case "$1" in
        storage-console) sed -n 's/^const STORAGE_CONSOLE_VERSION = "\([0-9.]*\)";$/\1/p' "$2/app.js" 2>/dev/null | head -n 1 | clean_version ;;
        disk-usage) head -n 1 "$(realpath "$2" 2>/dev/null)/../VERSION" 2>/dev/null | clean_version ;;
        *) head -n 1 "$2/VERSION" 2>/dev/null | clean_version ;;
    esac
}

source_version() { # plugin source-folder
    case "$1" in
        media-manager) head -n 1 "$2/payload/VERSION" 2>/dev/null | clean_version ;;
        storage-console) folder_version storage-console "$2/src" ;;
        *) head -n 1 "$2/VERSION" 2>/dev/null | clean_version ;;
    esac
}

package_id() {
    case "$1" in media-manager) echo disk-usage ;; settings) echo cockpit-settings ;; *) echo "$1" ;; esac
}

# Which folder Cockpit loads each package from for this account ("name path" lines).
packages() {
    if command -v cockpit-bridge >/dev/null 2>&1; then
        runuser -u "$user" -- env HOME="$home" LC_ALL=C cockpit-bridge --packages 2>/dev/null |
            awk '{ path = $NF; if (path ~ /^\//) print $1, path }'
    fi
}

loaded_folder() { # package-id
    found=$(packages | awk -v n="$1" '$1 == n { print $2; exit }')
    if [ -n "$found" ]; then printf '%s\n' "$found"; return; fi
    # Without cockpit-bridge, look where Cockpit would: the account first, then the system.
    for dir in "$data_home/cockpit/$1" "$ROOT/usr/local/share/cockpit/$1" "$ROOT/usr/share/cockpit/$1"; do
        if [ -e "$dir/manifest.json" ]; then printf '%s\n' "$dir"; return; fi
    done
}

# Media Manager and Storage Console are installed for the whole system. An older copy
# in the account's own Cockpit folder would hide them, so it is moved to NAME-backups.
unshadow() { # plugin
    case "$1" in
        media-manager) names="disk-usage cockpit-plugins" ;;
        storage-console) names="storage-console" ;;
        *) return 0 ;;
    esac
    for pkg in $names; do
        [ -e "$data_home/cockpit/$pkg" ] || [ -L "$data_home/cockpit/$pkg" ] || continue
        say "  moving an older copy in $data_home/cockpit/$pkg aside (it hid the system-wide install)"
        # shellcheck disable=SC2016  # expanded by the user's shell
        runuser -u "$user" -- env NAME="$pkg" BASE="$data_home/cockpit" STAMP="$(date +%Y%m%d-%H%M%S)" sh -eu -c '
            mkdir -p "$BASE/$NAME-backups"
            dest="$BASE/$NAME-backups/$STAMP" n=1
            while [ -e "$dest" ]; do dest="$BASE/$NAME-backups/$STAMP-$n"; n=$((n + 1)); done
            mv "$BASE/$NAME" "$dest"' || return 1
    done
}

stage_files() { # from-folder to-folder files...
    from=$1 to=$2; shift 2
    mkdir -p "$to" || return 1
    for file in "$@"; do
        if [ -f "$from/$file" ]; then cp "$from/$file" "$to/$file" || return 1; fi
    done
    [ -f "$to/manifest.json" ] || { say "  the source has no manifest.json"; return 1; }
    chmod -R a+rX "$to"
}

# Storage Console from the code: as a .deb where apt is used (so it replaces the package
# a release installed), otherwise with its own installer copying the files.
storage_console_from_source() { # source-folder version
    if [ -z "$ROOT" ] && command -v dpkg-deb >/dev/null 2>&1 && command -v apt-get >/dev/null 2>&1; then
        pkg="$TMP/cockpit-storage-console_$2_all"
        install -d -m 0755 "$pkg/DEBIAN" "$pkg/usr/share/cockpit/storage-console" "$pkg/usr/share/doc/cockpit-storage-console" || return 1
        install -m 0644 "$1"/src/* "$pkg/usr/share/cockpit/storage-console/" || return 1
        install -m 0644 "$1/LICENSE" "$1/README.md" "$pkg/usr/share/doc/cockpit-storage-console/" 2>/dev/null || true
        cat > "$pkg/DEBIAN/control" <<EOF
Package: cockpit-storage-console
Version: $2
Section: admin
Priority: optional
Architecture: all
Depends: cockpit-bridge (>= 300)
Recommends: cockpit, samba
Maintainer: rzv1dk <rzv1dk@users.noreply.github.com>
Homepage: https://github.com/$OWNER/cockpit-storage-console
Description: Cockpit plugin for NAS users, groups and shared folders
EOF
        dpkg-deb --root-owner-group --build "$pkg" "$pkg.deb" >/dev/null || return 1
        chmod 0644 "$pkg.deb"
        DEBIAN_FRONTEND=noninteractive apt-get install -y --allow-downgrades "$pkg.deb" >/dev/null || return 1
    else
        sh "$1/install.sh" || return 1
    fi
}

from_source() { # plugin source-folder version
    say "  installing $3 from the main branch on GitHub"
    case "$1" in
        media-manager)
            out="$TMP/media-manager-built"
            sh "$2/package-release" "$out" >/dev/null || return 1
            if [ "$deps" = 1 ]; then sh "$out/install.sh" --user "$user" --from "$out" || return 1
            else sh "$out/install.sh" --user "$user" --from "$out" --no-deps || return 1; fi ;;
        storage-console)
            storage_console_from_source "$2" "$3" || return 1 ;;
        cloud-sync)
            stage_files "$2" "$TMP/cloud-sync-stage" app.js sync.js app.css index.html manifest.json README.md VERSION LICENSE cloud-sync-run || return 1
            finish_cloud_sync "$TMP/cloud-sync-stage" ;;
        settings)
            stage_files "$2" "$TMP/settings-stage" app.js system.js app.css index.html manifest.json README.md VERSION updater.py cockpit-settings-runner || return 1
            finish_settings "$TMP/settings-stage" ;;
        tailscale)
            stage_files "$2" "$TMP/tailscale-stage" app.js ts.js app.css index.html manifest.json README.md VERSION LICENSE || return 1
            user_install "$TMP/tailscale-stage" tailscale ;;
    esac
}

# True when version $1 is newer than $2.
newer() { [ -n "$1" ] && [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }

# ---------- removing ----------
# Remove deletes the plugin's program files. Settings, jobs, schedules, media and logs stay.
# Media Manager and Storage Console are first removed with their own installers' --uninstall.
delete_from_account() { # package-folder-name: the folder and its update backups, as the account
    # shellcheck disable=SC2016  # expanded by the user's shell
    runuser -u "$user" -- env NAME="$1" BASE="$data_home/cockpit" sh -eu -c '
        for d in "$BASE/$NAME" "$BASE/$NAME-backups"; do
            if [ -e "$d" ] || [ -L "$d" ]; then rm -rf -- "$d"; echo "  deleted $d"; fi
        done'
}

# A plugin that is removed no longer needs Settings' Disable override.
forget_override() { # package-folder-name
    file="$ROOT/etc/cockpit/$1.override.json"
    if [ -f "$file" ] && grep -Eq 'disabled-by-cockpit-(settings|system)' "$file"; then
        if [ -f "$ROOT/var/lib/cockpit-settings/page-overrides/$1.override.json" ]; then
            mv "$ROOT/var/lib/cockpit-settings/page-overrides/$1.override.json" "$file"
        else
            rm -f "$file"
        fi
    fi
}

remove_plugin() { # plugin
    case "$1" in
        media-manager)
            src=$(source_tree cockpit-media-manager) || { say "  could not download Media Manager's installer"; return 1; }
            sh "$src/install.sh" --uninstall --user "$user" || return 1
            for path in "$ROOT/opt/cockpit-media-manager" "$ROOT/usr/local/sbin/cockpit-media-manager-update"; do
                if [ -e "$path" ] || [ -L "$path" ]; then rm -rf -- "$path"; say "  deleted $path"; fi
            done
            delete_from_account disk-usage && delete_from_account cockpit-plugins || return 1
            forget_override disk-usage
            say "  Media Manager's settings (/etc/cockpit-media-manager), saved connections and your media are kept." ;;
        storage-console)
            src=$(source_tree cockpit-storage-console) || { say "  could not download Storage Console's installer"; return 1; }
            sh "$src/install.sh" --uninstall || return 1
            delete_from_account storage-console || return 1
            forget_override storage-console
            say "  Users, groups, shares, NFS exports and services are not changed." ;;
        cloud-sync)
            delete_from_account cloud-sync || return 1
            forget_override cloud-sync
            say "  Cloud Sync's jobs, schedules, credentials and job runner are kept, so scheduled jobs keep running." ;;
        tailscale)
            delete_from_account tailscale || return 1
            forget_override tailscale
            say "  Tailscale itself keeps running, with its login and settings unchanged." ;;
        settings)
            delete_from_account cockpit-settings || return 1
            delete_from_account cockpit-system || return 1
            for path in "$ROOT/usr/local/sbin/cockpit-settings-runner" "$ROOT/etc/cron.d/cockpit-settings" \
                "$ROOT/usr/local/sbin/cockpit-system-runner" "$ROOT/etc/cron.d/cockpit-system"; do
                if [ -e "$path" ] || [ -L "$path" ]; then rm -f -- "$path"; say "  deleted $path"; fi
            done
            forget_override cockpit-settings
            forget_override cockpit-system
            say "  Settings' logs and settings are kept. To install it again, run this installer from the command line." ;;
    esac
}

# Everything below runs through tee: shown as it happens and kept in Settings' logs.
run_all() {
    # shellcheck disable=SC2016  # expanded by the user's shell
    data_home=$(runuser -u "$user" -- env HOME="$home" sh -c 'printf %s "${XDG_DATA_HOME:-$HOME/.local/share}"')
    if [ -n "$remove" ]; then
        failed=""
        for name in $selected; do
            say ""
            say "== removing $name"
            if ( remove_plugin "$name" ); then say "  removed"; else say "  FAILED"; failed="$failed $name"; fi
        done
        say ""
        [ -z "$failed" ] || { say "Failed to remove:$failed"; exit 1; }
        say "Removed:$selected. Reload Cockpit in your browser to see the change."
        exit 0
    fi

    ok="" failed="" current=""
    for name in $selected; do
        repo="cockpit-$name" id=$(package_id "$name")
        say ""
        say "== $name"
        folder=$(loaded_folder "$id")
        have=""
        [ -z "$folder" ] || have=$(folder_version "$id" "$folder")
        case "$name:$folder" in
            media-manager:"$data_home"/cockpit/*|storage-console:"$data_home"/cockpit/*)
                say "  a copy in your account ($folder, ${have:-unknown version}) hides the system-wide install"
                have="" folder="" ;;
        esac
        tag=$(latest "$repo" 2>/dev/null) || tag=""
        release=${tag#v}
        src=$(source_tree "$repo") || src=""
        code=""
        [ -z "$src" ] || code=$(source_version "$name" "$src")
        [ -n "$release$code" ] || { say "  could not reach GitHub for $repo"; failed="$failed $name"; continue; }
        # The newest of the latest release and the code on the main branch.
        if newer "$code" "$release"; then want=$code use=source; else want=$release use=release; fi
        say "  installed: ${have:-none}${folder:+ ($folder)} · latest release: ${release:-none} · main branch: ${code:-unknown}"
        if [ -n "$have" ] && ! newer "$want" "$have"; then
            say "  already up to date"; current="$current $name"
            unshadow "$name" || failed="$failed $name"
            continue
        fi
        case "$name" in
            media-manager) step=do_media_manager ;;
            storage-console) step=do_storage_console ;;
            cloud-sync) step=do_cloud_sync ;;
            settings) step=do_settings ;;
            tailscale) step=do_tailscale ;;
        esac
        status=2
        if [ "$use" = release ]; then
            say "  installing release $release"
            if ( $step "$tag" ); then status=0; else status=$?; fi
            [ "$status" != 2 ] || say "  the release has no installable files"
        fi
        # A failed checksum never falls back to the code; only a missing release does.
        if [ "$status" = 2 ]; then
            if [ -n "$src" ] && [ -n "$code" ]; then
                if ( from_source "$name" "$src" "$code" ); then status=0; else status=$?; fi
            else
                say "  could not download the code"; status=1
            fi
        fi
        if [ "$status" = 0 ]; then unshadow "$name" || status=1; fi
        if [ "$status" = 0 ]; then ok="$ok $name"; else say "  FAILED"; failed="$failed $name"; fi
    done

    # Keep a root-owned copy of this installer for Settings' Plugins page (Update all), taken
    # from the Settings repository's main branch like the script itself.
    self_install() {
        src=$(source_tree cockpit-settings) || return 0
        [ -f "$src/install-all.sh" ] && sh -n "$src/install-all.sh" 2>/dev/null || return 0
        target="$ROOT/usr/local/sbin/cockpit-plugins-update"
        install -d -m 0755 "$ROOT/usr/local/sbin" &&
            install -m 0755 "$src/install-all.sh" "$target.new" || return 0
        if [ -z "$ROOT" ]; then chown root:root "$target.new" || { rm -f "$target.new"; return 0; }; fi
        mv "$target.new" "$target"
    }
    self_install

    say ""
    say "Cockpit now loads, for $user:"
    for name in $selected; do
        id=$(package_id "$name")
        folder=$(loaded_folder "$id")
        if [ -n "$folder" ]; then say "  $name $(folder_version "$id" "$folder") from $folder"; else say "  $name: not found"; fi
    done
    say ""
    [ -z "$ok" ] || say "Installed or updated:$ok"
    [ -z "$current" ] || say "Already up to date:$current"
    if [ -n "$failed" ]; then
        say "Failed:$failed (the others were not affected; run the command again to retry)"
        exit 1
    fi
    say "Reload Cockpit in your browser (Ctrl+Shift+R) to see the changes."
}

# ---------- logging: each run is kept beside Settings' own logs (Settings, Logs) ----------
LOGDIR="$ROOT/var/log/cockpit-settings"
if [ -n "$remove" ]; then action="Plugins: remove $(printf '%s' "$selected" | sed 's/^ //; s/ /, /g')"
elif [ -n "$only$skip" ]; then action="Plugins: install or update $(printf '%s' "$selected" | sed 's/^ //; s/ /, /g')"
else action="Plugins: install or update all"; fi
ident="$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
started=$(date -u +%Y-%m-%dT%H:%M:%S+00:00)
LOG=""
if install -d -m 0700 "$LOGDIR" 2>/dev/null && (umask 077; : > "$LOGDIR/$ident.log") 2>/dev/null; then
    LOG="$LOGDIR/$ident.log"
fi
if [ -n "$LOG" ]; then
    { ( run_all ); echo $? > "$TMP/rc"; } 2>&1 | tee -a "$LOG"
else
    { ( run_all ); echo $? > "$TMP/rc"; } 2>&1
fi
rc=$(cat "$TMP/rc" 2>/dev/null || echo 1)
if [ -n "$LOG" ]; then
    if [ "$rc" = 0 ]; then result='"status": "ok"'; else result='"status": "failed", "error": "See the log for the plugins that failed."'; fi
    printf '{"id": "%s", "action": "%s", "started": "%s", "finished": "%s", %s}\n' \
        "$ident" "$action" "$started" "$(date -u +%Y-%m-%dT%H:%M:%S+00:00)" "$result" > "$LOGDIR/.$ident.json.tmp" &&
        chmod 0600 "$LOGDIR/.$ident.json.tmp" && mv "$LOGDIR/.$ident.json.tmp" "$LOGDIR/$ident.json"
    say "This run's log is kept in Settings, Logs ($LOG)."
fi
exit "$rc"
