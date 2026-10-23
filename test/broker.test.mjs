import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Broker} from '../src/broker.mjs';

function deferred() {
  let resolve, reject, settled=false;
  const promise=new Promise((res,rej)=>{resolve=res;reject=rej;});
  return {promise,
    resolve(value){if(!settled){settled=true;resolve(value);}},
    reject(error){if(!settled){settled=true;reject(error);}}
  };
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(t) {
  const tempRoot=path.resolve(os.tmpdir());
  const directory=fs.mkdtempSync(path.join(tempRoot,'dsh-broker-test-'));
  const runtimes=[];
  class Runtime {
    constructor(options) {
      this.options=options;this.pid=90000+runtimes.length;
      this.prompts=[];this.waits=[];this.closeCalls=0;this.exit=deferred();
      runtimes.push(this);
    }
    async initialize(){return {};}
    prompt(sessionId,text) {
      const request={sessionId,text,receipt:deferred()};
      this.prompts.push(request);
      if(this.prompts.length===1)request.receipt.resolve({messageId:'message-1'});
      return request.receipt.promise;
    }
    acceptPrompt(index) {this.prompts[index].receipt.resolve({messageId:`message-${index+1}`});}
    wait(){const pending=deferred();this.waits.push(pending);return pending.promise;}
    answer(text,kind='completed') {
      const sessionId=this.prompts[0].sessionId;
      for(const [type,data] of [
        ['assistant/message',{message:{content:[{type:'text',text}]}}],
        ['turn/end',{reason:{kind}}]
      ])this.options.onEvent({method:'session.event',params:{sessionId,event:{type,data}}});
    }
    close() {
      this.closeCalls++;
      for(const pending of this.waits)pending.reject(new Error('Owned runtime closed'));
      for(const request of this.prompts)request.receipt.reject(new Error('Owned runtime closed'));
      return this.exit.promise;
    }
    finishClose(error) {
      if(error)this.exit.reject(error);
      else this.exit.resolve({code:0,signal:null});
    }
  }
  const desktopConfig=path.join(directory,'provider.json');
  fs.writeFileSync(desktopConfig,JSON.stringify([{id:'llm-pi-ai',config:{providers:{mock:{
    apiKeyEnv:'DSH_BROKER_TEST_UNUSED',api:'openai-completions',
    baseURL:'https://unused.invalid',models:[{id:'mock-model'}]
  }}}}]));
  const config={stateDir:path.join(directory,'state'),desktopConfig,
    credentialsPath:path.join(directory,'unused-credentials.json'),
    executable:process.execPath,entrypoint:path.join(directory,'unused.mjs'),home:directory,
    defaultProvider:'mock',defaultModel:'mock-model',maxConcurrentTasks:2};
  const broker=new Broker(config,{Runtime});
  t.after(async()=>{
    for(const runtime of runtimes)runtime.finishClose();
    await broker.close();
    await Promise.allSettled([...broker.live.values()].map(owned=>owned.done));
    const resolved=path.resolve(directory);
    assert.ok(resolved.startsWith(tempRoot+path.sep)&&path.basename(resolved).startsWith('dsh-broker-test-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  });
  function start(title='mock task') {
    return broker.start({title,prompt:'initial task',cwd:directory,timeoutSeconds:60});
  }
  return {broker,config,runtimes,start};
}

function routingFixture(t) {
  const f=fixture(t);
  f.config.modelRoutingFile=path.join(f.config.home,'model-routing.json');
  const providers={mock:{apiKeyEnv:'UNUSED',models:[{id:'mock-model'},{id:'qa-model'}]}};
  fs.writeFileSync(f.config.desktopConfig,JSON.stringify([{id:'llm-pi-ai',config:{providers}}]));
  fs.writeFileSync(f.config.modelRoutingFile,JSON.stringify({version:1,profiles:[
    {id:'default',provider:'mock',model:'mock-model',note:'Default',evidence:'fixture'},
    {id:'qa',provider:'mock',model:'qa-model',note:'QA',evidence:'fixture'}
  ],tasks:{qa:{label:'QA',candidates:['qa','default']}}}));
  return f;
}

test('task type selects runtime and persisted route; recommendation has no side effects',async t=>{
  const {broker,config,runtimes}=routingFixture(t);
  const before=fs.readdirSync(config.stateDir);
  const plan=broker.recommend({taskType:'qa'});
  assert.equal(plan.selected.model,'qa-model');
  assert.deepEqual(fs.readdirSync(config.stateDir),before);assert.equal(runtimes.length,0);
  const task=broker.start({title:'QA',prompt:'Read only',cwd:config.home,taskType:'qa'});
  await flush();
  assert.equal(runtimes[0].options.model,'qa-model');
  assert.equal(task.selection.mode,'task-type');assert.equal(task.taskType,'qa');
  const saved=JSON.parse(fs.readFileSync(path.join(broker.directory(task.taskId),'status.json'),'utf8'));
  assert.equal(saved.requestedRoute.model,'qa-model');
  assert.equal(saved.selection.selected.model,'qa-model');
});

test('explicit route wins over task category and legacy task still uses default',async t=>{
  const {broker,config,runtimes,start}=routingFixture(t);
  const selected=broker.start({title:'Override',prompt:'Bounded task',cwd:config.home,taskType:'qa',provider:'mock',model:'mock-model'});
  const legacy=start();await flush();
  assert.equal(selected.model,'mock-model');assert.equal(selected.selection.mode,'explicit');
  assert.equal(legacy.model,'mock-model');assert.equal(legacy.selection,undefined);
  assert.equal(runtimes[1].prompts[0].text,'initial task');
});

test('unknown task category fails before creating task state or runtime',t=>{
  const {broker,config,runtimes}=routingFixture(t);
  assert.throws(()=>broker.start({title:'No',prompt:'No',cwd:config.home,taskType:'not-a-category'}));
  assert.throws(()=>broker.start({title:'Explicit invalid category',prompt:'No',cwd:config.home,taskType:'not-a-category',provider:'mock',model:'mock-model'}));
  assert.equal(runtimes.length,0);assert.deepEqual(fs.readdirSync(config.stateDir),[]);
});

test('quality feedback is separate, requires evidence and cannot turn unfinished task into pass',async t=>{
  const {broker,config,runtimes}=routingFixture(t);
  const evidenceFile=path.join(config.home,'independent-check.txt');fs.writeFileSync(evidenceFile,'Independent check: PASS');
  const task=broker.start({title:'QA',prompt:'Read only',cwd:config.home,taskType:'qa'});await flush();
  const review={taskId:task.taskId,verdict:'pass',evidenceFile};
  assert.throws(()=>broker.feedback(review),/settled/);
  const runtime=runtimes[0];
  runtime.options.onEvent({method:'session.event',params:{sessionId:task.sessionId,event:{type:'request/header',data:{header:{config:{provider:'mock',model:'qa-model'}}}}}});
  runtime.answer('Done');runtime.waits[0].resolve({});await flush();
  assert.throws(()=>broker.feedback(review),/settled/);
  runtime.finishClose();await broker.live.get(task.taskId).done;
  assert.equal(broker.recommend({taskType:'qa'}).selected.validation.pass,0,'completed is not independently verified');
  assert.throws(()=>broker.feedback({...review,evidenceFile:path.join(config.home,'missing')}),/evidence/);
  const recorded=broker.feedback(review);
  assert.equal(recorded.model,'qa-model');assert.equal(recorded.evidenceSha256.length,64);
  assert.equal(broker.recommend({taskType:'qa'}).selected.validation.pass,1);
  assert.equal(broker.get(task.taskId).status,'completed');
  assert.throws(()=>broker.feedback(review),/already has a review/);
  const other=new Broker(config);
  assert.equal(other.recommend({taskType:'qa'}).selected.validation.pass,1,'review survives a new connection');
});

test('accepted steering must settle its new turn after an older wait returns',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];assert.equal(runtime.waits.length,1);
  runtime.answer('initial result');
  const receipt=broker.send(task.taskId,'follow-up task');
  assert.equal(runtime.prompts.length,2);
  runtime.waits[0].resolve({});await flush();
  assert.equal(runtime.closeCalls,0,'old wait must not close a task with a pending prompt receipt');
  runtime.acceptPrompt(1);
  assert.deepEqual(await receipt,{messageId:'message-2'});await flush();
  assert.equal(runtime.waits.length,2,'accepted follow-up requires another SDK tree wait');
  assert.equal(runtime.closeCalls,0);
  runtime.answer('follow-up result');runtime.waits[1].resolve({});await flush();
  assert.notEqual(broker.get(task.taskId).status,'completed','runtime exit is part of terminal settlement');
  runtime.finishClose();await broker.live.get(task.taskId).done;
  const finished=broker.get(task.taskId);
  assert.equal(finished.status,'completed');assert.equal(finished.assistantText,'follow-up result');
});

test('steering queued immediately after an old wait response is not lost',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];runtime.answer('initial result');
  runtime.waits[0].resolve({});
  const receipt=broker.send(task.taskId,'same-tick follow-up');
  runtime.acceptPrompt(1);await receipt;await flush();
  assert.equal(runtime.waits.length,2);assert.equal(runtime.closeCalls,0);
  runtime.answer('new result');runtime.waits[1].resolve({});await flush();
  runtime.finishClose();await broker.live.get(task.taskId).done;
  assert.equal(broker.get(task.taskId).assistantText,'new result');
});

test('finalizing task refuses steering before its runtime has exited',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];runtime.answer('result');runtime.waits[0].resolve({});await flush();
  assert.ok(runtime.closeCalls>0);assert.notEqual(broker.get(task.taskId).status,'completed');
  await assert.rejects(broker.send(task.taskId,'too late'));
  assert.equal(runtime.prompts.length,1,'rejected steering must not reach the runtime');
  runtime.finishClose();await broker.live.get(task.taskId).done;
  assert.equal(broker.get(task.taskId).status,'completed');
  const saved=JSON.parse(fs.readFileSync(path.join(broker.directory(task.taskId),'status.json'),'utf8'));
  assert.equal(saved.status,'completed');assert.deepEqual(saved.runtimeExit,{code:0,signal:null});
  assert.match(fs.readFileSync(path.join(broker.directory(task.taskId),'result.md'),'utf8'),/Status: completed/);
  const events=fs.readFileSync(path.join(broker.directory(task.taskId),'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.map(event=>event.type),['assistant/message','turn/end']);
});

test('failure to stop a successful runtime must not be reported as completed',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];runtime.answer('result');runtime.waits[0].resolve({});await flush();
  runtime.finishClose(new Error('Owned runtime did not exit'));
  await broker.live.get(task.taskId).done;
  const finished=broker.get(task.taskId);
  assert.equal(finished.status,'failed');assert.match(finished.error,/did not exit/);
});

