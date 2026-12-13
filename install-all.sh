#!/bin/sh
# Install or update all four Cockpit plugins from their latest GitHub releases:
# Media Manager, Storage Console, Cloud Sync and System. Running it again updates
# whatever is out of date; settings, jobs, media and logs are never touched.
#
#   curl -fsSL https://raw.githubusercontent.com/rzv1dk/cockpit-system/main/install-all.sh | sudo sh -s -- --user NAME
#
# --user NAME   the Cockpit account you sign in with (default: the sudo user). Cloud Sync
#               and System are installed for this account; Media Manager's background
#               services run as it.
# --only LIST   only these, comma separated: media-manager,storage-console,cloud-sync,system
# --skip LIST   all except these
# --no-deps     don't install packages with apt (Cockpit, Python, ffmpeg and so on)
#
# Every release download is checked against the SHA-256 checksum published with it.
# A plugin with no installable release yet is built from its repository's main branch
# instead (no release checksum exists for that); releases are used again once published.
set -eu

OWNER="rzv1dk"
ALL="media-manager storage-console cloud-sync system"
user="${SUDO_USER:-}" only="" skip="" deps=1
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
        -h|--help) sed -n '2,16p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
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

selected=""
for name in $ALL; do
    if [ -n "$only" ]; then case ",$only," in *",$name,"*) ;; *) continue ;; esac; fi
    case ",$skip," in *",$name,"*) continue ;; esac
    selected="$selected $name"
done
for name in $(printf '%s' "$only,$skip" | tr ',' ' '); do
    case " $ALL " in *" $name "*) ;; *) die "unknown plugin: $name (choose from: $ALL)" ;; esac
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

installed_version() { # file
    runuser -u "$user" -- cat "$1" 2>/dev/null | head -n 1 | tr -cd '0-9.' || true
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

do_system() {
    tag=$1
    per_user_archive cockpit-system "$tag" "cockpit-system-$tag.tar.gz" cockpit-system || return
    finish_system "$TMP/cockpit-system/x/cockpit-system"
}

finish_system() {
    stage=$1
    [ -f "$stage/cockpit-system-runner" ] || { say "  cockpit-system-runner is missing"; return 1; }
    # The interface goes in first: if that fails, the helper it talks to is unchanged.
    mv "$stage/cockpit-system-runner" "$TMP/system-runner" || return 1
    user_install "$stage" cockpit-system || return 1
    install -d -m 0755 "$ROOT/usr/local/sbin" || return 1
    install -m 0755 "$TMP/system-runner" "$ROOT/usr/local/sbin/cockpit-system-runner.new" || return 1
    if [ -z "$ROOT" ]; then chown root:root "$ROOT/usr/local/sbin/cockpit-system-runner.new" || return 1; fi
    mv "$ROOT/usr/local/sbin/cockpit-system-runner.new" "$ROOT/usr/local/sbin/cockpit-system-runner" || return 1
}

# ---------- building from source, when there is no installable release ----------

# Download the main branch and unpack it; prints the unpacked folder.
source_tree() { # repo
    dir="$TMP/$1-source"; mkdir -p "$dir"
    if [ -n "$RELEASES" ]; then
        cp "$RELEASES/$1/source.tar.gz" "$dir/source.tar.gz" 2>/dev/null || { say "  no source available" >&2; return 1; }
    else
        curl -fsSL --proto '=https' --tlsv1.2 -o "$dir/source.tar.gz" \
            "https://github.com/$OWNER/$1/archive/refs/heads/main.tar.gz" || { say "  could not download the source" >&2; return 1; }
    fi
    top=$(tar -tzf "$dir/source.tar.gz" | head -n 1 | cut -d/ -f1)
    case "$top" in ""|.|..|*[!A-Za-z0-9._-]*) say "  unexpected source archive" >&2; return 1 ;; esac
    unpack "$dir/source.tar.gz" "$top" "$dir/x" >&2 || return 1
    printf '%s\n' "$dir/x/$top"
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

source_version() { # file
    head -n 1 "$1" 2>/dev/null | tr -cd '0-9.' || true
}

from_source() { # plugin installed-version
    name=$1 have=$2
    src=$(source_tree "cockpit-$name") || return 1
    case "$name" in
        media-manager) want=$(source_version "$src/payload/VERSION") ;;
        cloud-sync|system) want=$(source_version "$src/VERSION") ;;
        *) want="" ;;
    esac
    if [ -n "$want" ] && [ "$have" = "$want" ]; then say "  $have is already the latest (main branch)"; return 3; fi
    say "  no installable release yet: installing ${want:-the current version} from the main branch"
    case "$name" in
        media-manager)
            out="$TMP/media-manager-built"
            sh "$src/package-release" "$out" >/dev/null || return 1
            if [ "$deps" = 1 ]; then sh "$out/install.sh" --user "$user" --from "$out" || return 1
            else sh "$out/install.sh" --user "$user" --from "$out" --no-deps || return 1; fi ;;
        storage-console)
            sh "$src/install.sh" || return 1 ;;
        cloud-sync)
            stage_files "$src" "$TMP/cloud-sync-stage" app.js sync.js app.css index.html manifest.json README.md VERSION LICENSE cloud-sync-run || return 1
            finish_cloud_sync "$TMP/cloud-sync-stage" ;;
        system)
            stage_files "$src" "$TMP/system-stage" app.js system.js app.css index.html manifest.json README.md VERSION updater.py cockpit-system-runner || return 1
            finish_system "$TMP/system-stage" ;;
    esac
}

