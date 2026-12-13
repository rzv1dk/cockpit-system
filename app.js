"use strict";

const VERSION = "0.2.7";
const VERSION_LABEL = VERSION;
function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
        if (v === null || v === undefined || v === false) continue;
        if (k === "class") el.className = v;
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "value") el.value = v;
        else if (k === "checked" || k === "disabled") el[k] = !!v;
        else el.setAttribute(k, v === true ? "" : v);
    }
    for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false) continue;
        el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
}
const ICONS = {
    logo: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M8 10l3 3 5-6"/>',
    overview: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    updates: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
    release: '<path d="M12 20V8M6 14l6-6 6 6M5 4h14"/>',
    schedule: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
    logs: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/>',
    plugins: '<path d="M9 3v4M15 3v4M7 7h10v4a5 5 0 0 1-10 0z"/><path d="M12 16v5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.9 4.9 7 7M17 17l2.1 2.1M2 12h3M19 12h3M4.9 19.1 7 17M17 7l2.1-2.1"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
};
function icon(name) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("class", "ic");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[name]; // constant strings only
    return s;
}
const iconBtn = (name, label, action) =>
    h("button", { class: "btn iconbtn", type: "button", title: label, "aria-label": label, onclick: action }, icon(name));
const button = (label, action, opts = {}) => h("button", {
    class: `btn ${opts.kind || ""}`, type: "button", onclick: action, disabled: opts.disabled,
}, label);
const badge = (label, kind = "") => h("span", { class: `badge ${kind}` }, label);
const panel = (title, ...content) => h("div", { class: "panel" }, h("div", { class: "panel-title" }, title), h("div", { class: "panel-body" }, ...content));
const banner = (kind, ...content) => h("div", { class: `banner ${kind}` }, h("div", { class: "txt" }, ...content));
const state = {
    page: "overview", admin: null, data: null, error: "", busy: false,
    packages: null, packagesError: "", packagesBusy: false, packagesChecked: 0, packagesMarker: "",
    releaseAvailable: null, releaseError: "", releaseBusy: false, releaseChecked: 0,
    github: null, githubError: "", githubBusy: false,
    plugins: null, pluginsError: "", pluginsBusy: false, pluginLatest: {}, pluginsChecked: false, pluginInstalling: "",
    installRun: null, // { title, output, running, ok }
    cockpitPages: null, cockpitPagesError: "", pageRemoving: "",
    otherRepos: null, otherLatest: {}, otherDraft: "", otherStatus: "",
    extractBusy: false, extractDownloading: false, extractResult: null, extractError: "",
    webRedirect: null, webRedirectError: "", webRedirectBusy: false,
    installType: null,
};
function formatBytes(n) {
    if (!Number.isFinite(n) || n < 0) return "unknown size";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
    return `${(n / 1024 / 1024).toFixed(1)} MiB`;
}
let poll = null;