test('cancelling one task closes only its owned runtime',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const first=start('first'),second=start('second');await flush();
  const cancellation=broker.cancel(first.taskId);await flush();
  assert.ok(runtimes[0].closeCalls>0);assert.equal(runtimes[1].closeCalls,0);
  assert.equal(broker.get(first.taskId).status,'cancelling');
  assert.equal(broker.get(second.taskId).status,'running');
  runtimes[0].finishClose();
  assert.equal((await cancellation).status,'cancelled');
  assert.equal(broker.get(second.taskId).status,'running');
});

test('a second connection reads active saved tasks as detached and cannot cancel them',async t=>{
  const {broker,config,runtimes,start}=fixture(t);
  const task=start();await flush();
  const other=new Broker(config);
  const detached=other.get(task.taskId);
  assert.equal(detached.status,'detached');assert.equal(detached.lastKnownStatus,'running');
  assert.equal((await other.cancel(task.taskId)).status,'detached');assert.equal(runtimes[0].closeCalls,0);
  runtimes[0].answer('complete');runtimes[0].waits[0].resolve({});await flush();
  runtimes[0].finishClose();await broker.live.get(task.taskId).done;
  assert.equal(other.get(task.taskId).status,'completed');
});

test('status summaries bound nested output and omit raw child message blocks',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];runtime.answer('R'.repeat(100000));
  runtime.options.onEvent({method:'subagent.finished',params:{
    parentSessionId:task.sessionId,childSessionId:'child',status:'ok',stopReason:'completed',
    lastAssistantMessage:[{type:'reasoning',text:'internal detail'},{type:'text',text:'C'.repeat(30000)}]
  }});
  const summary=broker.get(task.taskId);
  assert.equal(summary.textTruncated,true);assert.equal(summary.assistantText.length,24000);
  assert.equal(summary.sessions[task.sessionId].assistantText.length,6000);
  assert.equal(summary.children.child.text.length,6000);
  assert.equal(Object.hasOwn(summary.children.child,'lastAssistantMessage'),false);
  assert.equal(Object.hasOwn(summary,'prompt'),false);
  assert.equal(broker.live.get(task.taskId).run.sessions[task.sessionId].assistantText.length,100000,'summary must not truncate the persisted run');
});

