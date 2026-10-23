import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {DshRuntime} from './dsh-runtime.mjs';
import {assertRootRoute,preparePatch,providerCatalog,resolveWorkerRoutes,workerRouteTools} from './config.mjs';
import {applyNotification,settledOutcome} from './projection.mjs';
import {recommendRoute} from './model-router.mjs';
import {TaskRouting} from './task-routing.mjs';

const ACTIVE=new Set(['starting','running','cancelling']);
const VERSION='0.1.0';

function inspectFile(filename) {
  try {
    const info=fs.statSync(filename);
    return info.isFile()?{ok:true,detail:filename}:{ok:false,detail:`Not a file: ${filename}`};
  } catch(error) {
    return {ok:false,detail:error.code==='ENOENT'?`Missing: ${filename}`:`Cannot access ${filename}: ${error.message}`};
  }
}

// An official DSH desktop install may keep the SDK entrypoint inside app.asar.
// Such a member is not a real file to plain Node, so fs.statSync reports ENOENT
// even though the runtime loads it. Only the archive-aware Electron runtime can
// answer, and only when asked about that exact member.
const ARCHIVE_PATH=/\.asar(?:[\\/]|$)/i;
const PROBE_TIMEOUT_MS=10_000;

function probeResult(stdout) {
  const line=String(stdout??'').trim().split(/\r?\n/).filter(Boolean).pop();
  if(!line) return null;
  try {const value=JSON.parse(line);return value&&typeof value==='object'?value:null;} catch{return null;}
}

/**
 * Ask the configured Electron executable (in ELECTRON_RUN_AS_NODE mode) whether
 * the exact archive path is a file. No shell, no model request, bounded wait.
 * Throws when the probe cannot answer; callers must then report uncertainty.
 */
export function probeArchiveEntrypoint(executable,entrypoint,{timeoutMs=PROBE_TIMEOUT_MS}={}) {
  const script="const fs=require('node:fs');const p=process.env.DSH_BRIDGE_PROBE_PATH;const electron=Boolean(process.versions.electron);"
    +"try{const s=fs.statSync(p);process.stdout.write(JSON.stringify({stat:'ok',isFile:s.isFile(),size:s.size,electron}));}"
    +"catch(e){process.stdout.write(JSON.stringify({stat:'error',code:(e&&e.code)||'UNKNOWN',electron}));}";
  const result=spawnSync(executable,['-e',script],{
    timeout:timeoutMs,shell:false,windowsHide:true,encoding:'utf8',maxBuffer:1024*1024,
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1',DSH_BRIDGE_PROBE_PATH:entrypoint},
  });
  if(result.error) {
    if(result.error.code==='ETIMEDOUT') throw new Error(`archive-aware probe exceeded ${timeoutMs} ms`);
    throw new Error(`archive-aware probe could not start: ${result.error.message}`);
  }
  const parsed=probeResult(result.stdout);
  if(!parsed) {
    const stderr=String(result.stderr??'').trim().split(/\r?\n/)[0];
    throw new Error(`archive-aware probe returned no verdict${Number.isInteger(result.status)?` (exit ${result.status})`:''}${stderr?`: ${stderr}`:''}`);
  }
  if(parsed.stat==='ok') return {isFile:parsed.isFile===true,size:typeof parsed.size==='number'?parsed.size:null,electron:parsed.electron===true};
  return {isFile:false,code:typeof parsed.code==='string'?parsed.code:'UNKNOWN',electron:parsed.electron===true};
}

/**
 * Entrypoint check used by doctor(). Plain files keep the ordinary stat check.
 * Archive members are resolved by the injected probe; when it cannot answer the
 * result is explicitly unverified instead of "present" or "missing".
 */
export function inspectEntrypoint(entrypoint,executable,{probe=probeArchiveEntrypoint}={}) {
  if(!ARCHIVE_PATH.test(String(entrypoint))) return {...inspectFile(entrypoint),method:'filesystem'};
  try {
    const answer=probe(executable,entrypoint);
    if(!answer||typeof answer.isFile!=='boolean') throw new Error('probe returned no verdict');
    // A runtime that is not Electron cannot resolve app.asar members, so its
    // ENOENT says nothing about the member. Report uncertainty, not "missing".
    if(answer.electron===false) throw new Error('the configured executable did not identify itself as an Electron runtime, so a member of app.asar cannot be resolved');
    if(answer.isFile) return {ok:true,method:'electron-asar',detail:`Verified inside the configured archive via Electron: ${entrypoint}`};
    return {ok:false,method:'electron-asar',detail:`Not found inside the configured archive (${answer.code??'reported missing'}): ${entrypoint}`};
  } catch(error) {
    return {ok:false,method:'electron-asar-unverified',
      detail:`Entrypoint unverified: it looks like an app.asar member, and the archive-aware check with ${executable} did not answer (${error.message}). A plain stat cannot see inside app.asar; confirm the official DSH version and path, or point config.entrypoint at a readable file.`};
  }
}