function toast(message, bad = false) {
    let box = document.querySelector(".toasts");
    if (!box) { box = h("div", { class: "toasts" }); document.body.append(box) }
    const t = h("div", { class: `toast ${bad ? "bad" : ""}`, role: "status" }, message);
    box.append(t); setTimeout(() => t.remove(), bad ? 10000 : 4000);
}
function modal(title, content, label, action) {
    const err = h("div", { class: "err", role: "alert" });
    const submit = action ? button(label, save, { kind: "primary" }) : null;
    const overlay = h("div", { class: "overlay" },
        h("div", { class: "modal", role: "dialog", "aria-label": title },
            h("div", { class: "modal-head" }, title),
            h("div", { class: "modal-body" }, content),
            h("div", { class: "modal-foot" }, err, button(action ? "Cancel" : "Close", () => overlay.remove()), submit)));
    async function save() {
        err.textContent = ""; submit.disabled = true;
        try { await action(); overlay.remove() }
        catch (e) { err.textContent = e.message }
        finally { submit.disabled = false }
    }
    document.body.append(overlay);
}
async function refresh() {
    clearTimeout(poll);
    if (state.admin !== true) { render(); return }
    try {
        state.data = await SYS.status(); state.error = "";
        if (state.page === "settings" && state.data.version === VERSION) loadWebRedirect();
        const marker = (state.data.history || []).find(r => ["update", "upgrade", "scheduled", "preflight", "release"].includes(r.action));
        const signature = marker ? `${marker.id}:${marker.status}` : "";
        if (!state.data.running && state.data.version === VERSION) {
            if (!state.packagesBusy && (!state.packagesChecked || signature !== state.packagesMarker || Date.now() - state.packagesChecked > 300000)) {
                state.packagesMarker = signature;
                checkPackages();
            }
            if (!state.releaseBusy && (!state.releaseChecked || Date.now() - state.releaseChecked > 6 * 60 * 60 * 1000)) checkRelease();
        }
    } catch (e) { state.error = e.message }
    render();
    poll = setTimeout(() => { if (document.hidden) { poll = setTimeout(refresh, 15000) } else refresh() }, state.data?.running ? 4000 : 20000);
}
async function checkPackages() {
    if (state.packagesBusy || state.data?.running || state.data?.version !== VERSION) return;
    state.packagesBusy = true; state.packagesError = ""; render();
    try { state.packages = await SYS.updates() }
    catch (e) { state.packages = null; state.packagesError = e.message }
    finally { state.packagesChecked = Date.now(); state.packagesBusy = false; render() }
}
async function checkRelease() {
    if (state.releaseBusy || state.data?.running || state.data?.version !== VERSION) return;
    state.releaseBusy = true; state.releaseError = ""; render();
    try { state.releaseAvailable = await SYS.releaseAvailability() }
    catch (e) { state.releaseAvailable = null; state.releaseError = e.message }
    finally { state.releaseChecked = Date.now(); state.releaseBusy = false; render() }
}
async function checkGithub() {
    if (state.githubBusy) return;
    state.githubBusy = true; state.githubError = ""; render();
    try { state.github = await SYS.githubLatest() }
    catch (e) { state.github = null; state.githubError = e.message }
    finally { state.githubBusy = false; render() }
}
function updateFromGithub() {
    const tag = state.github?.tag;
    if (state.installType !== "user" || !tag || SYS.compareVersions(VERSION, tag) !== -1) return;
    modal("Update Settings from GitHub", [
        h("p", {}, `Install ${tag} from the public rzv1dk/cockpit-settings release? Downloaded files are checked against SHA256SUMS over HTTPS, but are not independently signed.`),
        banner("warn", "Only continue if you trust this GitHub repository: the updated helper runs with administrative privileges. Existing helper and interface files are backed up. Keep this page open until the update completes. If an update fails partway, the helper and interface may temporarily have different versions. A scheduled job starting while the helper is replaced may be skipped."),
    ], "Install update", async () => {
        state.busy = true; render();
        try {
            await SYS.updateFromGithub(tag);
            toast("Settings updated; reloading.");
            window.location.reload();
        } finally { state.busy = false; render() }
    });
}
async function action(fn, message) {
    state.busy = true; render();
    try { await fn(); if (message) toast(message) }
    catch (e) { toast(e.message, true) }
    finally {
        state.busy = false;
        await refresh();
        setTimeout(refresh, 1500);
    }
}
function confirmStart(kind) {
    const update = kind === "update";
    const message = update
        ? "Refresh package indexes with apt-get update? This downloads repository metadata but does not install package upgrades."
        : "Install available package updates with apt-get upgrade? New dependencies may be installed, package removals are blocked, and existing configuration files are kept where possible. Package scripts can restart services. This action does not itself request a reboot.";
    modal(update ? "Refresh package lists" : "Install package updates", h("p", {}, message), update ? "Refresh" : "Install updates",
        () => action(() => SYS.start(kind), update ? "Package list refresh started." : "Package upgrade started."));
}
function preflightStart() {
    modal("Release upgrade preflight", [
        h("p", {}, "Check package and dpkg state, root free space, held packages and the next release offered by Ubuntu. This does not perform the release upgrade."),
        h("p", {}, "The check refreshes APT package indexes, contacts Ubuntu and can take several minutes. It cannot verify your backup."),
    ], "Run preflight", () => action(() => SYS.start("preflight"), "Preflight started; see Logs for details."));
}
function releaseStart(data) {
    const target = data.preflight.target;
    const form = { backup: false, consequences: false, typed: "" };
    const content = [
        banner("warn", h("b", {}, `Upgrade to Ubuntu ${target}. `),
            "This one-click upgrade uses Ubuntu’s noninteractive frontend. It automatically accepts prompts, can remove packages, disable third-party repositories, interrupt services and may reboot. It cannot be rolled back automatically."),
        h("p", {}, "Take and verify a restorable backup or Proxmox snapshot first. The preflight cannot verify that backup. Keep console access available."),
        h("label", { class: "check" }, h("input", { type: "checkbox", onchange: e => { form.backup = e.target.checked } }), "I have verified a restorable backup or snapshot."),
        h("label", { class: "check" }, h("input", { type: "checkbox", onchange: e => { form.consequences = e.target.checked } }), "I understand packages may be removed and the system may reboot."),
        h("p", {}, `Type ${target} to confirm:`),
        h("input", { type: "text", autocomplete: "off", oninput: e => { form.typed = e.target.value } }),
    ];
    modal("Confirm Ubuntu release upgrade", content, "Start release upgrade", async () => {
        if (!form.backup || !form.consequences || form.typed !== target) throw new Error("Confirm both warnings and type the target release exactly.");
        await SYS.start("release", target);
        toast("Release upgrade started. Monitor the log and keep console access available.");
        await refresh(); setTimeout(refresh, 1500);
    });
}
function showLog(entry) {
    const output = h("pre", { class: "cmd", "aria-label": "Operation log" }, "Loading…");
    async function update() {
        try { output.textContent = await SYS.log(entry.id) }
        catch (e) { output.textContent = e.message }
    }
    modal(`Log — ${entry.action}`, [h("p", { class: "help" }, "Showing the last 128 KiB; the complete log remains on disk."), button("Refresh log", update), output], null, null);
    update();
}
function clearLogs() {
    modal("Clear logs and history", h("p", {}, "Permanently delete all Settings plugin log files and their history records? Package settings, schedules and the release preflight are kept. Clearing is refused while an operation is running."),
        "Clear logs", async () => {
            const r = await SYS.clear();
            toast(`Removed ${r.removed} log and history files.`);
            await refresh();
        });
}
async function generateExtract() {
    if (state.extractBusy || state.extractDownloading) return;
    state.extractBusy = true; state.extractError = ""; render();
    try {
        state.extractResult = await SYS.extract(true);
        await downloadExtract();
    } catch (e) {
        state.extractError = `Could not generate the archive: ${e.message}`;
    } finally {
        state.extractBusy = false; render();
    }
}
async function downloadExtract() {
    const result = state.extractResult;
    if (!result || state.extractDownloading) return;
    state.extractDownloading = true; state.extractError = ""; render();
    try {
        const url = await SYS.downloadUrl(result);
        state.extractResult = { ...result, url };
        const link = h("a", { href: url, download: result.name, hidden: true });
        document.body.append(link);
        link.click();
        link.remove();
        toast("Archive saved on the server. Browser download requested.");
    } catch (e) {
        state.extractError = `Archive saved on the server. Browser download failed: ${e.message}`;
    } finally {
        state.extractDownloading = false; render();
    }
}
function scheduleEnable() {
    const time = h("input", { type: "time", value: state.data?.schedule?.time || "02:30" });
    const duplicate = state.data?.legacyPatchTimer === "active" || state.data?.aptDailyTimer === "active";
    modal("Configure daily package updates", [
        h("label", {}, "Time (server local time) ", time),
        h("p", {}, "Runs apt-get update and apt-get upgrade daily."),
        duplicate ? banner("warn", `Another automatic patch timer is active. Schedules may overlap${state.data?.legacyPatchTimer === "active" ? `, and ${state.data.otherPatcherName || "the other patch job"} may reboot this server` : ""}. The Settings plugin does not disable it.`) : null,
        state.data?.cron !== "active" ? banner("warn", "Cron is not running, so this schedule will not run until cron is started separately.") : null,
    ], "Save schedule", async () => { await SYS.schedule("enable", time.value); toast("Daily schedule saved."); await refresh() });
}
function scheduleDisable() {
    modal("Disable Settings schedule", h("p", {}, "Disable only the Settings plugin schedule? Shared cron and other update timers are unchanged."),
        "Disable schedule", async () => { await SYS.schedule("disable"); toast("Daily schedule disabled."); await refresh() });
}
function title(name, description) {
    return h("div", { class: "page-head" }, h("div", {}, h("h1", {}, name), h("p", {}, description)));
}
function warnings(d) {
    return [
        d && d.version !== VERSION ? banner("bad", `The privileged helper (${d.version || "unknown"}) and web interface (${VERSION}) do not match. Updating operations are disabled until the versions match; use Settings to retry the GitHub update or inspect backups.`) : null,
        d?.legacyPatchTimer === "active" ? banner("warn", `${d.otherPatcherName || "Another patch job"} is active. It is separate from the Settings plugin and may reboot this server. Enabling another schedule can duplicate updates.`) : null,
        d?.rebootRequired ? banner("warn", "A package has requested a reboot. The Settings plugin does not reboot automatically for routine package updates.") : null,
        d?.running ? banner("info", `Operation running: ${d.running.action}. Open Logs to review its output.`) : null,
        d?.history?.some(r => r.status === "interrupted") ? banner("bad", "A previous operation was interrupted. Inspect its log and package state before retrying.") : null,
    ];
}
function packageSummary(detail = false) {
    const p = state.packages;
    const summary = state.packagesBusy ? "Checking installed and cached package data…"
        : state.packagesError ? `Unable to check: ${state.packagesError}`
        : !p ? "Package update status has not been checked."
        : p.upgraded || p.new ? `${p.upgraded} package update${p.upgraded === 1 ? "" : "s"} ready; ${p.new} new dependenc${p.new === 1 ? "y" : "ies"}.`
        : p.held ? "No package upgrades are currently installable." : "No package upgrades are currently due.";
    return panel("Available package updates", h("p", {}, summary),
        p && p.held ? banner("warn", `${p.held} package${p.held === 1 ? "" : "s"} not upgraded; these may be held back or phased. Review the full APT preview.`) : null,
        p && !p.complete ? banner("warn", "The package list may be incomplete. Use the full preview log before upgrading.") : null,
        p?.checkedAt ? h("p", { class: "sub" }, `Checked ${new Date(p.checkedAt).toLocaleString()}.`) : null,
        h("p", { class: "help" }, "Based on a read-only APT simulation and the currently cached package indexes. Refresh package lists to check newer repository metadata."),
        detail && p?.packages?.length ? h("table", { class: "grid" },
            h("thead", {}, h("tr", {}, h("th", {}, "Package"), h("th", {}, "Installed"), h("th", {}, "Candidate"), h("th", {}, "Action"))),
            h("tbody", {}, p.packages.slice(0, 500).map(pkg => h("tr", {},
                h("td", { class: "mono" }, pkg.name), h("td", {}, pkg.installed || "—"),
                h("td", {}, pkg.candidate), h("td", {}, pkg.action))))) : null,
         detail && p?.packages?.length > 500 ? h("p", { class: "help" }, "Showing the first 500 packages; use the full APT preview for the remainder.") : null,
         button(state.packagesBusy ? "Checking…" : "Check cached package list", checkPackages,
             { kind: "primary", disabled: state.packagesBusy || !!state.data?.running || state.data?.version !== VERSION }));
}
function releaseSummary() {
    const r = state.releaseAvailable;
    const text = state.releaseBusy ? "Checking the official release source…"
        : state.releaseError ? `Release check failed: ${state.releaseError}`
        : !r ? "Release availability has not been checked."
        : r.state === "available" ? `Release ${r.version}${r.codename ? ` (${r.codename})` : ""} is available. ${r.message}`
        : r.message;
    return panel("Distribution release", h("p", {}, text),
        state.releaseChecked ? h("p", { class: "sub" }, `Checked ${new Date(state.releaseChecked).toLocaleString()}.`) : null,
        h("p", { class: "help" }, "Release availability is not an upgrade preflight. Ubuntu reports the next release offered by its current policy. Debian reports the official stable version for guidance only."),
        button(state.releaseBusy ? "Checking…" : "Check release availability", checkRelease,
             { kind: "primary", disabled: state.releaseBusy || !!state.data?.running || state.data?.version !== VERSION }));
}
function extractPanel(d) {
    const disabled = state.extractBusy || state.extractDownloading || state.busy || d.version !== VERSION;
    return panel("System build extract",
        h("p", {}, "Create one archive with the system summary and detailed configuration. It saves a copy in ~/system-extracts/ on the server and automatically starts a browser download."),
        h("p", { class: "help" }, "Includes installed packages, resources, filesystems, network settings, services, timers and a folder listing. Use Saved extracts to download earlier archives."),
        state.extractError ? banner("bad", state.extractError) : null,
        state.extractResult ? h("p", { class: "sub mono" }, state.extractResult.path,
            ` · ${formatBytes(state.extractResult.size)}`) : null,
        h("div", { class: "row" },
            button(state.extractDownloading ? "Preparing download…" : state.extractBusy ? "Generating…" : "Generate and download system extract",
                generateExtract, { kind: "primary", disabled }),
            button("Saved extracts", showSavedExtracts, { kind: "primary", disabled }),
            state.extractResult && !state.extractBusy && !state.extractDownloading
                ? state.extractResult.url
                    ? h("a", { class: "btn primary", href: state.extractResult.url, download: state.extractResult.name }, "Download again")
                    : button("Download again", downloadExtract, { kind: "primary" }) : null));
}
function showSavedExtracts() {
    const content = h("div", {}, h("p", { role: "status" }, "Loading saved extracts…"));
    modal("Saved system extracts", content);
    SYS.listExtracts().then(async files => {
        if (!files.length) {
            content.replaceChildren(h("p", {}, "No saved extracts."));
            return;
        }
        const rows = await Promise.all(files.map(async file => h("tr", {},
            h("td", { class: "mono extract-filename" }, file.name),
            h("td", { class: "extract-size" }, formatBytes(file.size)),
            h("td", { class: "act" }, h("a", { class: "btn primary", href: await SYS.downloadUrl(file),
                download: file.name, "aria-label": `Download ${file.name}` }, "Download")))));
        content.replaceChildren(h("table", { class: "grid" },
            h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Archive"), h("th", { scope: "col" }, "Size"),
                h("th", { scope: "col", class: "extract-action" }, "Download"))),
            h("tbody", {}, rows)));
    }).catch(e => { content.textContent = e.message });
}