test('request/header provider/model is persisted as routing evidence without tool payload',async t=>{
  const {broker,runtimes,start}=fixture(t);
  const task=start();await flush();
  const runtime=runtimes[0];
  // Exact 0.2.1-rc.2 shape: data.header.config plus tools/adapterDefaults that must not be copied.
  runtime.options.onEvent({method:'session.event',params:{sessionId:task.sessionId,event:{type:'request/header',seq:8,
    data:{reason:'initial',startsSeries:true,header:{config:{provider:'ntr',model:'grok-4.7-build-fast'},
      adapterDefaults:{maxTokens:true},tools:[{name:'private-tool',description:'x',parameters:{type:'object'}}]}}}}});
  runtime.answer('ok');runtime.waits[0].resolve({});await flush();
  runtime.finishClose();await broker.live.get(task.taskId).done;
  const summary=broker.get(task.taskId);
  assert.deepEqual(summary.routing.root,{provider:'ntr',model:'grok-4.7-build-fast',source:'request/header'});
  const saved=JSON.parse(fs.readFileSync(path.join(broker.directory(task.taskId),'status.json'),'utf8'));
  assert.deepEqual(saved.route,{provider:'ntr',model:'grok-4.7-build-fast',source:'request/header'});
  assert.equal(JSON.stringify(saved).includes('private-tool'),false);
  const events=fs.readFileSync(path.join(broker.directory(task.taskId),'events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(events.map(event=>event.type),['request/header','assistant/message','turn/end']);
  assert.equal(JSON.stringify(events).includes('private-tool'),false);
});
