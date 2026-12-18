import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const cli = fileURLToPath(new URL('../apps/web/preflight.ts', import.meta.url));
const example = fileURLToPath(new URL('../deploy/config.example.json', import.meta.url));
function check(path: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {encoding:'utf8', env:{...process.env,
    TOMMY_CONFIG:path,KITE_API_KEY:'',KITE_USER_ID:'',TOMMY_STATE_DIR:''}});
}
test('CFG1 startup reads environment path without credentials; explicit path takes precedence',()=>{
  for(const r of [check(example,'--config-only'),check(example+'.absent',example,'--config-only')]) {
    assert.equal(r.status,0,r.stderr); assert.equal(JSON.parse(r.stdout).capitalPaise,2500000);
  }
});
test('CFG2 missing JSON fails before account access; unsupported flags cannot enable orders',()=>{
  const r=check(example+'.absent'); assert.equal(r.status,1); assert.match(r.stderr,/ENOENT/);
  const bad=check(example,'--live'); assert.equal(bad.status,1); assert.match(bad.stderr,/Usage:/);
});

test('Kite login and preflight read one private file without shell exports or secret output',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tommy-private-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const raw=JSON.parse(readFileSync(example,'utf8'));
  Object.assign(raw.env,{TOMMY_STATE_DIR:dir,KITE_API_KEY:'exampleKey',KITE_API_SECRET:'fixturePrivateSecret',
    KITE_USER_ID:'EXAMPLE',TOMMY_OPERATOR_TOKEN:'fixturePrivateOperatorToken'});
  const path=join(dir,'config.json');
  writeFileSync(path,JSON.stringify(raw),{mode:0o600});
  const login=fileURLToPath(new URL('../apps/web/kite-cli.ts',import.meta.url));
  const url=spawnSync(process.execPath,[login,'login',path,'--url'],{encoding:'utf8',env:{...process.env,KITE_API_KEY:'other'}});
  assert.equal(url.status,0,url.stderr);assert.match(url.stdout,/api_key=exampleKey/);
  const result=check(path,'--config-only');assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(url.stdout+result.stdout,/fixturePrivate/);
  raw.env.NODE_TLS_REJECT_UNAUTHORIZED='0';writeFileSync(path,JSON.stringify(raw));
  assert.notEqual(check(path,'--config-only').status,0);
});