function updateScheduleSummary(d) {
    const time = value => value && value !== "n/a" ? value : "—";
    return panel("Update schedules",
        h("table", { class: "grid" },
            h("thead", {}, h("tr", {}, ["Schedule", "State", "Next run", "Last run", "Result", "Reboot policy"]
                .map(label => h("th", {}, label)))),
            h("tbody", {}, (d.updateSchedules || []).map(row => h("tr", {},
                h("td", {}, row.name), h("td", {}, row.state || "Unknown"), h("td", {}, time(row.next)),
                h("td", {}, time(row.last)), h("td", {}, time(row.result)), h("td", {}, row.reboot))))));
}
function overview(d) {
    return [title("Overview", "Patching and release upgrades for Debian and Ubuntu."), warnings(d),
        panel("System", h("p", {}, d.os.name, ` · ${d.os.host}`),
            h("p", {}, "Cron: ", badge(d.cron === "active" ? "Running" : "Not running", d.cron === "active" ? "ok" : "bad"),
                ` · starts at boot: ${d.cronEnabled === "enabled" ? "yes" : "no"}`),
            h("p", {}, "Settings plugin schedule: ", badge(d.schedule.enabled ? `Daily ${d.schedule.time}` : "Disabled", d.schedule.enabled ? "ok" : "")),
            h("p", { class: "help" }, "Routine updates use apt-get upgrade without package removals. Release upgrades are separate and are never scheduled.")),
        extractPanel(d), packageSummary(), releaseSummary()];
}
function updates(d) {
    const osSupported = ["debian", "ubuntu"].includes(d.os.id);
    const supported = osSupported && d.version === VERSION;
    return [title("Package Updates", "Refresh package lists and install available updates."), warnings(d),
        osSupported ? null : banner("bad", "Package operations are available only on Debian and Ubuntu."),
        panel("APT operations", h("div", { class: "row" },
            button("Refresh package lists", () => confirmStart("update"), { disabled: !supported || state.busy || state.packagesBusy || state.releaseBusy || !!d.running }),
            button("Preview available updates", () => action(() => SYS.start("preview"), "Update preview started; see Logs."), { disabled: !supported || state.busy || state.packagesBusy || state.releaseBusy || !!d.running }),
            button("Install available updates", () => confirmStart("upgrade"), { kind: "primary", disabled: !supported || state.busy || state.packagesBusy || state.releaseBusy || !!d.running })),
            h("p", { class: "help" }, "Refresh package lists before installing updates. Logs include command output and failures. Package upgrades may restart services; held-back packages can remain.")),
        packageSummary(true)];
}
function release(d) {
    const p = d.preflight;
    const ready = d.version === VERSION && d.os.id === "ubuntu" && p?.ready && p.fresh && p.os?.version === d.os.version && p.os?.host === d.os.host;
    return [title("Release Upgrade", "Check the next supported operating-system release before upgrading."), warnings(d),
        releaseSummary(),
        panel("Preflight",
            h("p", {}, "Checks package state, dpkg audit, held packages, root free space and the next release offered by Ubuntu. Preflight results expire after 30 minutes and are checked again before the upgrade."),
            d.os.id === "debian" ? banner("warn", "Debian release upgrades require the official interactive procedure and repository review. This version does not perform one-click Debian release upgrades.") : null,
            d.os.id !== "ubuntu" && d.os.id !== "debian" ? banner("bad", "This operating system is not supported for release upgrades.") : null,
            button("Run preflight", preflightStart, { disabled: d.version !== VERSION || !["debian", "ubuntu"].includes(d.os.id) || state.busy || state.packagesBusy || state.releaseBusy || !!d.running }),
            d.os.id === "ubuntu" && !d.releaseTool ? banner("warn", "The Ubuntu release upgrader is not installed. Install ubuntu-release-upgrader-core before running a release upgrade.") : null,
            p ? [
                h("p", {}, p.ready && p.fresh ? badge(`Ready for Ubuntu ${p.target}`, "ok") : badge(p.ready ? "Preflight expired" : "Preflight blocked", "bad")),
                (p.errors || []).map(x => h("p", { class: "err" }, x)),
                (p.warnings || []).map(x => h("p", { class: "help" }, x)),
            ] : h("p", { class: "help" }, "No preflight has been run."),
            h("p", {}, button("Start Ubuntu release upgrade", () => releaseStart(d), { kind: "danger solid", disabled: !ready || state.busy || state.packagesBusy || state.releaseBusy || !!d.running })),
            h("p", { class: "help" }, "Only the next release offered by the official tool is supported; reaching a later version may require multiple upgrades. Preflight does not verify backups, predict release-upgrade package removals, validate third-party repositories or guarantee upgrade success."))];
}
function schedulePage(d) {
    return [title("Automatic Updates", "Manage the Settings plugin schedule without changing other schedulers."), warnings(d),
        updateScheduleSummary(d),
        panel("Daily schedule", d.schedule.error ? banner("bad", d.schedule.error) : null,
            h("p", {}, d.schedule.enabled ? `Enabled daily at ${d.schedule.time} (server time).` : "Disabled."),
            h("div", { class: "row mt" },
                button(d.schedule.enabled ? "Change schedule" : "Enable schedule", scheduleEnable, { disabled: d.version !== VERSION || !["debian", "ubuntu"].includes(d.os.id) || state.busy || !!d.schedule.error }),
                d.schedule.enabled ? button("Disable schedule", scheduleDisable, { disabled: d.version !== VERSION || state.busy }) : null),
            h("p", { class: "help" }, "Uses its own /etc/cron.d/cockpit-settings entry. Shared cron and all other update timers are left unchanged. Routine scheduled updates do not intentionally reboot."))];
}
function logsPage(d) {
    return [title("Logs", "Review package and preflight output."), warnings(d),
        panel("Operation history", button("Clear logs", clearLogs, { disabled: d.version !== VERSION || !!d.running || state.busy }),
            h("p", { class: "help" }, "Clearing deletes this plugin's completed log files and history only. It is refused during a running operation. Logs are restricted to administrators and may contain repository URLs or other sensitive system details."),
            d.history.length ? h("table", { class: "grid" }, h("thead", {}, h("tr", {}, h("th", {}, "Started"), h("th", {}, "Action"), h("th", {}, "Result"), h("th", {}))),
                h("tbody", {}, d.history.map(r => h("tr", {},
                    h("td", {}, r.started ? new Date(r.started).toLocaleString() : r.id),
                    h("td", {}, r.action), h("td", {}, badge(r.status, r.status === "ok" ? "ok" : r.status === "failed" ? "bad" : "info"),
                        r.error ? h("div", { class: "sub" }, r.error) : null),
                    h("td", {}, r.status === "skipped" ? null : button("View", () => showLog(r))))))) : h("div", { class: "empty" }, "No operation logs yet."))];
}
async function loadWebRedirect(action = "status") {
    if (state.webRedirectBusy) {
        if (action !== "status") throw new Error("The redirect status is being refreshed. Try again.");
        return;
    }
    state.webRedirectBusy = true; render();
    try {
        state.webRedirect = await SYS.webRedirect(action);
        state.webRedirectError = "";
    } catch (e) {
        if (action !== "status") throw e;
        state.webRedirectError = e.message;
    } finally {
        state.webRedirectBusy = false; render();
    }
}

