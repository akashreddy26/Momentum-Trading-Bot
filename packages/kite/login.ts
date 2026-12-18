import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { KiteConnect } from 'kiteconnect';

function env(name: string) {
  const value = process.env[name]?.trim(); if (!value) throw Error(`Missing ${name}`); return value;
}
export async function login(showUrl = false) {
  const key = env('KITE_API_KEY'), user = env('KITE_USER_ID'), dir = env('TOMMY_STATE_DIR');
  if (!isAbsolute(dir)) throw Error('TOMMY_STATE_DIR must be absolute');
  const file = join(dir,'kite-session.json');
  if (showUrl) {console.log(new KiteConnect({api_key:key}).getLoginURL());return;}
    const request = readFileSync(0,'utf8').trim(); if (!request) throw Error('Request token required on stdin');
    const api = new KiteConnect({api_key:key,timeout:15000});
    const data = await api.generateSession(request,env('KITE_API_SECRET'));
    if (data?.user_id !== user || data.api_key !== key || !data.access_token) throw Error('Unexpected Kite account/session');
    const tmp = `${file}.${randomUUID()}`;
    writeFileSync(tmp,JSON.stringify({key,user,access:data.access_token}),{mode:0o600,flag:'wx'}); renameSync(tmp,file);
    console.log('Authenticated; token saved privately. No orders enabled.'); return;
}
