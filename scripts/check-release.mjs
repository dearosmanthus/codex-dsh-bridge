#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// Release only these paths. Local config, dependencies, logs, and task state are not inputs.
const entries=['src','bin','scripts','skills','docs','examples','test','package.json','package-lock.json','README.md','README.en.md','LICENSE','THIRD_PARTY_NOTICES.md','.gitignore'];
const files=[];
function collect(relative) {
  const absolute=path.join(root,relative),stat=fs.lstatSync(absolute);
  if(stat.isSymbolicLink())throw Error(`Release input must not be a symbolic link: ${relative}`);
  if(stat.isDirectory())for(const child of fs.readdirSync(absolute).sort())collect(path.join(relative,child));
  else if(stat.isFile())files.push(relative.replaceAll('\\','/'));
  else throw Error(`Unsupported release input: ${relative}`);
}
const errors=[];
for(const entry of entries)try{collect(entry);}catch(error){errors.push(error.message);}
const home=os.homedir().replaceAll('\\','/').toLowerCase();
const checks=[
  ['private key',/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ['literal bearer token',/Bearer\s+[A-Za-z0-9_-]{24,}/],
  ['secret-like API token',/\b(?:sk-|ghp_|github_pat_)[A-Za-z0-9_-]{24,}/],
];
const manifest=[];
for(const relative of files) {
  const data=fs.readFileSync(path.join(root,relative));
  const text=data.toString('utf8');
  if(home.length>3&&text.replaceAll('\\','/').toLowerCase().includes(home))errors.push(`${relative}: contains the current user's absolute home path`);
  for(const [label,pattern] of checks)if(pattern.test(text))errors.push(`${relative}: ${label}`);
  if(/(?:^|\/)(?:config\.json|credentials[^/]*|\.env|status\.json|events\.jsonl)$/.test(relative))errors.push(`${relative}: private runtime filename`);
  manifest.push({path:relative,bytes:data.length,sha256:createHash('sha256').update(data).digest('hex')});
}
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
if(pkg.name!==lock.name||pkg.version!==lock.version||pkg.name!==lock.packages[''].name)errors.push('package and lock identity mismatch');
for(const [name,version] of Object.entries(pkg.dependencies??{}))if(!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))errors.push(`Dependency not exactly pinned: ${name}`);
console.log(JSON.stringify({ok:errors.length===0,scope:'explicit source release whitelist; heuristic secret/path scan, not a guarantee',files:manifest,errors},null,2));
if(errors.length)process.exitCode=1;
