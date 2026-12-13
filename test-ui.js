// Simulated UI and Cockpit calls; never invokes the real runner.
const fs=require("fs"),vm=require("vm"),assert=require("assert"),path=require("path");
const downloads=[];
class N{constructor(tag){this.tag=tag;this.children=[];this.events={};this.classList={toggle(){}}}append(...x){this.children.push(...x)}setAttribute(k,v){this[k]=v}addEventListener(k,v){this.events[k]=v}click(){downloads.push(this.download)}remove(){}}
const doc={body:new N("body"),createElement:t=>new N(t),createTextNode:t=>String(t),addEventListener(){},querySelector(){return null}};
const calls=[];
let failApply=false;
const cockpit={spawn:(args,opts)=>{
    args=Array.from(args);calls.push({args,opts});
    if(args.includes("prepare"))return Promise.resolve('{"stage":"stage_unsafe"}');
    if(args.includes("self-update"))return Promise.resolve('{"version":"0.1.2","backup":"/var/lib/cockpit-settings/backups/test","already":false}');
    if(args.includes("apply"))return failApply?Promise.reject(new Error("simulated failure")):Promise.resolve('{"version":"0.1.2","backup":"/home/test/backups/test"}');
    if(["extract","configuration"].includes(args.at(-1)))return Promise.resolve('{"name":"system-extract-test.tar.gz","path":"/home/tester/system-extracts/system-extract-test.tar.gz","size":2048}');
    return Promise.resolve("{}");
},user:()=>Promise.resolve({name:"tester"}),file:()=>({read:()=>Promise.resolve(new Uint8Array([1,2,3])),close(){}})};
cockpit.transport={wait:fn=>fn(),host:"localhost",csrf_token:"test",uri:path=>`https://nas/cockpit/${path}`};
const ctx=vm.createContext({cockpit,document:doc,Node:N,console,URL,TextEncoder,btoa,setTimeout:()=>0,clearTimeout(){}});
vm.runInContext(fs.readFileSync(path.join(__dirname,"system.js"),"utf8")+"\n"+fs.readFileSync(path.join(__dirname,"app.js"),"utf8"),ctx);
const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n instanceof N?[n,...n.children.flatMap(nodes)]:[];
const words=n=>Array.isArray(n)?n.flatMap(words):n instanceof N?n.children.flatMap(words):[String(n)];
(async()=>{
    const SYS=vm.runInContext("SYS",ctx);
    await SYS.extract();
    assert.deepStrictEqual(calls.at(-1).args,["/usr/local/sbin/cockpit-settings-runner","extract"]);
    await SYS.extract(true);
    assert.deepStrictEqual(calls.at(-1).args,["/usr/local/sbin/cockpit-settings-runner","configuration"]);
    assert.strictEqual(calls.at(-1).opts.superuser,undefined);
    assert.throws(()=>SYS.start("release","unsafe"),/Invalid target/);
    assert.throws(()=>SYS.schedule("enable","25:70"),/valid/);
    await SYS.start("update");
    assert.strictEqual(calls.at(-1).args[0],"systemd-run");
    assert.strictEqual(calls.at(-1).args.at(-1),"update");
    assert.strictEqual(calls.at(-1).opts.superuser,"require");
    await assert.rejects(SYS.updateFromGithub("bad-tag"),/Invalid/);
    await assert.rejects(SYS.updateFromGithub("v0.1.2"),/Invalid staged update/);
    // Python's tempfile stage names use a hyphen followed by random letters.
    cockpit.spawn=(args,opts)=>{
        args=Array.from(args);calls.push({args,opts});
        if(args.includes("prepare"))return Promise.resolve('{"stage":"stage-abcd","version":"0.1.2"}');
        if(args.includes("self-update"))return Promise.resolve('{"version":"0.1.2","backup":"/var/lib/cockpit-settings/backups/test","already":false}');
        if(args.includes("apply"))return failApply?Promise.reject(new Error("simulated failure")):Promise.resolve('{"version":"0.1.2","backup":"/home/test/backups/test"}');
        return Promise.resolve("{}");
    };
    calls.length=0;
    await SYS.updateFromGithub("v0.1.2");
    assert.strictEqual(calls.length,3);
    assert.strictEqual(calls[0].opts.superuser,undefined);
    assert.strictEqual(calls[1].opts.superuser,"require");
    assert.strictEqual(calls[2].opts.superuser,undefined);
    failApply=true;
    await assert.rejects(SYS.updateFromGithub("v0.1.2"),/helper may have been updated/);
    failApply=false;
    let captured,started=[];
    ctx.capture=(...a)=>{captured=a};ctx.start=(...a)=>{started.push(a);return Promise.resolve()};
    vm.runInContext('modal=(...a)=>capture(...a); SYS.start=(...a)=>start(...a); refresh=async()=>{}; toast=()=>{}; render=()=>{};',ctx);
    ctx.d={version:"0.2.7",os:{id:"ubuntu",version:"26.04",name:"Ubuntu",host:"test"},cron:"active",cronEnabled:"enabled",schedule:{enabled:false,time:"02:30"},preflight:{ready:true,fresh:true,target:"26.10",os:{version:"26.04",host:"test"},errors:[],warnings:[]},running:null,releaseTool:true};
    let page=vm.runInContext("release(d)",ctx);
    let button=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Start Ubuntu release upgrade"));
    assert(button&&!button.disabled);
    button.events.click();
    assert(captured&&captured[0]==="Confirm Ubuntu release upgrade");
    await assert.rejects(captured[3](),/Confirm both/);
    const inputs=nodes(captured[1]).filter(n=>n.tag==="input");
    const checks=inputs.filter(n=>n.type==="checkbox");
    checks.forEach(n=>n.events.change({target:{checked:true}}));
    await assert.rejects(captured[3](),/target release/);
    inputs.find(n=>n.type==="text").events.input({target:{value:"26.10"}});
    await captured[3](); assert.deepStrictEqual(started[0],["release","26.10"]);
    vm.runInContext('d.preflight.fresh=false',ctx);
    page=vm.runInContext("release(d)",ctx);
    button=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Start Ubuntu release upgrade"));
    assert(button.disabled);
    vm.runInContext('d.os.id="debian";d.preflight.fresh=true',ctx);
    page=vm.runInContext("release(d)",ctx);
    button=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Start Ubuntu release upgrade"));
    assert(button.disabled&&words(page).some(x=>x.includes("does not perform one-click Debian")));
    ctx.sampleUpdates={upgraded:1,new:1,held:2,complete:true,packages:[
        {name:"example",installed:"1",candidate:"2",action:"upgrade"},
        {name:"dependency",installed:"",candidate:"3",action:"new dependency"}]};
    vm.runInContext('state.data=d;state.packages=sampleUpdates;state.releaseAvailable={state:"available",version:"13",message:"informational"}',ctx);
    page=vm.runInContext("updates(d)",ctx);
    assert(words(page).some(x=>x.includes("1 package update"))&&words(page).includes("example")&&words(page).some(x=>x.includes("not upgraded")));
    page=vm.runInContext("releaseSummary()",ctx);
    assert(words(page).some(x=>x.includes("Release 13")));
    vm.runInContext('state.github={tag:"v0.2.8"};state.installType="manual";d.running=null',ctx);
    assert(!nodes(vm.runInContext("settingsPage(d)",ctx)).some(n=>n.tag==="button"&&words(n).includes("Update from GitHub")));
    vm.runInContext('state.installType="user"',ctx);
    page=vm.runInContext("settingsPage(d)",ctx);
    button=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Update from GitHub"));
    assert(button&&!button.disabled);
    button.events.click();
    assert(captured[0]==="Update Settings from GitHub"&&started.length===1);
    vm.runInContext('state.data=d;state.extractResult={path:"/tmp/system-extract-test.tar.gz",name:"system-extract-test.tar.gz",size:2048};state.extractBusy=false;state.extractDownloading=false;',ctx);
    page=vm.runInContext("overview(d)",ctx);
    assert(words(page).includes("Generate and download system extract"));
    assert(words(page).includes("Download again"));
    const legacyName = "system-configuration-20261130-143629-767586e2.tar.gz";
    assert.match(await SYS.downloadUrl({path:`/home/tester/system-extracts/${legacyName}`,name:legacyName}), /^\/cockpit\/channel\//);
    const archiveName = "system-configuration-test_0123456789abcdef0123456789abcdef_20261130-143629-767586e2.tar.gz";
    ctx.generate = detailed => {
        assert.strictEqual(detailed, true);
        return Promise.resolve({path:`/home/tester/system-extracts/${archiveName}`,name:archiveName,size:2048});
    };
    vm.runInContext("SYS.extract = generate", ctx);
    await nodes(page).find(n=>n.tag==="button"&&words(n).includes("Generate and download system extract")).events.click();
    assert.deepStrictEqual(downloads, [archiveName]);
    const endpoint = vm.runInContext("state.extractResult.url",ctx);
    assert(endpoint.startsWith("/cockpit/channel/test?"));
    const channel = JSON.parse(atob(endpoint.split("?")[1]));
    assert.strictEqual(channel.payload, "fsread1");
    assert.strictEqual(channel.external["content-disposition"], `attachment; filename="${archiveName}"`);
    vm.runInContext('SYS.downloadUrl = async () => { throw new Error("simulated error") }',ctx);
    await vm.runInContext("generateExtract()",ctx);
    assert.match(vm.runInContext("state.extractError",ctx), /Archive saved on the server/);
    assert(words(page).some(x=>x.includes("2.0 KiB")));
    // Plugins page: versions, release comparison and the Media Manager update path.
    vm.runInContext(`state.admin=true; state.plugins={mediaUpdater:true,plugins:SYS.PLUGINS.map(p=>({...p,installed:p.id!=="cloud-sync",
        version:{"storage-console":"0.2.22","cockpit-settings":"0.1.10","disk-usage":"1.1.0"}[p.id]||null,path:"/x"}))};
        state.pluginsChecked=true; state.pluginLatest={"storage-console":{tag:"v0.2.22",source:"release"},"cloud-sync":{tag:"v1.2.0",source:"release"},
        "cockpit-settings":{tag:"v0.1.11",source:"release"},"disk-usage":{tag:"v1.2.0",source:"release"}};`,ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    const text=words(page).join(" ");
    for (const expected of ["Up to date (v0.2.22)","Not installed","Update in Settings","Update available: v1.2.0","Get it on GitHub"])
        assert(text.includes(expected), expected);
    const install=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Install update"));
    assert(install&&!install.disabled);
    let mediaCalls=[];
    vm.runInContext('SYS.updateMediaManager=async v=>{mediaUpdate(v);return {installed:v}}; loadPlugins=async()=>{};',Object.assign(ctx,{mediaUpdate:v=>mediaCalls.push(v)}));
    install.events.click();
    assert.strictEqual(captured[0],"Update Media Manager to 1.2.0");
    await captured[3]();
    assert.deepStrictEqual(mediaCalls,["1.2.0"]);
    vm.runInContext('state.admin=false',ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    assert(nodes(page).find(n=>n.tag==="button"&&words(n).includes("Install update")).disabled, "install must need admin");
    vm.runInContext('state.plugins.mediaUpdater=false; state.admin=true',ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    assert(!nodes(page).some(n=>n.tag==="button"&&words(n).includes("Install update")), "no install without the helper");
    // With the installer helper: the newest of release and main branch, Update and Update all.
    vm.runInContext(`state.plugins.installAll=true; state.pluginLatest={"storage-console":{tag:"v0.2.23",source:"main",release:"v0.2.22",main:"v0.2.23"},
        "cloud-sync":{tag:"v1.2.0",source:"main",release:"v1.1.5",main:"v1.2.0"},"cockpit-settings":{tag:"v0.1.10",source:"release",release:"v0.1.10",main:"v0.1.10"},
        "disk-usage":{tag:"v2.3.0",source:"main",release:"v1.0.1",main:"v2.3.0"}};`,ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    const newest=words(page).join(" ");
    for (const expected of ["Update available: v2.3.0 (main branch)","Up to date (v0.1.10)","Release v1.0.1 · main branch v2.3.0","Update all"])
        assert(newest.includes(expected), expected);
    assert(nodes(page).some(n=>n.tag==="button"&&words(n).join(" ")==="Update all (2)"),"Update all counts the updates");
    vm.runInContext('state.pluginLatestSaved=state.pluginLatest; state.pluginLatest={}',ctx);
    assert(!nodes(vm.runInContext("pluginsPage()",ctx)).some(n=>n.tag==="button"&&words(n).some(w=>String(w).startsWith("Update all"))),
        "no Update all without updates");
    vm.runInContext('state.pluginLatest=state.pluginLatestSaved',ctx);
    const updateButtons=nodes(page).filter(n=>n.tag==="button"&&words(n).join(" ")==="Update");
    assert.strictEqual(updateButtons.length,2,"Update for Storage Console and Media Manager");
    assert(!nodes(page).some(n=>n.tag==="button"&&words(n).includes("Install update")),"the installer replaces the release-only path");
    const installs=[];
    vm.runInContext('SYS.installAll=async(user,only,out,remove)=>{installRecord(user,only,...(remove?["remove"]:[]));out("== media-manager\\n");out("Installed or updated: media-manager\\n")}; loadPlugins=async()=>{}; checkPluginReleases=async()=>{};',
        Object.assign(ctx,{installRecord:(...a)=>installs.push(a)}));
    updateButtons[1].events.click();
    assert.strictEqual(captured[0],"Update Media Manager");
    await captured[3]();
    assert.deepStrictEqual(installs,[["tester","media-manager"]]);
    page=vm.runInContext("pluginsPage()",ctx);
    assert(words(page).join(" ").includes("Installed or updated: media-manager"),"the installer output is shown: "+JSON.stringify(vm.runInContext("state.installRun",ctx))+words(page).slice(0,12).join("|"));
    assert(words(page).join(" ").includes("Finished: reload Cockpit"));
    nodes(page).find(n=>n.tag==="button"&&words(n).some(w=>String(w).startsWith("Update all"))).events.click();
    assert.strictEqual(captured[0],"Update all plugins");
    await captured[3]();
    assert.deepStrictEqual(installs[1],["tester",null]);
    // Install for a missing plugin, Remove for installed ones.
    vm.runInContext('state.installRun=null',ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    const removeButtons=nodes(page).filter(n=>n.tag==="button"&&words(n).join(" ")==="Remove");
    assert.strictEqual(removeButtons.length,4,"Remove for each installed plugin");
    assert(nodes(page).some(n=>n.tag==="button"&&words(n).join(" ")==="Install"),"Install for Cloud Sync, which is missing");
    removeButtons[2].events.click();
    assert.strictEqual(captured[0],"Remove Media Manager");
    assert(words(captured[1]).join(" ").includes("settings, saved connections, queues and your media are kept"));
    await captured[3]();
    assert.deepStrictEqual(installs.at(-1),["tester","media-manager","remove"]);
    assert.strictEqual(vm.runInContext("state.installRun.title",ctx),"Removing Media Manager");
    vm.runInContext('SYS.installAll=async(user,only,out)=>{out("Failed: cloud-sync\\n");throw new Error("exit 1")}',ctx);
    await captured[3]();
    assert(words(vm.runInContext("pluginsPage()",ctx)).join(" ").includes("Finished with errors"));
    vm.runInContext('state.installRun=null; state.admin=false',ctx);
    page=vm.runInContext("pluginsPage()",ctx);
    assert(nodes(page).find(n=>n.tag==="button"&&words(n).some(w=>String(w).startsWith("Update all"))).disabled,"updating needs administrative access");
    vm.runInContext('state.plugins.installAll=false; state.admin=true',ctx);
    assert(words(vm.runInContext("pluginsPage()",ctx)).join(" ").includes("run the installer once"),"how to get the helper");
    vm.runInContext('state.plugins.installAll=false',ctx);
    // Cockpit pages: Disable/Enable and Remove per page; built-in pages can be disabled but not removed.
    {
        vm.runInContext(`state.admin=true; state.installRun=null; state.pageRemoving=""; state.cockpitPages=[
            {name:"users",labels:["Accounts"],path:"/usr/share/cockpit/users",kind:"core",owner:"cockpit-system",disabled:false,canDisable:true},
            {name:"systemd",labels:["Overview"],path:"/usr/share/cockpit/systemd",kind:"core",owner:"cockpit-system",disabled:false,canDisable:false},
            {name:"my-tool",labels:["My Tool"],path:"/home/t/.local/share/cockpit/my-tool",kind:"account",disabled:true,canDisable:true}];`,ctx);
        const panel=vm.runInContext("cockpitPagesPanel()",ctx);
        const rowsOf=nodes(panel).filter(n=>n.tag==="tr").slice(1);
        const buttonsIn=row=>nodes(row).filter(n=>n.tag==="button").map(n=>words(n).join(" "));
        assert.deepStrictEqual(buttonsIn(rowsOf[0]),["Disable"],"built-in: disable only");
        assert.deepStrictEqual(buttonsIn(rowsOf[1]),[],"Overview stays enabled");
        assert.deepStrictEqual(buttonsIn(rowsOf[2]),["Enable","Remove"]);
        assert(words(rowsOf[2]).includes("Disabled"));
        const toggles=[];
        vm.runInContext('SYS.setPageEnabled=async(user,name,enabled)=>{toggleRecord(user,name,enabled);return {}}; loadCockpitPages=async()=>{};',
            Object.assign(ctx,{toggleRecord:(...a)=>toggles.push(a)}));
        nodes(rowsOf[0]).find(n=>n.tag==="button").events.click();
        assert.strictEqual(captured[0],"Disable Accounts");
        await captured[3]();
        nodes(rowsOf[2]).find(n=>n.tag==="button").events.click();  // Enable needs no confirmation
        await new Promise(r=>setImmediate(r));
        assert.deepStrictEqual(toggles,[["tester","users",false],["tester","my-tool",true]]);
    }
    // Other GitHub plugins: added from a URL, saved in browser storage, checked on request.
    const store={};
    ctx.localStorage={getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=String(v)}};
    store["cockpit-plugins.github-repositories"]=JSON.stringify(["owner/existing","bad repo"]);
    vm.runInContext('state.otherRepos=null; state.otherLatest={}; SYS.githubLatest=async r=>({tag:"v9.9.9"});',ctx);
    assert.deepStrictEqual(Array.from(vm.runInContext("otherRepos()",ctx)),["owner/existing"]);
    for (const [url, message] of [["http://github.com/a/b",/Enter a URL/],["https://example.com/a/b",/Enter a URL/],
                                   ["not a url",/Enter a URL/],["https://github.com/rzv1dk/cockpit-media-manager",/already listed/]]) {
        vm.runInContext(`state.otherDraft=${JSON.stringify(url)}; addOtherRepo()`,ctx);
        assert.match(vm.runInContext("state.otherStatus",ctx), message, url);
    }
    vm.runInContext('state.otherDraft="https://github.com/Someone/Tool/releases"; addOtherRepo()',ctx);
    assert.deepStrictEqual(JSON.parse(store["cockpit-plugins.github-repositories"]),["owner/existing","Someone/Tool"]);
    await vm.runInContext('checkOtherRepo("Someone/Tool")',ctx);
    assert(words(vm.runInContext("otherPluginsPanel()",ctx)).includes("v9.9.9"));
    {
        const pluginCalls=[];
        const sandbox=vm.createContext({cockpit:{spawn:(a,o)=>{pluginCalls.push([Array.from(a),o]);return Promise.resolve('{"installed":"1.2.0"}')}}});
        vm.runInContext(fs.readFileSync(path.join(__dirname,"system.js"),"utf8")+";this.SYS=SYS",sandbox);
        await assert.rejects(sandbox.SYS.updateMediaManager("main"),/Check for updates/);
        await sandbox.SYS.updateMediaManager("1.2.0");
        assert.deepStrictEqual(pluginCalls[0][0],["/usr/local/sbin/cockpit-media-manager-update","install","1.2.0"]);
        assert.strictEqual(pluginCalls[0][1].superuser,"require");
        await assert.rejects(sandbox.SYS.githubLatest("bad repo"),/Invalid repository/);
        // Main-branch versions, and the installer run with administrative access.
        const replies={"src/app.js":'"use strict";\nconst STORAGE_CONSOLE_VERSION = "0.2.23";\n',"VERSION":"1.2.0\n","payload/VERSION":"2.3.0\n"};
        const mainCalls=[];
        const main=vm.createContext({cockpit:{spawn:(a,o)=>{const argv=Array.from(a);mainCalls.push([argv,o]);
            if(argv[0]==="curl")return Promise.resolve(replies[argv.at(-1).split("/raw/main/")[1]]);
            const p=Promise.resolve("{}");p.stream=fn=>{fn("output");return p};return p}}});
        vm.runInContext(fs.readFileSync(path.join(__dirname,"system.js"),"utf8")+";this.SYS=SYS",main);
        const byId=Object.fromEntries(main.SYS.PLUGINS.map(p=>[p.id,p]));
        assert.strictEqual((await main.SYS.githubMain(byId["storage-console"])).tag,"v0.2.23");
        assert.strictEqual((await main.SYS.githubMain(byId["disk-usage"])).tag,"v2.3.0");
        assert.strictEqual(mainCalls.at(-1)[0].at(-1),"https://github.com/rzv1dk/cockpit-media-manager/raw/main/payload/VERSION");
        replies["VERSION"]="<html>not a version</html>";
        await assert.rejects(main.SYS.githubMain(byId["cloud-sync"]),/did not state a version/);
        let streamed="";
        await main.SYS.installAll("tester","media-manager",c=>{streamed+=c});
        assert.deepStrictEqual(mainCalls.at(-1)[0],["/usr/local/sbin/cockpit-plugins-update","--user","tester","--only","media-manager"]);
        assert.strictEqual(mainCalls.at(-1)[1].superuser,"require");
        assert.strictEqual(streamed,"output");
        assert.throws(()=>main.SYS.installAll("a;b",null,()=>{}),/Unknown Cockpit account/);
        assert.throws(()=>main.SYS.installAll("tester","everything",()=>{}),/Unknown plugin/);
        await main.SYS.installAll("tester","cloud-sync",()=>{},true);
        assert.deepStrictEqual(mainCalls.at(-1)[0],["/usr/local/sbin/cockpit-plugins-update","--user","tester","--remove","cloud-sync"]);
        assert.throws(()=>main.SYS.installAll("tester",null,()=>{},true),/Choose a plugin/);
        await main.SYS.setPageEnabled("tester","my-tool",false);
        assert.deepStrictEqual(mainCalls.at(-1)[0],["/usr/local/sbin/cockpit-settings-runner","disable-page","tester","my-tool"]);
        await main.SYS.setPageEnabled("tester","my-tool",true);
        assert.deepStrictEqual(mainCalls.at(-1)[0],["/usr/local/sbin/cockpit-settings-runner","enable-page","tester","my-tool"]);
        await assert.rejects(main.SYS.setPageEnabled("tester","../x",true),/Invalid page name/);
    }
    console.log("UI package/release display, update confirmation, release gates, system extract, plugin updates and safe Cockpit command tests passed.");
})().catch(e=>{console.error(e);process.exitCode=1});