function confirmWebRedirect(action) {
    const enable = action === "enable";
    modal(enable ? "Enable standard web ports" : "Disable standard web ports",
        h("p", {}, enable
            ? "Route traffic addressed to this server on ports 80 and 443 to Cockpit. This applies to all local interfaces. Port 9090 will still work."
            : "Remove the redirect on ports 80 and 443. Reconnect using port 9090 if you are on a redirected connection."),
        enable ? "Enable redirect" : "Disable redirect", () => loadWebRedirect(action));
}

function webRedirectPanel(d) {
    const redirect = state.webRedirect;
    const error = state.webRedirectError || redirect?.error;
    const disabled = state.webRedirectBusy || state.busy || d.version !== VERSION;
    return panel("Cockpit web access",
        h("p", {}, "Use Cockpit without adding :9090 to the URL. Traffic on TCP 80 and 443 is redirected to Cockpit; Cockpit handles HTTP-to-HTTPS and keeps using its existing certificate."),
        h("p", {}, redirect ? (redirect.active ? "Redirect active." : redirect.enabled ? "Enabled at boot; redirect is not active." : "Redirect disabled.")
            : d.version === VERSION ? "Checking redirect status…" : "The matching Settings helper is required."),
        error ? banner("bad", error) : null,
        h("div", { class: "row" },
            redirect && !redirect.active && !error ? button(redirect.enabled ? "Restore redirect" : "Enable redirect",
                () => confirmWebRedirect("enable"), { kind: "primary", disabled }) : null,
            redirect?.configured ? button("Disable redirect", () => confirmWebRedirect("disable"), { disabled }) : null));
}

