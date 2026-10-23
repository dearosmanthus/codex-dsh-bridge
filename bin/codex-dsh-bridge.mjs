#!/usr/bin/env node
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const [action,...args]=process.argv.slice(2);
if(!action||['help','--help','-h'].includes(action)) {
  console.log(`Codex DSH Bridge
  install --config FILE [--codex-home DIR] [--skills-dir DIR] [--with-global-rule] [--apply]
  uninstall [--codex-home DIR] [--apply]
  doctor | run REQUEST.json | status TASK_ID | plan TASK_TYPE [root|child] | feedback REVIEW.json
  serve

Install/uninstall preview by default. --apply performs the displayed changes.
Runtime commands accept --config FILE or DSH_BRIDGE_CONFIG. Model calls use your configured DSH provider.`);
} else if(['install','uninstall'].includes(action)) {
  try {const {setup}=await import('../scripts/setup.mjs');console.log(JSON.stringify(setup(action,args),null,2));}
  catch(error){console.error(error.message);process.exitCode=1;}
} else if(['serve','doctor','run','status','plan','feedback'].includes(action)) {
  try {
  const forward=[];const env={...process.env};
  for(let i=0;i<args.length;i++) {
    if(args[i]==='--config') {if(!args[i+1]||args[i+1].startsWith('--'))throw Error('--config requires a file');env.DSH_BRIDGE_CONFIG=path.resolve(args[++i]);}
    else forward.push(args[i]);
  }
  const child=spawn(process.execPath,[path.join(root,'src',action==='serve'?'server.mjs':'client.mjs'),...(action==='serve'?forward:[action,...forward])],{stdio:'inherit',env,windowsHide:true,shell:false});
  child.once('error',error=>{console.error(error.message);process.exitCode=1;});
  child.once('close',(code)=>{process.exitCode=code??1;});
  process.once('SIGINT',()=>child.kill('SIGINT'));
  process.once('SIGTERM',()=>child.kill('SIGTERM'));
  } catch(error){console.error(error.message);process.exitCode=1;}
} else {console.error(`Unknown command: ${action}. Use --help.`);process.exitCode=1;}