export class Broker {
  constructor(config,{Runtime=DshRuntime,entrypointProbe=probeArchiveEntrypoint}={}) {this.config=config;this.Runtime=Runtime;this.entrypointProbe=entrypointProbe;this.live=new Map();this.taskRouting=new TaskRouting(config);fs.mkdirSync(config.stateDir,{recursive:true});}
  /** Read-only setup inspection. It never sends a model request. */
  doctor() {
    const c=this.config;
    const checks=[];
    const check=(name,ok,detail,method)=>checks.push({name,ok:Boolean(ok),detail:String(detail??''),...(method?{method}:{})});
    check('config',true,c.configFile?`Loaded ${c.configFile}`:'Provided by caller');
    for(const name of ['executable','desktopConfig','credentialsPath']) {
      const result=inspectFile(c[name]);check(name,result.ok,result.detail);
    }
    const entrypoint=inspectEntrypoint(c.entrypoint,c.executable,{probe:this.entrypointProbe});
    check('entrypoint',entrypoint.ok,entrypoint.detail,entrypoint.method);
    try {fs.accessSync(c.stateDir,fs.constants.W_OK);check('stateDir',true,c.stateDir);}
    catch(error){check('stateDir',false,`State directory is not writable: ${c.stateDir}: ${error.message}`);}

    let catalog=null;
    try {
      catalog=providerCatalog(c);
      check('desktopProviders',true,`Profile "${c.desktopProfileId??'llm-pi-ai'}" defines ${Object.keys(catalog).length} provider(s)`);
    } catch(error) {check('desktopProviders',false,error.message);}

    let providers=[];
    if(catalog) {
      providers=Object.entries(catalog).map(([id,p])=>({id,models:(p.models??[]).map(m=>m.id)}));
      const provider=catalog[c.defaultProvider];
      check('defaultProvider',Boolean(provider),provider?c.defaultProvider:`Provider "${c.defaultProvider}" is not defined in ${c.desktopConfig}`);
      if(provider) {
        const hasModel=provider.models?.some(m=>m.id===c.defaultModel);
        check('defaultModel',Boolean(hasModel),hasModel?`${c.defaultProvider}/${c.defaultModel}`:`Model "${c.defaultModel}" is not defined for provider "${c.defaultProvider}"`);
      }
    }

    let workerRoutes=[],workerTools=[];
    if(catalog) {
      try {
        workerRoutes=resolveWorkerRoutes(c,catalog);
        workerTools=workerRouteTools(c,catalog);
        check('workerRoutes',true,workerRoutes.length?workerRoutes.map(r=>`${r.provider}/${r.model}`).join(', '):'None configured (default: no child route tools)');
      } catch(error) {check('workerRoutes',false,error.message);}
    }

    const routing={policyFile:this.taskRouting.policyFile,policySource:this.taskRouting.policySource,taskTypes:[],feedbackDir:this.taskRouting.feedbackDir};
    try {
      const policy=this.taskRouting.policy();
      routing.taskTypes=Object.keys(policy.tasks??{});
      const feedback=this.taskRouting.reviews();
      // Validates the whole policy, including unused task references. With no
      // readable catalog every candidate is simply reported as not-in-catalog.
      for(const taskType of routing.taskTypes) recommendRoute({policy,catalog:catalog??{},workerTools,feedback},{taskType});
      if(catalog) check('modelRouting',true,c.modelRoutingFile?`Loaded ${c.modelRoutingFile}`:'Generated neutral single-route policy from defaultProvider/defaultModel');
      else check('modelRouting',true,c.modelRoutingFile?`Policy loaded from ${c.modelRoutingFile}`:'Generated neutral single-route policy; provider catalog is unavailable, so routes were not cross-checked');
    } catch(error) {check('modelRouting',false,error.message);}

    const errors=checks.filter(row=>!row.ok).map(row=>({check:row.name,detail:row.detail}));
    return {ok:errors.length===0,version:VERSION,transport:'official DSH SDK / stdio (owned child process)',
      configFile:c.configFile??null,defaultRoute:{provider:c.defaultProvider,model:c.defaultModel},
      checks,errors,
      executableExists:fs.existsSync(c.executable),credentialsFileExists:fs.existsSync(c.credentialsPath),
      providers,workerRoutes,subagentRouteTools:workerTools,taskRouting:routing,
      subagentModelSelection:'per-route tools (official tool-subagent + exact agentOptions); sdk profile has no scoped preset for modelSelectionSettings',
      home:c.home,stateDir:c.stateDir,maxConcurrentTasks:c.maxConcurrentTasks,
      ...(c.maxTokens===undefined?{}:{maxTokens:c.maxTokens}),
      scope:'New private SDK sessions. Existing desktop conversations are not controlled.'};
  }
  directory(id) {if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error('Invalid task id');return path.join(this.config.stateDir,id);}
  save(run) {
    const file=path.join(this.directory(run.taskId),'status.json');
    fs.writeFileSync(file+'.tmp',JSON.stringify(run,null,2));fs.renameSync(file+'.tmp',file);
  }
  get(id) {
    let run=this.live.get(id)?.run;
    if (!run) {
      try {run=JSON.parse(fs.readFileSync(path.join(this.directory(id),'status.json'),'utf8'));}
      catch(error) {
        if(error.code==='ENOENT')throw new Error(`Unknown task id: ${id}. Use dsh_list_tasks to see tasks saved by this bridge.`,{cause:error});
        throw new Error(`Could not read task ${id}: ${error.message}`,{cause:error});
      }
      if (ACTIVE.has(run.status)) run={...run,status:'detached',lastKnownStatus:run.status,error:'This task belongs to another MCP connection. Its saved state is readable; control it from the original connection.'};
    }
    const text=run.sessions[run.sessionId]?.assistantText ?? '';
    const sessions=Object.fromEntries(Object.entries(run.sessions).map(([id,s])=>[id,{...s,assistantText:s.assistantText?.slice(-6000)}]));
    const children=Object.fromEntries(Object.entries(run.children).map(([id,c])=>{const {lastAssistantMessage,...summary}=c;return[id,{...summary,text:c.text?.slice(-6000)}];}));
    const {prompt,...summary}=run;
    const routing={root:run.route??null,
      children:Object.fromEntries(Object.entries(run.children).filter(([,c])=>c.route).map(([id,c])=>[id,{backend:c.backend??null,...c.route}]))};
    return {...summary,routing,sessions,children,assistantText:text.slice(-24000),textTruncated:text.length>24000,
      resultFile:path.join(this.directory(id),'result.md')};
  }
  list() {
    return fs.readdirSync(this.config.stateDir).filter(id=>/^[0-9a-f-]{36}$/i.test(id)).map(id=>{
      try {const r=this.get(id);return {taskId:id,title:r.title,status:r.status,cwd:r.cwd,startedAt:r.startedAt,children:Object.keys(r.children).length};}catch{return null;}
    }).filter(Boolean).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)).slice(0,40);
  }
  recommend(input) {return this.taskRouting.recommend(input);}
  feedback({taskId,...review}) {return this.taskRouting.record(this.get(taskId),review);}
  start({title,prompt,cwd,provider,model,taskType,permissionMode='read-only',timeoutSeconds=1200,idempotencyKey}) {
    if (idempotencyKey) {for(const r of this.list()) {const full=this.get(r.taskId);if(full.idempotencyKey===idempotencyKey)return full;}}
    if ([...this.live.values()].filter(x=>ACTIVE.has(x.run.status)).length>=this.config.maxConcurrentTasks) throw new Error(`At most ${this.config.maxConcurrentTasks} DSH task(s) may run at once (maxConcurrentTasks); wait for or cancel one first`);
    if (!path.isAbsolute(cwd)) throw new Error('cwd must be an absolute workspace directory');
    let cwdInfo;
    try {cwdInfo=fs.statSync(cwd);}
    catch(error){throw new Error(`cwd does not exist or is not accessible: ${cwd}`,{cause:error});}
    if (!cwdInfo.isDirectory()) throw new Error(`cwd is not a directory: ${cwd}`);
    resolveWorkerRoutes(this.config); // unknown/invalid workerRoutes fail before any session starts
    const picked=this.taskRouting.select({taskType,provider,model});
    ({provider,model}=picked);
    assertRootRoute(this.config,provider,model); // fail before a task directory is created
    if(taskType)prompt+=`\n\n[已配置的 DSH 分工参考，仅在本工单范围内适用]\n${this.taskRouting.brief()}`;
    const taskId=randomUUID(),sessionId=randomUUID();
    const run={taskId,sessionId,title,prompt,cwd,provider,model,requestedRoute:{provider,model},
      ...(taskType?{taskType,selection:picked.selection}:{}),
      workerRoutes:this.config.workerRoutes??[],workerTools:workerRouteTools(this.config),permissionMode,idempotencyKey,
      status:'starting',startedAt:new Date().toISOString(),children:{},sessions:{},error:null};
    const dir=this.directory(taskId);fs.mkdirSync(dir,{recursive:true});
    const patchFile=preparePatch(this.config,dir,provider,model);
    const runtime=new this.Runtime({...this.config,patchFile,cwd,provider,model,permissionMode,
      onEvent:event=>{applyNotification(run,event);
        if(event.method!=='session.event'||['turn/end','assistant/message','agent/error','request/header'].includes(event.params?.event?.type))this.save(run);
        const e=event.params?.event;
        // Persist proof of lifecycle without dumping all tool inputs, output, or reasoning.
        fs.appendFileSync(path.join(dir,'events.jsonl'),JSON.stringify({time:new Date().toISOString(),method:event.method,
          ...(e?{sessionId:event.params.sessionId,type:e.type,seq:e.seq}:event.params)})+'\n');
      }});
    const owned={run,runtime,done:null,cancel:false,accepting:true,epoch:0,pendingSends:new Set()};this.live.set(taskId,owned);this.save(run);
    owned.done=this.drive(owned,timeoutSeconds);return this.get(taskId);
  }
  async drive(owned,timeoutSeconds) {
    const {run,runtime}=owned;let timer,outcome;
    try {
      await Promise.race([(async()=>{const initializing=runtime.initialize();run.runtimePid=runtime.pid;this.save(run);await initializing;if(owned.cancel)return;
        run.status='running';this.save(run);const receipt=await runtime.prompt(run.sessionId,run.prompt);run.messageId=receipt.messageId;this.save(run);
        while(!owned.cancel){
          const epoch=owned.epoch;
          await Promise.allSettled([...owned.pendingSends]);
          await runtime.wait(run.sessionId);
          if(epoch!==owned.epoch||owned.pendingSends.size)continue;
          // No await between closing admission and accepting this settlement.
          owned.accepting=false;
          outcome=settledOutcome(run);break;
        }
      })(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('DSH task time budget exceeded')),timeoutSeconds*1000);})]);
    }catch(error){if(!owned.cancel)outcome={status:'failed',error:String(error.message ?? error)};}
    finally {
      owned.accepting=false;clearTimeout(timer);
      try{run.runtimeExit=await runtime.close();}catch(error){run.cleanupError=String(error.message ?? error);}
      Object.assign(run,owned.cancel?{status:'cancelled',error:null}:outcome??{status:'failed',error:'Runtime stopped without a verified result'});
      if(run.cleanupError){run.status='failed';run.error=run.cleanupError;}
      run.finishedAt=new Date().toISOString();this.save(run);
      const result=run.sessions[run.sessionId]?.assistantText ?? '';
      fs.writeFileSync(path.join(this.directory(run.taskId),'result.md'),`# ${run.title}\n\nStatus: ${run.status}\n\n${result}\n${run.error?'\nError: '+run.error:''}`);
    }
  }
  async wait(id,seconds=30) {const owned=this.live.get(id);let timer;try{if(owned)await Promise.race([owned.done,new Promise(r=>{timer=setTimeout(r,seconds*1000);})]);return this.get(id);}finally{clearTimeout(timer);}}
  async send(id,text) {
    const owned=this.live.get(id);
    if(!owned||owned.run.status!=='running'||!owned.accepting)throw new Error('Task is finishing or not running; start a new task with prior result as context');
    owned.epoch++;
    const request=owned.runtime.prompt(owned.run.sessionId,text);
    owned.pendingSends.add(request);
    const forget=()=>owned.pendingSends.delete(request);
    request.then(forget,forget);
    return request;
  }
  async cancel(id) {
    const owned=this.live.get(id);if(!owned||!ACTIVE.has(owned.run.status))return this.get(id);
    owned.cancel=true;owned.accepting=false;owned.run.status='cancelling';this.save(owned.run);
    await owned.runtime.close();await owned.done;return this.get(id);
  }
  async close(){await Promise.allSettled([...this.live].filter(([,x])=>ACTIVE.has(x.run.status)).map(([id])=>this.cancel(id)));}
}
