// Simulated UI and Cockpit calls; never invokes the real runner.
const fs=require("fs"),vm=require("vm"),assert=require("assert"),path=require("path");
class N{constructor(tag){this.tag=tag;this.children=[];this.events={};this.classList={toggle(){}}}append(...x){this.children.push(...x)}setAttribute(k,v){this[k]=v}addEventListener(k,v){this.events[k]=v}}
const doc={createElement:t=>new N(t),createTextNode:t=>String(t),addEventListener(){},querySelector(){return null}};
const calls=[];
let failApply=false;
const cockpit={spawn:(args,opts)=>{
    args=Array.from(args);calls.push({args,opts});
    if(args.includes("prepare"))return Promise.resolve('{"stage":"stage_unsafe"}');
    if(args.includes("self-update"))return Promise.resolve('{"version":"0.1.2","backup":"/var/lib/cockpit-system/backups/test","already":false}');
    if(args.includes("apply"))return failApply?Promise.reject(new Error("simulated failure")):Promise.resolve('{"version":"0.1.2","backup":"/home/test/backups/test"}');
    return Promise.resolve("{}");
}};
const ctx=vm.createContext({cockpit,document:doc,Node:N,console,setTimeout:()=>0,clearTimeout(){}});
vm.runInContext(fs.readFileSync(path.join(__dirname,"system.js"),"utf8")+"\n"+fs.readFileSync(path.join(__dirname,"app.js"),"utf8"),ctx);
const nodes=n=>Array.isArray(n)?n.flatMap(nodes):n instanceof N?[n,...n.children.flatMap(nodes)]:[];
const words=n=>Array.isArray(n)?n.flatMap(words):n instanceof N?n.children.flatMap(words):[String(n)];
(async()=>{
    const SYS=vm.runInContext("SYS",ctx);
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
        if(args.includes("self-update"))return Promise.resolve('{"version":"0.1.2","backup":"/var/lib/cockpit-system/backups/test","already":false}');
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
    ctx.d={version:"0.1.1",os:{id:"ubuntu",version:"26.04",host:"test"},preflight:{ready:true,fresh:true,target:"26.10",os:{version:"26.04",host:"test"},errors:[],warnings:[]},running:null,releaseTool:true};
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
    vm.runInContext('state.github={tag:"v0.1.2"};d.running=null',ctx);
    page=vm.runInContext("settingsPage(d)",ctx);
    button=nodes(page).find(n=>n.tag==="button"&&words(n).includes("Update from GitHub"));
    assert(button&&!button.disabled);
    button.events.click();
    assert(captured[0]==="Update System from GitHub"&&started.length===1);
    console.log("UI package/release display, update confirmation, release gates and safe Cockpit command tests passed.");
})().catch(e=>{console.error(e);process.exitCode=1});