function settingsPage(d) {
    const cmp = state.github ? SYS.compareVersions(VERSION, state.github.tag) : null;
    const message = state.githubBusy ? "Checking GitHub…"
        : state.githubError ? `GitHub check failed: ${state.githubError}`
        : !state.github ? "GitHub has not been checked."
        : cmp === null ? `Latest release: ${state.github.tag}; versions could not be compared.`
        : cmp < 0 ? `Update available: ${state.github.tag}.`
        : cmp === 0 ? `Installed version matches GitHub release ${state.github.tag}.`
        : `Installed version is newer than GitHub release ${state.github.tag}.`;
    return [title("Settings", "Cockpit web access, version information and GitHub updates."), warnings(d), webRedirectPanel(d),
        panel("Settings web interface and helper",
            h("p", {}, `Interface version: ${VERSION_LABEL} · Helper version: ${d.version || "unknown"}`),
            h("p", {}, message),
            h("div", { class: "row" },
                button(state.githubBusy ? "Checking…" : "Check GitHub", checkGithub, { disabled: state.githubBusy || state.busy }),
                state.installType === "user" ? button("Update from GitHub", updateFromGithub, { kind: "primary",
                    disabled: cmp !== -1 || state.githubBusy || state.busy || !!d.running }) : null),
            state.installType === "manual" || state.installType === "unknown"
                ? h("p", { class: "help" }, "Update system-wide or custom installations using their original installation method. ",
                    h("a", { href: "https://github.com/rzv1dk/cockpit-settings/releases", target: "_blank", rel: "noopener noreferrer" }, "GitHub releases"))
                : null,
            h("p", { class: "help" }, "Only newer published releases from rzv1dk/cockpit-settings are offered. Updates verify SHA256SUMS over HTTPS, back up both components, and require confirmation. Checksums are not independent signatures."))];
}
/* ---------- Plugins: every Cockpit plugin from this collection in one place ---------- */
async function loadPlugins() {
    state.pluginsError = "";
    try { state.plugins = await SYS.plugins() }
    catch (e) { state.plugins = null; state.pluginsError = e.message }
    render();
}
/* The newest version of each plugin: its latest release, or its main branch when that is newer
   (a version not released yet). install-all.sh makes the same choice. */
async function checkPluginReleases() {
    if (state.pluginsBusy) return;
    state.pluginsBusy = true; render();
    const results = await Promise.all(SYS.PLUGINS.map(p => Promise.allSettled([SYS.githubLatest(p.repo), SYS.githubMain(p)])));
    state.pluginLatest = Object.fromEntries(SYS.PLUGINS.map((p, i) => {
        const [release, main] = results[i].map(r => r.status === "fulfilled" ? r.value.tag : null);
        if (!release && !main) return [p.id, { error: results[i][0].reason?.message || "GitHub could not be reached." }];
        const fromMain = main && (!release || SYS.compareVersions(main, release) > 0);
        return [p.id, { tag: fromMain ? main : release, source: fromMain ? "main" : "release", release, main }];
    }));
    state.pluginsChecked = true;
    state.pluginsBusy = false;
    render();
}

const REMOVE_NOTES = {
    "media-manager": "Its pages, helpers, background services and downloaded releases are deleted. Its settings, saved connections, queues and your media are kept, so installing it again picks up where you left off.",
    "storage-console": "Its pages are deleted (with its package, where it was installed with apt). Users, groups, shares, NFS exports and services are not changed.",
    "cloud-sync": "Its pages and their update backups are deleted. Its jobs, schedules, credentials and job runner are kept, so scheduled jobs keep running.",
    "tailscale": "Its pages are deleted. Tailscale itself keeps running, with its login and settings unchanged.",
    "settings": "Its pages, helper and daily update schedule are deleted, and this page closes. Its logs and settings are kept. To get it back, run the installer from the command line.",
};

/* Install, update or remove with install-all.sh, showing its output. only: one plugin, or all. */
function runInstallAll(only, label, remove = false) {
    const plugin = only && SYS.PLUGINS.find(p => p.installer === only);
    const verb = remove ? "Remove" : label === "Install" ? "Install" : "Update";
    modal(only ? `${verb} ${plugin.name}` : "Update all plugins", remove ? [
        h("p", {}, `Remove ${plugin.name} from Cockpit?`),
        h("p", {}, REMOVE_NOTES[only]),
    ] : [
        h("p", {}, only ? `Install the newest ${plugin.name} from GitHub?` : "Install or update every plugin from GitHub?"),
        h("p", {}, "Each plugin's latest release is used, or its main branch when that is newer. Release files are checked against their published checksums; a plugin built from the main branch has none. Settings, jobs, media and logs are kept, and Cockpit's own packages may be installed with apt."),
    ], label, async () => {
        const user = (await cockpit.user()).name;
        const doing = { Remove: "Removing", Install: "Installing", Update: "Updating" }[verb];
        state.installRun = { title: only ? `${doing} ${plugin.name}` : "Updating all plugins", output: "", running: true, ok: null };
        render();
        try {
            await SYS.installAll(user, only, chunk => {
                state.installRun.output += chunk;
                render();
                const log = document.getElementById?.("install-log");
                if (log) log.scrollTop = log.scrollHeight;
            }, remove);
            state.installRun.ok = true;
        } catch (e) {
            state.installRun.ok = false;
            if (e?.message && !state.installRun.output.includes(e.message)) state.installRun.output += `\n${e.message}\n`;
        } finally {
            state.installRun.running = false;
            await loadPlugins();
            state.pluginsChecked = false;
            void checkPluginReleases();
        }
    });
}

