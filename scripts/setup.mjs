import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {normalizeConfig} from '../src/config.mjs';

const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const OWNER='codex-dsh-bridge';
const CONFIG_BEGIN='# BEGIN codex-dsh-bridge';
const CONFIG_END='# END codex-dsh-bridge';
const RULE_BEGIN='<!-- codex-dsh-bridge:global:start -->';
const RULE_END='<!-- codex-dsh-bridge:global:end -->';
const read=file=>fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
const hash=text=>createHash('sha256').update(text).digest('hex');
const slash=value=>value.replaceAll('\\','/');
const quote=value=>JSON.stringify(slash(value));

function options(args) {
  const result={apply:false,withGlobalRule:false};
  for(let i=0;i<args.length;i++) {
    const arg=args[i];
    if(arg==='--apply')result.apply=true;
    else if(arg==='--with-global-rule')result.withGlobalRule=true;
    else if(['--config','--codex-home','--skills-dir'].includes(arg)) {
      if(!args[i+1]||args[i+1].startsWith('--'))throw Error(`${arg} requires a path`);
      result[arg.slice(2)]=path.resolve(args[++i]);
    } else throw Error(`Unknown option: ${arg}`);
  }
  return result;
}

function block(text,begin,end) {
  const a=text.indexOf(begin),b=text.indexOf(end);
  if(a<0&&b<0)return null;
  if(a<0||b<a||text.indexOf(begin,a+begin.length)>=0||text.indexOf(end,b+end.length)>=0)throw Error(`Malformed or duplicate managed block: ${begin}`);
  return {start:a,end:b+end.length,value:text.slice(a,b+end.length)};
}
function replaceBlock(text,begin,end,replacement) {
  const found=block(text,begin,end);
  if(found)return text.slice(0,found.start)+replacement+text.slice(found.end);
  if(!replacement)return text;
  return text+(text.length?(text.endsWith('\n')?'\n':'\n\n'):'')+replacement+'\n';
}
function safeFile(file) {
  if(fs.existsSync(file)&&(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink()))throw Error(`Expected a regular file, not a directory or symlink: ${file}`);
}
function verifyOwnedSkill(receipt) {
  const allowed=new Set(['SKILL.md','references/installation.md']);
  if(!receipt||receipt.owner!==OWNER||receipt.version!==1||!path.isAbsolute(receipt.skillDir)||!Array.isArray(receipt.skillFiles))throw Error('Invalid installation receipt');
  for(const item of receipt.skillFiles) {
    if(!allowed.has(item.relative)||typeof item.sha256!=='string')throw Error('Unexpected file in installation receipt');
    const file=path.join(receipt.skillDir,item.relative);safeFile(file);
    if(fs.existsSync(file)&&hash(read(file))!==item.sha256)throw Error(`Installed skill has user changes; preserve or move it before updating/removing: ${file}`);
  }
}

function globalRule(skillPath) {
  return `${RULE_BEGIN}
## DSH collaboration: required discovery, useful delegation

- Before the first substantial task in each Codex session, read the DSH collaboration skill at ${quote(skillPath)}. If it is absent from the skill list, use that path directly. Re-read after relevant changes or loss of context.
- Before extensive research, code reading, implementation, or tests, identify independently verifiable work. When DSH is available, delegate useful scoped work rather than completing it all locally first. A connection check alone is not delegation.
- Codex owns the goal, key decisions, and targeted acceptance; DSH owns the assigned execution and rework. Pass only necessary task context and keep the user's permissions and budget unchanged.
- Answer simple questions and perform tiny edits directly. Keep shared UI operations with one operator. For substantial work kept local, give one concrete reason.
- Follow the skill's completion and fallback contract. Keep active user tasks running if DSH is unavailable. Report actual evidence instead of treating model self-reports as verification.
${RULE_END}`;
}

