import {readFileSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
export function credentials(){
  const dir=process.env.TOMMY_STATE_DIR,key=process.env.KITE_API_KEY,user=process.env.KITE_USER_ID;
  if(!dir||!isAbsolute(dir)||!key||!user)throw Error('Configure TOMMY_STATE_DIR, KITE_API_KEY and KITE_USER_ID');
  const s=JSON.parse(readFileSync(join(dir,'kite-session.json'),'utf8'));
  if(s.user!==user||s.key!==key||typeof s.access!=='string'||!s.access)throw Error('Kite account/session mismatch');
  return {key,user,access:s.access as string};
}