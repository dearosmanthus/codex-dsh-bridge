import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNotification as apply,settledOutcome} from '../src/projection.mjs';
const fresh=()=>({sessionId:'root',children:{},sessions:{}});
const event=(run,id,type,data)=>apply(run,{method:'session.event',params:{sessionId:id,event:{type,data}}});
const answer=(run,id,text)=>event(run,id,'assistant/message',{message:{content:[{type:'text',text}]}});
const terminal=(run,id,kind)=>event(run,id,'turn/end',{reason:{kind}});
test('tree wait cannot turn model failure into success',()=>{
  const r=fresh();answer(r,'root','partial');terminal(r,'root','error');assert.equal(settledOutcome(r).status,'failed');
});
test('root initial completion is insufficient while child is running',()=>{
  const r=fresh();answer(r,'root','started');terminal(r,'root','completed');
  apply(r,{method:'subagent.started',params:{parentSessionId:'root',childSessionId:'child'}});
  assert.equal(settledOutcome(r).status,'failed');
  apply(r,{method:'subagent.finished',params:{parentSessionId:'root',childSessionId:'child',status:'ok',stopReason:'completed'}});
  answer(r,'root','final summary');terminal(r,'root','completed');assert.equal(settledOutcome(r).status,'completed');
});
test('child truncation is exposed even if root says completed',()=>{
  const r=fresh();answer(r,'root','done');terminal(r,'root','completed');
  apply(r,{method:'subagent.finished',params:{childSessionId:'child',status:'ok',stopReason:'max-tokens'}});
  assert.equal(settledOutcome(r).status,'failed');
});
test('retry attempts, reasoning and child text are not root final',()=>{
  const r=fresh();event(r,'root','assistant/attempt',{message:{content:[{type:'text',text:'uncommitted'}]}});
  event(r,'root','assistant/message',{message:{content:[{type:'reasoning',text:'thinking'}]}});
  answer(r,'child','child only');terminal(r,'root','completed');assert.equal(settledOutcome(r).status,'failed');
});
test('missing terminal and interrupted answer fail',()=>{
  const r=fresh();answer(r,'root','text');assert.equal(settledOutcome(r).status,'failed');
  terminal(r,'root','completed');r.sessions.root.interrupted=true;assert.equal(settledOutcome(r).status,'failed');
});
const header=(run,id,config)=>event(run,id,'request/header',{reason:'initial',header:{config}});
test('actual route is captured from request/header per session, backend stays spawn',()=>{
  const r=fresh();
  apply(r,{method:'subagent.started',params:{parentSessionId:'root',childSessionId:'child'}});
  header(r,'root',{provider:'rootprovider',model:'model-root'});
  header(r,'child',{provider:'worker',model:'model-worker',reasoningEffort:'low'});
  assert.deepEqual(r.route,{provider:'rootprovider',model:'model-root',source:'request/header'});
  assert.deepEqual(r.children.child.route,{provider:'worker',model:'model-worker',reasoningEffort:'low',source:'request/header'});
  answer(r,'root','done');terminal(r,'root','completed');
  apply(r,{method:'subagent.finished',params:{childSessionId:'child',provider:'spawn',status:'ok',stopReason:'completed'}});
  assert.equal(r.children.child.backend,'spawn');
  assert.equal(r.children.child.route.provider,'worker');
  assert.equal(settledOutcome(r).status,'completed');
});
test('route stays unknown when SDK sends no route event',()=>{
  const r=fresh();answer(r,'root','done');terminal(r,'root','completed');
  assert.equal(r.route,undefined);
  assert.equal(settledOutcome(r).status,'completed');
});
test('request/context is accepted as route evidence without inventing a route',()=>{
  const r=fresh();event(r,'root','request/context',{provider:'secondary',model:'model-secondary'});
  assert.equal(r.route.model,'model-secondary');
  event(r,'root','request/context',{other:true});assert.equal(r.route.model,'model-secondary');
});
test('resolved context after a header keeps header as the authoritative source',()=>{
  const r=fresh();header(r,'root',{provider:'rootprovider',model:'model-root'});
  event(r,'root','request/context',{provider:'rootprovider',model:'model-root'});
  assert.equal(r.route.source,'request/header');
  event(r,'root','request/context',{provider:'worker',model:'model-worker'});
  assert.equal(r.route.source,'request/context','a different resolved route must replace stale evidence');
  assert.equal(r.route.model,'model-worker');
});