/* ---------- Every page in Cockpit's menu, and removing one ---------- */
async function loadCockpitPages() {
    if (state.admin !== true) return;
    state.cockpitPagesError = "";
    try {
        state.cockpitPages = await SYS.pages((await cockpit.user()).name);
    } catch (e) {
        state.cockpitPages = null;
        state.cockpitPagesError = e.message;
    }
    render();
}

const PAGE_SOURCES = {
    collection: () => "This collection",
    core: page => `Cockpit's core package ${page.owner}`,
    package: page => `Ubuntu package ${page.owner}`,
    account: () => "Your Cockpit folder",
    files: () => "Added by hand",
};

async function removeCockpitPage(page) {
    const label = page.labels.join(", ");
    if (page.kind === "collection") return runInstallAll(page.installer, "Remove", true);
    const user = (await cockpit.user()).name;
    let plan;
    try {
        plan = await SYS.removePage(user, page.name, true);
    } catch (e) {
        return toast(e.message, true);
    }
    const body = page.kind === "package" ? [
        h("p", {}, `Remove ${label} by removing the Ubuntu package ${page.owner} with apt? Its files are deleted.`),
        plan.packages.length > 1 ? h("p", {}, "apt will also remove these packages, which depend on it:") : null,
        plan.packages.length > 1 ? h("ul", {}, plan.packages.filter(name => name !== page.owner).map(name => h("li", {}, name))) : null,
        h("p", { class: "help" }, "Their settings files are kept, and you can install the package again with apt."),
    ] : [
        h("p", {}, `Remove ${label} from Cockpit?`),
        h("p", {}, `Its folder ${page.path} is deleted permanently. To keep it but hide it from Cockpit, use Disable instead.`),
    ];
    modal(`Remove ${label}`, body, "Remove", async () => {
        state.pageRemoving = page.name; render();
        try {
            await SYS.removePage(user, page.name, false);
            toast(`Removed ${label}. Reload Cockpit to update its menu.`);
        } finally {
            state.pageRemoving = "";
            await Promise.all([loadCockpitPages(), loadPlugins()]);
        }
    });
}

async function toggleCockpitPage(page) {
    const label = page.labels.join(", ");
    const enable = page.disabled;
    const go = async () => {
        state.pageRemoving = page.name; render();
        try {
            await SYS.setPageEnabled((await cockpit.user()).name, page.name, enable);
            toast(`${enable ? "Enabled" : "Disabled"} ${label}. Reload Cockpit to update its menu.`);
        } catch (e) {
            toast(e.message, true);
        } finally {
            state.pageRemoving = "";
            await loadCockpitPages();
        }
    };
    if (enable) return go();
    modal(`Disable ${label}`, [
        h("p", {}, `Hide ${label} from Cockpit for every account? Nothing is deleted, and Enable brings it back.`),
        page.kind === "collection" ? h("p", { class: "help" }, "Its background services, schedules and jobs keep running while the page is disabled.") : null,
    ], "Disable", go);
}

function cockpitPagesPanel() {
    const head = h("div", { class: "panel-title" }, "Cockpit pages", h("span", { class: "spacer" }),
        state.admin === true ? button("Refresh", loadCockpitPages, { disabled: !!state.pageRemoving }) : null);
    if (state.admin !== true)
        return h("div", { class: "panel" }, head, h("div", { class: "panel-body" },
            "Turn on administrative access in Cockpit's top bar to list and remove the pages in Cockpit's menu."));
    if (state.cockpitPagesError) return h("div", { class: "panel" }, head, h("div", { class: "panel-body" }, banner("bad", state.cockpitPagesError)));
    if (!state.cockpitPages) return h("div", { class: "panel" }, head, h("div", { class: "panel-body" }, "Loading…"));
    const busy = Boolean(state.pageRemoving || state.installRun?.running);
    return h("div", { class: "panel" }, head,
        h("table", { class: "grid" },
            h("thead", {}, h("tr", {}, h("th", {}, "Page"), h("th", {}, "Folder"), h("th", {}, "Comes from"), h("th", {}, ""))),
            h("tbody", {}, state.cockpitPages.map(page => h("tr", {},
                h("td", {}, h("div", { class: "name" }, page.labels.join(", ")),
                    page.disabled ? badge("Disabled", "warn") : null),
                h("td", {}, h("div", {}, page.name), h("div", { class: "sub" }, page.path)),
                h("td", {}, PAGE_SOURCES[page.kind](page)),
                h("td", { class: "act" }, h("div", { class: "row-actions" },
                    page.canDisable === false ? null
                        : button(state.pageRemoving === page.name ? "Working…" : page.disabled ? "Enable" : "Disable",
                            () => void toggleCockpitPage(page), { kind: page.disabled ? "primary" : "", disabled: busy }),
                    page.kind === "core"
                        ? h("div", { class: "core-page", title: `Removing it would mean removing ${page.owner}, which Cockpit needs to run.` },
                            badge("Built-in", "info"),
                            h("div", { class: "sub" }, "Can't be removed separately"))
                        : button("Remove", () => void removeCockpitPage(page), { kind: "danger", disabled: busy }))))))),
        h("div", { class: "panel-body" }, h("p", { class: "help" },
            "Disable hides a page from Cockpit for every account without deleting anything; Enable brings it back. Remove deletes it: pages from an Ubuntu package are removed with apt after showing what it will remove. Built-in pages can be disabled but not removed, and Overview and Settings always stay enabled.")));
}

function installRunPanel() {
    const run = state.installRun;
    if (!run) return null;
    const result = run.running ? badge("Running…") : run.ok ? badge("Finished: reload Cockpit to load the new versions", "ok")
        : badge("Finished with errors: see the output", "bad");
    return h("div", { class: "panel" },
        h("div", { class: "panel-title" }, run.title, h("span", { class: "spacer" }), result,
            run.running ? null : h("a", { href: "#/logs", title: "Every run is kept in Logs",
                onclick: e => { e.preventDefault(); state.installRun = null; cockpit.location.go(["logs"]) } }, "Logs"),
            run.running ? null : button("Close", () => { state.installRun = null; render() })),
        h("pre", { class: "install-log", id: "install-log" }, run.output || "Starting…"));
}
function installMediaManager(version) {
    modal(`Update Media Manager to ${version}`, [
        h("p", {}, `Download Media Manager ${version} from GitHub and switch to it? The archive is checked against the release's SHA-256 checksum, which comes from the same repository and is not an independent signature.`),
        h("p", {}, "Previous releases are kept. Saved settings, credentials, queues and media are not changed. Reload Cockpit afterwards; background workers keep running the previous code until they restart."),
    ], "Install update", async () => {
        state.pluginInstalling = "disk-usage"; render();
        try {
            const result = await SYS.updateMediaManager(version);
            toast(`Installed Media Manager ${result.installed}. Reload Cockpit to load it.`);
        } finally {
            state.pluginInstalling = "";
            await loadPlugins();
        }
    });
}
/* Other GitHub plugins: repositories the viewer chooses to watch. Saved in this browser
   under the same key as the Media Manager Plugins page, so both show the same list. */
