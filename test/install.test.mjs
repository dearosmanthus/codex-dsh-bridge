import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setup} from '../scripts/setup.mjs';

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'codex-dsh-installer-'));
  const home=path.join(temp,'User With Spaces');
  const codexHome=path.join(home,'codex config');
  const config=path.join(temp,'bridge config.json');
  fs.mkdirSync(home,{recursive:true});
  // These paths deliberately do not exist: installation must not read credentials or launch DSH.
  fs.writeFileSync(config,JSON.stringify({executable:'./runtime/node',entrypoint:'./runtime/main.mjs',desktopConfig:'./desktop.yaml',credentialsPath:'./private/credentials.json',defaultProvider:'example-provider',defaultModel:'example-model'}));
  t.after(()=>{
    const resolved=path.resolve(temp),parent=path.resolve(os.tmpdir());
    assert.equal(path.dirname(resolved),parent);
    assert.ok(path.basename(resolved).startsWith('codex-dsh-installer-'));
    fs.rmSync(resolved,{recursive:true,force:true});
  });
  const env={home,codexHome};
  const run=(action='install',extra=[])=>setup(action,action==='install'?['--config',config,...extra]:extra,env);
  return {temp,home,codexHome,config,run,
    toml:path.join(codexHome,'config.toml'),agents:path.join(codexHome,'AGENTS.md'),
    skill:path.join(home,'.agents','skills','dsh-collaboration','SKILL.md'),
    receipt:path.join(codexHome,'codex-dsh-bridge-install.json')};
}
const read=file=>fs.readFileSync(file,'utf8');
const write=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};

test('preview is the default and does not create Codex home, skills, or runtime data',t=>{
  const f=fixture(t),result=f.run();
  assert.equal(result.applied,false);assert.equal(result.changed,true);assert.equal(result.modelCalls,0);
  assert.equal(fs.existsSync(f.codexHome),false);assert.equal(fs.existsSync(f.skill),false);
  assert.equal(fs.existsSync(path.join(f.home,'.codex-dsh-bridge')),false);
});

test('install preserves unrelated settings and creates a backup without forcing a global policy',t=>{
  const f=fixture(t),original='model = "keep-this-model"\n\n[mcp_servers.other]\ncommand = "other"\n';
  write(f.toml,original);write(f.agents,'# Existing instructions\nKeep my workflow.\n');
  const result=f.run('install',['--apply']);
  assert.equal(result.applied,true);assert.ok(read(f.toml).startsWith(original));
  assert.match(read(f.toml),/\[mcp_servers\.dsh_collaboration\.env\]/);
  assert.ok(read(f.toml).includes(f.config.replaceAll('\\','/')));
  assert.equal(read(f.agents),'# Existing instructions\nKeep my workflow.\n');
  assert.match(read(f.skill),/name: dsh-collaboration/);
  const manifest=JSON.parse(read(path.join(result.backupDir,'manifest.json')));
  const backup=manifest.find(item=>item.path===f.toml);
  assert.equal(read(path.join(result.backupDir,backup.backup)),original);
  assert.equal(JSON.parse(read(f.receipt)).withGlobalRule,false);
});

test('reinstall is idempotent and does not produce a redundant backup',t=>{
  const f=fixture(t);f.run('install',['--apply']);
  const result=f.run('install',['--apply']);
  assert.equal(result.changed,false);assert.equal(result.backupDir,undefined);
  assert.equal((read(f.toml).match(/\[mcp_servers\.dsh_collaboration\]/g)||[]).length,1);
});

test('optional required-read policy is installed once and retained on ordinary reinstall',t=>{
  const f=fixture(t);write(f.agents,'# Existing\n');
  f.run('install',['--with-global-rule','--apply']);
  const text=read(f.agents);
  assert.ok(text.startsWith('# Existing\n'));assert.ok(text.includes(f.skill.replaceAll('\\','/')));
  assert.match(text,/delegate useful scoped work/);
  assert.equal(f.run('install',['--apply']).changed,false);assert.equal(read(f.agents),text);
});

test('existing unrelated MCP configuration is never replaced',t=>{
  const f=fixture(t),original='[mcp_servers.dsh_collaboration]\ncommand = "already-owned"\n';
  write(f.toml,original);
  assert.throws(()=>f.run('install',['--apply']),/existing dsh_collaboration MCP entry/);
  assert.equal(read(f.toml),original);assert.equal(fs.existsSync(f.receipt),false);
});

test('an existing unmanaged skill is preserved',t=>{
  const f=fixture(t);write(f.skill,'My own DSH skill');
  assert.throws(()=>f.run('install',['--apply']),/unmanaged skill/);
  assert.equal(read(f.skill),'My own DSH skill');assert.equal(fs.existsSync(f.toml),false);
});

