export function textBlocks(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks.filter(b=>b?.type==='text').map(b=>b.text ?? '').join('\n');
}

/**
 * Record the route a Session actually used. SDK 0.2.1-rc.2 writes a
 * `request/header` session event for every request epoch; its
 * data.header.config is the exact provider/model (plus effort) sent to the
 * adapter. This is the authoritative route evidence available over JSON-RPC.
 */
function adoptRoute(run, sessionId, config, source) {
  if (!config || typeof config.provider !== 'string' || !config.provider ||
      typeof config.model !== 'string' || !config.model) return;
  const route = {provider:config.provider, model:config.model,
    ...(typeof config.reasoningEffort === 'string' && config.reasoningEffort ? {reasoningEffort:config.reasoningEffort} : {}),
    source};
  const existing = (run.sessions[sessionId] ??= {}).route;
  // `request/header` is the exact built request; later resolved-route context
  // must not downgrade the evidence source for the same route.
  if (existing?.source === 'request/header' && source === 'request/context' &&
      existing.provider === route.provider && existing.model === route.model) return;
  run.sessions[sessionId].route = route;
  if (sessionId === run.sessionId) run.route = route;
  for (const child of Object.values(run.children)) {
    if (child.childSessionId === sessionId || child.agentId === sessionId) child.route = route;
  }
}

export function applyNotification(run, {method,params:p}) {
  run.lastEventAt = new Date().toISOString();
  if (method === 'subagent.started') {
    run.children[p.childSessionId] = {...run.children[p.childSessionId],...p,status:'running'};
  } else if (method === 'subagent.finished') {
    const child = run.children[p.childSessionId] = {...run.children[p.childSessionId],...p,
      text:textBlocks(p.lastAssistantMessage),finishedAt:run.lastEventAt};
    // `provider` on this notification is the subagent BACKEND (spawn/fork), not a model route.
    if (typeof p.provider === 'string' && p.provider) child.backend = p.provider;
  } else if (method === 'session.status') {
    run.sessions[p.sessionId] = {...run.sessions[p.sessionId],status:p.status};
  } else if (method === 'session.event') {
    const e=p.event;
    if (!e) return;
    const session = run.sessions[p.sessionId] ??= {};
    session.lastEventType=e.type;
    session.lastEventSeq=e.seq;
    if (e.type === 'request/header') {
      adoptRoute(run, p.sessionId, e.data?.header?.config, 'request/header');
      session.requestReason=e.data?.reason;
    } else if (e.type === 'request/context') {
      // Resolved route metadata; older/newer SDKs may expose it here instead.
      adoptRoute(run, p.sessionId, e.data, 'request/context');
    }
    if (e.type === 'turn/end') session.terminal=e.data;
    if (e.type === 'agent/error') session.error=e.data;
    if (e.type === 'assistant/message') {
      const text=textBlocks(e.data?.message?.content);
      session.interrupted=e.data?.interrupted===true;
      if (text) session.assistantText=text;
    }
  }
}

export function settledOutcome(run) {
  const root=run.sessions[run.sessionId];
  const kind=root?.terminal?.reason?.kind;
  const children=Object.values(run.children);
  if (children.some(child=>child.status==='running')) return {status:'failed',error:'SDK wait returned but a known child has no completion notification'};
  if (children.some(child=>child.status!=='ok'||child.stopReason!=='completed')) return {status:'failed',error:'At least one DSH child failed; inspect child results'};
  if (kind!=='completed') return {status:'failed',error:`DSH root did not complete successfully (${kind ?? 'missing terminal event'}): ${root?.terminal?.reason?.error?.message ?? ''}`};
  if(root?.interrupted||!root?.assistantText) return {status:'failed',error:'No complete non-empty root assistant response'};
  return {status:'completed',error:null};
}