const OTHER_REPOS_KEY = "cockpit-plugins.github-repositories";
const validRepo = value => /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(value) && ![".", ".."].includes(value.split("/")[1]);
function otherRepos() {
    if (state.otherRepos === null) {
        try {
            const saved = JSON.parse(localStorage.getItem(OTHER_REPOS_KEY) || "[]");
            state.otherRepos = Array.isArray(saved) ? saved.filter(v => typeof v === "string" && validRepo(v)) : [];
        } catch { state.otherRepos = [] }
    }
    return state.otherRepos;
}
function saveOtherRepos(list) {
    state.otherRepos = list;
    try { localStorage.setItem(OTHER_REPOS_KEY, JSON.stringify(list)) }
    catch { state.otherStatus = "This browser could not save the list; it is kept until the page is closed." }
    render();
}
function addOtherRepo() {
    const hint = "Enter a URL like https://github.com/owner/repository.";
    try {
        let url;
        try { url = new URL(state.otherDraft.trim()) } catch { throw new Error(hint) }
        const repo = url.pathname.replace(/^\/|\/$/g, "").replace(/\/releases$/i, "").replace(/\.git$/i, "");
        if (url.origin !== "https://github.com" || url.username || url.password || !validRepo(repo))
            throw new Error(hint);
        const known = [...SYS.PLUGINS.map(p => p.repo), ...otherRepos()].map(r => r.toLowerCase());
        if (known.includes(repo.toLowerCase())) throw new Error("That repository is already listed.");
        state.otherDraft = "";
        state.otherStatus = `Added ${repo}.`;
        saveOtherRepos([...otherRepos(), repo]);
    } catch (e) {
        state.otherStatus = e.message;
        render();
    }
}
async function checkOtherRepo(repo) {
    state.otherLatest[repo] = { busy: true }; render();
    try { state.otherLatest[repo] = { tag: (await SYS.githubLatest(repo)).tag } }
    catch (e) { state.otherLatest[repo] = { error: e.message } }
    render();
}
function otherPluginsPanel() {
    const repos = otherRepos();
    const input = h("input", { type: "text", value: state.otherDraft, placeholder: "https://github.com/owner/repository",
        "aria-label": "GitHub repository URL", oninput: e => { state.otherDraft = e.target.value },
        onkeydown: e => { if (e.key === "Enter") { e.preventDefault(); addOtherRepo() } } });
    return h("div", { class: "panel" },
        h("div", { class: "panel-title" }, "Other GitHub plugins"),
        h("div", { class: "panel-body" },
            h("div", { class: "row" }, input, button("Add repository", addOtherRepo)),
            h("p", { class: "help" }, "Saved in this browser. Check a repository's latest stable release here, and follow its Releases page for installation instructions. Nothing is installed from these repositories."),
            state.otherStatus ? h("p", { class: "help" }, state.otherStatus) : null),
        repos.length ? h("table", { class: "grid" },
            h("thead", {}, h("tr", {}, h("th", {}, "Repository"), h("th", {}, "Latest release"), h("th", {}, ""))),
            h("tbody", {}, repos.map(repo => {
                const latest = state.otherLatest[repo];
                return h("tr", {},
                    h("td", {}, h("a", { href: `https://github.com/${repo}/releases`, target: "_blank", rel: "noopener noreferrer" }, repo)),
                    h("td", {}, !latest ? h("span", { class: "sub" }, "Not checked") : latest.busy ? "Checking…"
                        : latest.error ? h("span", { class: "sub" }, `Check failed: ${latest.error}`) : latest.tag),
                    h("td", { class: "act" }, h("div", { class: "row tight" },
                        button("Check release", () => checkOtherRepo(repo), { disabled: !!latest?.busy }),
                        button("Remove", () => { state.otherStatus = `Removed ${repo}.`; saveOtherRepos(repos.filter(r => r !== repo)) }, { kind: "danger" }))));
            }))) : null);
}