test('global override and legacy policy are explicit conflicts, not silent duplicates',t=>{
  const f=fixture(t);write(path.join(f.codexHome,'AGENTS.override.md'),'# Override');
  assert.throws(()=>f.run('install',['--with-global-rule','--apply']),/takes precedence/);
  assert.equal(fs.existsSync(f.toml),false);
  fs.unlinkSync(path.join(f.codexHome,'AGENTS.override.md'));
  write(f.agents,'<!-- dsh-required-workflow:start -->\nExisting policy\n');
  assert.throws(()=>f.run('install',['--with-global-rule','--apply']),/existing DSH global policy/);
  assert.equal(fs.existsSync(f.toml),false);
});

test('custom skills directory is remembered and cannot be silently relocated',t=>{
  const f=fixture(t),custom=path.join(f.temp,'alternate skills');
  f.run('install',['--skills-dir',custom,'--apply']);
  assert.ok(fs.existsSync(path.join(custom,'dsh-collaboration','SKILL.md')));
  assert.equal(f.run('install',['--apply']).changed,false);
  assert.throws(()=>f.run('install',['--skills-dir',path.join(f.temp,'different'),'--apply']),/differs/);
});

test('uninstall preview leaves installation intact; apply removes only owned material',t=>{
  const f=fixture(t);write(f.toml,'model = "original"\n');write(f.agents,'# Original\n');
  f.run('install',['--with-global-rule','--apply']);
  fs.appendFileSync(f.toml,'\n[mcp_servers.later]\ncommand = "keep"\n');
  fs.appendFileSync(f.agents,'\nKeep later instructions.\n');
  const userFile=path.join(path.dirname(f.skill),'my-notes.md');write(userFile,'retain');
  const runtime=path.join(f.home,'.codex-dsh-bridge','state','task.json');write(runtime,'{"retain":true}');
  const before=read(f.toml);assert.equal(f.run('uninstall').applied,false);assert.equal(read(f.toml),before);
  const result=f.run('uninstall',['--apply']);assert.equal(result.runtimeData,'preserved');
  assert.doesNotMatch(read(f.toml),/dsh_collaboration/);assert.match(read(f.toml),/mcp_servers\.later/);
  assert.match(read(f.agents),/Keep later instructions/);assert.doesNotMatch(read(f.agents),/codex-dsh-bridge:global/);
  assert.equal(fs.existsSync(f.skill),false);assert.equal(fs.existsSync(f.receipt),false);
  assert.equal(read(userFile),'retain');assert.equal(read(runtime),'{"retain":true}');
  assert.equal(f.run('uninstall',['--apply']).changed,false);
});

test('modified installed skill blocks update and uninstall without losing edits',t=>{
  const f=fixture(t);f.run('install',['--apply']);fs.appendFileSync(f.skill,'\nMy edit\n');
  const original=read(f.toml);
  for(const action of ['install','uninstall'])assert.throws(()=>f.run(action,['--apply']),/user changes/);
  assert.equal(read(f.toml),original);assert.match(read(f.skill),/My edit/);
});

test('missing configuration files are not re-created during uninstall',t=>{
  const f=fixture(t);f.run('install',['--with-global-rule','--apply']);
  fs.unlinkSync(f.toml);fs.unlinkSync(f.agents);
  f.run('uninstall',['--apply']);
  assert.equal(fs.existsSync(f.toml),false);assert.equal(fs.existsSync(f.agents),false);
});

test('malformed or unowned managed markers fail before writing anything',t=>{
  const f=fixture(t);write(f.toml,'# BEGIN codex-dsh-bridge\n');
  assert.throws(()=>f.run('install',['--apply']),/Malformed/);
  write(f.toml,'# BEGIN codex-dsh-bridge\n# END codex-dsh-bridge\n');
  assert.throws(()=>f.run('install',['--apply']),/without an installation receipt/);
  assert.equal(fs.existsSync(f.skill),false);
});

test('invalid options and bridge configuration fail before changing user files',t=>{
  const f=fixture(t);
  assert.throws(()=>f.run('install',['--bogus']),/Unknown option/);
  assert.throws(()=>f.run('install',['--skills-dir']),/requires a path/);
  write(f.config,'{}');assert.throws(()=>f.run('install',['--apply']),/executable/);
  assert.equal(fs.existsSync(f.codexHome),false);
});

test('uninstall with no receipt leaves an unrelated setup unchanged',t=>{
  const f=fixture(t);write(f.toml,'[mcp_servers.dsh_collaboration]\ncommand="external"\n');
  const text=read(f.toml);assert.equal(f.run('uninstall',['--apply']).changed,false);
  assert.equal(read(f.toml),text);
});