/** Preview-first installation. Only managed blocks and exactly recorded skill files are changed. */
export function setup(action,args,environment={}) {
  if(!['install','uninstall'].includes(action))throw Error('Expected install or uninstall');
  const opts=options(args);
  const home=environment.home??os.homedir();
  const codexHome=opts['codex-home']??path.resolve(environment.codexHome??process.env.CODEX_HOME??path.join(home,'.codex'));
  const receiptFile=path.join(codexHome,'codex-dsh-bridge-install.json');
  const configFile=path.join(codexHome,'config.toml');
  const agentsFile=path.join(codexHome,'AGENTS.md');
  for(const file of [receiptFile,configFile,agentsFile])safeFile(file);
  let receipt;
  if(fs.existsSync(receiptFile)) {
    try {receipt=JSON.parse(read(receiptFile));}catch{throw Error('Cannot parse existing installation receipt');}
    verifyOwnedSkill(receipt);
  }
  const changes=[];
  const add=(file,after)=>{safeFile(file);const before=fs.existsSync(file)?read(file):null;if(before!==after)changes.push({file,before,after});};
  const configText=read(configFile),agentsText=read(agentsFile);
  const existingConfig=block(configText,CONFIG_BEGIN,CONFIG_END),existingRule=block(agentsText,RULE_BEGIN,RULE_END);
  if((existingConfig||existingRule)&&!receipt)throw Error('Managed blocks exist without an installation receipt; inspect them before installing');

  let skillDir;
  if(action==='install') {
    if(!opts.config)throw Error('install requires --config FILE referencing your existing DSH setup');
    safeFile(opts.config);
    let raw;
    try {raw=JSON.parse(fs.readFileSync(opts.config,'utf8').replace(/^\uFEFF/,''));}catch{throw Error('Cannot read/parse --config FILE; copy and edit examples/config.example.json first');}
    normalizeConfig(raw,opts.config); // No model call and no credential-content read.
    skillDir=opts['skills-dir']?path.join(opts['skills-dir'],'dsh-collaboration'):(receipt?.skillDir??path.join(home,'.agents','skills','dsh-collaboration'));
    if(receipt&&path.resolve(receipt.skillDir)!==path.resolve(skillDir))throw Error('Installed skill directory differs; uninstall before changing --skills-dir');
    if(fs.existsSync(skillDir)&&!receipt)throw Error(`An existing unmanaged skill is preserved: ${skillDir}. Choose another --skills-dir or review it first.`);
    const outside=existingConfig?configText.slice(0,existingConfig.start)+configText.slice(existingConfig.end):configText;
    if(/\bdsh_collaboration\b/.test(outside))throw Error('An existing dsh_collaboration MCP entry is preserved. Review/remove it manually or use another Codex home.');
    const toml=`${CONFIG_BEGIN}\n[mcp_servers.dsh_collaboration]\ncommand = ${quote(process.execPath)}\nargs = [${quote(path.join(ROOT,'src','server.mjs'))}]\n\n[mcp_servers.dsh_collaboration.env]\nDSH_BRIDGE_CONFIG = ${quote(opts.config)}\n${CONFIG_END}`;
    add(configFile,replaceBlock(configText,CONFIG_BEGIN,CONFIG_END,toml));
    const withRule=opts.withGlobalRule||!!receipt?.withGlobalRule;
    if(withRule) {
      if(fs.existsSync(path.join(codexHome,'AGENTS.override.md')))throw Error('AGENTS.override.md takes precedence; resolve that override before installing the optional global rule');
      if(/<!-- dsh-required-workflow:start -->/.test(agentsText))throw Error('An existing DSH global policy is preserved; omit --with-global-rule or reconcile it manually');
      add(agentsFile,replaceBlock(agentsText,RULE_BEGIN,RULE_END,globalRule(path.join(skillDir,'SKILL.md'))));
    }
    const files=[
      {relative:'SKILL.md',text:read(path.join(ROOT,'skills','dsh-collaboration','SKILL.md'))},
      {relative:'references/installation.md',text:`# Local installation\n\nBridge CLI: \`${slash(path.join(ROOT,'bin','codex-dsh-bridge.mjs'))}\`\nNode executable: \`${slash(process.execPath)}\`\nConfiguration reference: \`${slash(opts.config)}\`\n\nWhen MCP tools are not available, run the CLI with this Node executable and \`--config\` pointing to this configuration. No credential values are stored here.\n`},
    ];
    if(!files[0].text.trim())throw Error('Distribution skill is missing');
    for(const file of files)add(path.join(skillDir,file.relative),file.text);
    const next={version:1,owner:OWNER,skillDir,withGlobalRule:withRule,skillFiles:files.map(f=>({relative:f.relative,sha256:hash(f.text)}))};
    add(receiptFile,JSON.stringify(next,null,2)+'\n');
  } else {
    if(!receipt)return {action,applied:false,changed:false,message:'No managed installation found; nothing removed.'};
    skillDir=receipt.skillDir;
    if(fs.existsSync(configFile))add(configFile,replaceBlock(configText,CONFIG_BEGIN,CONFIG_END,''));
    if(receipt.withGlobalRule&&fs.existsSync(agentsFile))add(agentsFile,replaceBlock(agentsText,RULE_BEGIN,RULE_END,''));
    for(const item of receipt.skillFiles)add(path.join(skillDir,item.relative),null);
    add(receiptFile,null);
  }
  const summary={action,applied:opts.apply,changed:changes.length>0,files:changes.map(c=>({path:c.file,operation:c.after===null?'remove':c.before===null?'create':'update'})),runtimeData:'preserved',modelCalls:0};
  if(!opts.apply||!changes.length)return summary;

  const stamp=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,8);
  const backupDir=path.join(codexHome,'backups',OWNER,stamp);
  fs.mkdirSync(backupDir,{recursive:true});
  for(let i=0;i<changes.length;i++)if(changes[i].before!==null)fs.copyFileSync(changes[i].file,path.join(backupDir,`${i}-${path.basename(changes[i].file)}.bak`));
  fs.writeFileSync(path.join(backupDir,'manifest.json'),JSON.stringify(changes.map((c,i)=>({path:c.file,existed:c.before!==null,backup:c.before===null?null:`${i}-${path.basename(c.file)}.bak`})),null,2)+'\n');
  const applied=[];
  try {
    for(const change of changes) {
      // Refuse concurrent edits instead of overwriting them with an earlier snapshot.
      if((fs.existsSync(change.file)?read(change.file):null)!==change.before)throw Error(`File changed during installation: ${change.file}`);
      applied.push(change);
      if(change.after===null){if(fs.existsSync(change.file))fs.unlinkSync(change.file);}
      else {fs.mkdirSync(path.dirname(change.file),{recursive:true});fs.writeFileSync(change.file,change.after);}
    }
  } catch(error) {
    for(const change of applied.reverse()) {
      if(change.before===null){if(fs.existsSync(change.file))fs.unlinkSync(change.file);}
      else fs.writeFileSync(change.file,change.before);
    }
    throw error;
  }
  if(action==='uninstall')for(const dir of [path.join(skillDir,'references'),skillDir]) {
    try {fs.rmdirSync(dir);}catch(error){if(!['ENOENT','ENOTEMPTY','EEXIST'].includes(error.code))throw error;}
  }
  return {...summary,backupDir};
}