function pluginsPage() {
    const list = state.plugins?.plugins || [];
    const jump = path => e => { e.preventDefault(); cockpit.jump(path) };
    const canInstall = state.plugins?.installAll;
    const busy = Boolean(state.installRun?.running || state.pluginInstalling);
    const row = p => {
        const latest = state.pluginLatest[p.id];
        const cmp = p.version && latest?.tag ? SYS.compareVersions(p.version.replace(/-local$/, ""), latest.tag) : null;
        const where = latest?.source === "main" ? " (main branch)" : "";
        const latestText = !state.pluginsChecked ? h("span", { class: "sub" }, "Not checked")
            : latest?.error ? h("span", { class: "sub" }, `Check failed: ${latest.error}`)
            : !latest ? h("span", { class: "sub" }, "Not checked")
            : !p.installed ? h("span", {}, `${latest.tag}${where}`)
            : cmp === null ? h("span", {}, `${latest.tag}${where}`)
            : cmp < 0 ? badge(`Update available: ${latest.tag}${where}`, "warn")
            : cmp === 0 ? badge(`Up to date (${latest.tag})`, "ok") : h("span", {}, `${latest.tag} (installed is newer)`);
        const detail = state.pluginsChecked && latest && !latest.error
            ? h("div", { class: "sub" }, `Release ${latest.release || "none"} · main branch ${latest.main || "unknown"}`) : null;
        let action = null;
        if (canInstall) {
            const controls = [];
            if (!p.installed || cmp === -1)
                controls.push(button(p.installed ? "Update" : "Install", () => runInstallAll(p.installer, p.installed ? "Update" : "Install"),
                    { kind: "primary", disabled: state.admin !== true || busy }));
            if (p.installed)
                controls.push(button("Remove", () => runInstallAll(p.installer, "Remove", true),
                    { kind: "danger", disabled: state.admin !== true || busy }));
            action = h("div", { class: "row-actions" }, ...controls);
        } else if (!p.installed) action = h("a", { href: `https://github.com/${p.repo}/releases`, target: "_blank", rel: "noopener noreferrer" }, "Get it on GitHub");
        else if (p.id === "disk-usage" && cmp === -1 && latest?.source === "release" && state.plugins.mediaUpdater)
            action = button(state.pluginInstalling === p.id ? "Installing…" : "Install update", () => installMediaManager(latest.tag.slice(1)),
                { kind: "primary", disabled: state.admin !== true || !!state.pluginInstalling });
        else if (p.id === "cockpit-settings")
            action = h("a", { href: "#/settings", onclick: e => { e.preventDefault(); cockpit.location.go(["settings"]) } },
                cmp === -1 ? "Update in Settings" : "Settings");
        else action = h("a", { href: p.open, onclick: jump(p.open) }, cmp === -1 ? `Update in ${p.name}` : `Open ${p.name}`);
        return h("tr", {},
            h("td", {}, h("div", { class: "name" }, p.name),
                h("div", { class: "sub" }, h("a", { href: `https://github.com/${p.repo}`, target: "_blank", rel: "noopener noreferrer" }, p.repo))),
            h("td", {}, p.installed ? badge(p.version || "Version unknown", p.version ? "" : "warn") : h("span", { class: "sub" }, "Not installed")),
            h("td", {}, latestText, detail),
            h("td", { class: "act" }, action));
    };
    // Installed plugins with a newer version on GitHub (missing ones have their own Install).
    const outdated = list.filter(p => {
        const latest = state.pluginLatest[p.id];
        return p.installed && p.version && latest?.tag && SYS.compareVersions(p.version.replace(/-local$/, ""), latest.tag) < 0;
    }).length;
    return [title("Plugins", "Cockpit plugins from this collection: installed versions, and the newest version on GitHub."),
        state.pluginsError ? banner("bad", `Could not list installed plugins: ${state.pluginsError}`) : null,
        installRunPanel(),
        h("div", { class: "panel" },
            h("div", { class: "panel-title" }, "Installed plugins", h("span", { class: "spacer" }),
                button(state.pluginsBusy ? "Checking…" : "Check for updates", checkPluginReleases, { disabled: state.pluginsBusy || busy }),
                canInstall && outdated > 0 ? button(`Update all (${outdated})`, () => runInstallAll(null, "Update all"),
                    { kind: "primary", disabled: state.admin !== true || busy }) : null),
            !state.plugins && !state.pluginsError ? h("div", { class: "panel-body" }, "Loading…")
                : h("table", { class: "grid" },
                    h("thead", {}, h("tr", {}, h("th", {}, "Plugin"), h("th", {}, "Installed"), h("th", {}, "Latest"), h("th", {}, ""))),
                    h("tbody", {}, list.map(row)))),
        cockpitPagesPanel(),
        otherPluginsPanel(),
        state.plugins && !canInstall
            ? banner("info", "To update plugins from this page, run the installer once on the server: curl -fsSL https://raw.githubusercontent.com/rzv1dk/cockpit-settings/main/install-all.sh | sudo sh -s -- --user YOUR-NAME. It installs the Update all helper at ", SYS.INSTALL_ALL, ".") : null,
        state.admin !== true && canInstall ? banner("warn", "Turn on administrative access in Cockpit's top bar to install updates.") : null,
        h("p", { class: "help" }, "Install, Update, Update all and Remove run the installer as an administrator, and every run's output is kept in Logs: it installs each plugin's latest release, or its main branch when that is newer, keeps settings and data, and moves aside older per-account copies that would hide a system-wide install. Remove keeps settings and data too. Release checksums come from the same repository as the release, so they are not independent signatures: only update from repositories you trust.")];
}

const pages = { overview, updates, release, schedule: schedulePage, logs: logsPage, plugins: pluginsPage, settings: settingsPage };
/* Overview stands alone at the top, as in Storage Console and Cloud Sync. */
const NAV = [[null, ["overview"]], ["Updates", ["updates", "release", "schedule", "logs"]], ["System", ["plugins", "settings"]]];
const labels = { overview: "Overview", updates: "Package Updates", release: "Release Upgrade", schedule: "Automatic Updates", logs: "Logs", plugins: "Plugins", settings: "Settings" };
function render() {
    const root = document.getElementById("app");
    if (!root) return;
    let body;
    if (state.page === "plugins") body = pluginsPage();
    else if (state.admin !== true) body = [title("Settings", "Administrative access is required."), banner("warn", "Turn on administrative access in Cockpit's top bar to manage updates.")];
    else if (!state.data) body = [title("Settings", "Loading system information."), state.error ? banner("bad", state.error) : h("p", {}, "Loading…")];
    else body = [state.error ? banner("bad", state.error) : null, (pages[state.page] || overview)(state.data)];
    root.replaceChildren(
        h("header", { class: "topbar" }, h("div", { class: "brand", title: `Settings ${VERSION_LABEL}` },
            h("span", { class: "logo" }, icon("logo")), "Settings", h("span", { class: "sub" }, `v${VERSION_LABEL}`)),
            h("span", { class: "spacer" }),
            state.admin === false
                ? h("span", { class: "chip warn", title: "Turn on administrative access in Cockpit's top bar" }, icon("lock"), "Limited access")
                : state.admin ? h("span", { class: "chip" }, icon("shield"), "Administrator") : null,
            iconBtn("refresh", "Reload", refresh)),
        h("div", { class: "main" },
            h("nav", { class: "sidebar" }, NAV.map(([section, ids]) => [
                section ? h("div", { class: "sec" }, section) : null,
                ids.map(id => h("a", { class: state.page === id ? "active" : "", href: `#/${id}`,
                    onclick: e => { e.preventDefault(); cockpit.location.go([id]) } }, icon(id), h("span", {}, labels[id])))])),
            h("main", { class: "content" }, body)));
}
function route() {
    const p = cockpit.location.path[0];
    state.page = pages[p] ? p : "overview";
    render();
    if (state.page === "settings" && state.admin === true && state.data?.version === VERSION) loadWebRedirect();
    if (state.page === "settings") SYS.installation().then(type => { state.installType = type; render(); });
    if (state.page === "plugins" && !state.plugins) void loadPlugins();
    // Check GitHub for newer versions whenever the Plugins page is opened.
    if (state.page === "plugins" && !state.pluginsBusy) void checkPluginReleases();
    if (state.page === "plugins" && state.admin === true) void loadCockpitPages();
}
function watchSuperuser() {
    try {
        const proxy = cockpit.dbus(null, { bus: "internal" }).proxy("cockpit.Superuser", "/superuser");
        const update = () => {
            const before = state.admin;
            state.admin = proxy.Current === "init" ? null : proxy.Current !== "none";
            if (before !== state.admin) {
                refresh();
                if (state.page === "plugins") state.admin === true ? void loadCockpitPages() : (state.cockpitPages = null);
            }
        };
        proxy.wait(update); proxy.addEventListener("changed", update);
    } catch (_) { state.admin = false; render() }
}
document.addEventListener("DOMContentLoaded", () => {
    let style = "auto";
    try { style = localStorage.getItem("shell:style") || "auto" } catch (_) {}
    document.documentElement.classList.toggle("dark", style === "dark" || (style === "auto" && matchMedia("(prefers-color-scheme: dark)").matches));
    cockpit.addEventListener("locationchanged", route);
    route(); watchSuperuser();
});
