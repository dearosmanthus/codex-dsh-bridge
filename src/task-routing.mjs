import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {providerCatalog,workerRouteTools} from './config.mjs';
import {recommendRoute,routingBrief} from './model-router.mjs';

/**
 * Neutral task categories used when the user has not supplied a routing file.
 * Every category points at the same explicitly configured default route; this
 * is not a capability ranking and carries no machine-specific evidence.
 */
export const DEFAULT_TASK_TYPES = [
  ['research', '资料整理'],
  ['ui', '界面与交互'],
  ['implementation', '实现'],
  ['qa', '测试'],
  ['bugfix', '缺陷修复'],
  ['coordination', '协调'],
];

export function generatedRoutingPolicy(config) {
  return {
    version: 1,
    profiles: [{
      id: 'default',
      provider: config.defaultProvider,
      model: config.defaultModel,
      note: 'User-configured default DSH route',
      evidence: 'defaultProvider/defaultModel',
    }],
    tasks: Object.fromEntries(DEFAULT_TASK_TYPES.map(([taskType, label]) => [
      taskType,
      {label, candidates: ['default']},
    ])),
  };
}

// Selection stays above the existing SDK. No request proxy, credential copy or replay.
export class TaskRouting {
  constructor(config) {this.config=config;}
  /** null means the neutral policy is generated in memory; nothing is written into the package. */
  get policyFile() {return this.config.modelRoutingFile ?? null;}
  get policySource() {return this.config.modelRoutingFile ? 'file' : 'generated-default';}
  get feedbackDir() {return path.join(this.config.stateDir,'feedback');}
  policy() {
    if(!this.config.modelRoutingFile)return generatedRoutingPolicy(this.config);
    let source;
    try {source=fs.readFileSync(this.config.modelRoutingFile,'utf8');}
    catch(error){
      if(error.code==='ENOENT')throw new Error(`Model routing file not found: ${this.config.modelRoutingFile}. Remove config.modelRoutingFile to use the generated neutral policy, or point it at an existing policy JSON file.`,{cause:error});
      throw new Error(`Could not read model routing file ${this.config.modelRoutingFile}: ${error.message}`,{cause:error});
    }
    try {return JSON.parse(source);}
    catch(error){throw new Error(`Model routing file is not valid JSON: ${this.config.modelRoutingFile}: ${error.message}`,{cause:error});}
  }
  reviews() {
    if(!fs.existsSync(this.feedbackDir))return [];
    return fs.readdirSync(this.feedbackDir).filter(f=>/^[0-9a-f-]{36}\.json$/i.test(f))
      .map(f=>{
        try{return JSON.parse(fs.readFileSync(path.join(this.feedbackDir,f),'utf8'));}
        catch(error){throw new Error(`Could not read routing feedback ${path.join(this.feedbackDir,f)}: ${error.message}`,{cause:error});}
      });
  }
  recommend(input) {
    return recommendRoute({policy:this.policy(),catalog:providerCatalog(this.config),
      workerTools:workerRouteTools(this.config),feedback:this.reviews()},input);
  }
  brief() {return routingBrief(this.policy(),providerCatalog(this.config),workerRouteTools(this.config));}
  select({taskType,provider,model}) {
    const explicit=provider!==undefined||model!==undefined;
    if(!taskType)return {provider:provider??this.config.defaultProvider,model:model??this.config.defaultModel};
    const plan=this.recommend({taskType});
    const route=explicit?{provider:provider??this.config.defaultProvider,model:model??this.config.defaultModel}:plan.selected;
    if(!route)throw new Error(`No eligible model for ${taskType}; inspect recommendation or choose an explicit route`);
    return {provider:route.provider,model:route.model,
      selection:{...plan,mode:explicit?'explicit':'task-type',selected:route,decidedAt:new Date().toISOString()}};
  }
  record(run,{verdict,failureClass='none',evidenceFile,note=''}) {
    if(!['completed','failed','cancelled'].includes(run.status))throw new Error('Review requires a settled task');
    if(!run.taskType)throw new Error('Only tasks started with taskType can receive routing feedback');
    if(!['pass','rework','fail','not-run'].includes(verdict))throw new Error('Invalid review verdict');
    if(!['none','quality','transport','budget','environment'].includes(failureClass))throw new Error('Invalid failure class');
    if(verdict==='pass' && (failureClass!=='none'||run.status!=='completed'||run.runtimeExit?.code!==0))
      throw new Error('Pass requires a completed task, clean owned exit and no failure class');
    if(['rework','fail'].includes(verdict)&&failureClass==='none')throw new Error('Failed review requires a failure class');
    if(verdict==='not-run'&&failureClass==='quality')throw new Error('Unexecuted validation cannot penalize model quality');
    const route=run.routing?.root??run.route;
    if(!route && failureClass==='quality')throw new Error('Quality feedback requires actual request route evidence');
    if(!route && verdict==='pass')throw new Error('Pass requires actual request route evidence');
    if(typeof evidenceFile!=='string'||!path.isAbsolute(evidenceFile)||!fs.existsSync(evidenceFile))throw new Error('An existing absolute independent evidence file is required');
    const info=fs.statSync(evidenceFile);
    if(!info.isFile()||info.size===0||info.size>10*1024*1024)throw new Error('Evidence must be a non-empty file under 10 MiB');
    const data=fs.readFileSync(evidenceFile);
    const review={taskId:run.taskId,taskType:run.taskType,provider:route?.provider??run.provider,model:route?.model??run.model,
      routeSource:route?.source??'requested-unverified',verdict,failureClass,evidenceFile,
      evidenceSha256:createHash('sha256').update(data).digest('hex'),note:String(note).slice(0,1000),
      runtimeStatus:run.status,recordedAt:new Date().toISOString(),reviewSource:'coordinator-independent-validation'};
    fs.mkdirSync(this.feedbackDir,{recursive:true});
    // One observation per task: repeated calls cannot manufacture a failure streak or votes.
    const filename=path.join(this.feedbackDir,`${run.taskId}.json`);
    try{fs.writeFileSync(filename,JSON.stringify(review,null,2)+'\n',{flag:'wx'});}
    catch(error){if(error.code==='EEXIST')throw new Error('This task already has a review; no duplicate vote recorded');throw error;}
    return {...review,feedbackFile:filename};
  }
}