# True when version $1 is newer than $2.
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }

# shellcheck disable=SC2016  # expanded by the user's shell
data_home=$(runuser -u "$user" -- env HOME="$home" sh -c 'printf %s "${XDG_DATA_HOME:-$HOME/.local/share}"')
ok="" failed="" current=""
for name in $selected; do
    repo="cockpit-$name"
    case "$name" in
        cloud-sync) have=$(installed_version "$data_home/cockpit/cloud-sync/VERSION") ;;
        system) have=$(installed_version "$data_home/cockpit/cockpit-system/VERSION") ;;
        media-manager) have=$(head -n 1 "$ROOT/opt/cockpit-media-manager/current/VERSION" 2>/dev/null | tr -cd '0-9.' || true) ;;
        storage-console) have=$(dpkg-query -W -f '${Version}' cockpit-storage-console 2>/dev/null || true) ;;
    esac
    say ""
    say "== $name"
    tag=$(latest "$repo" 2>/dev/null) || tag=""
    if [ -n "$tag" ] && [ "$have" = "${tag#v}" ]; then
        say "  $have is already the latest"; current="$current $name"; continue
    fi
    if [ -n "$tag" ] && [ -n "$have" ] && newer "$have" "${tag#v}"; then
        say "  $have is newer than the latest release (${tag#v}); left as it is"; current="$current $name"; continue
    fi
    case "$name" in
        media-manager) step=do_media_manager ;;
        storage-console) step=do_storage_console ;;
        cloud-sync) step=do_cloud_sync ;;
        system) step=do_system ;;
    esac
    status=2
    if [ -n "$tag" ]; then
        say "  installing ${tag#v}${have:+ (was $have)}"
        if ( $step "$tag" ); then status=0; else status=$?; fi
    fi
    # Only a missing release falls back to the source; a failed checksum never does.
    if [ "$status" = 2 ]; then
        if ( from_source "$name" "$have" ); then status=0; else status=$?; fi
    fi
    case "$status" in
        0) ok="$ok $name" ;;
        3) current="$current $name" ;;
        *) say "  FAILED"; failed="$failed $name" ;;
    esac
done

say ""
[ -z "$ok" ] || say "Installed or updated:$ok"
[ -z "$current" ] || say "Already up to date:$current"
if [ -n "$failed" ]; then
    say "Failed:$failed (the others were not affected; run the command again to retry)"
    exit 1
fi
say "Reload Cockpit in your browser to see the changes."
