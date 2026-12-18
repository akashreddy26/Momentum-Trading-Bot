import { KiteConnect } from 'kiteconnect';
import { credentials } from './session.ts';
import { sdkTicker } from './stream.ts';
import { indexSource } from './data.ts';

export async function kiteSource(index: string, token: number, timeout: number) {
  const {key, access, user} = credentials();
  const client = new KiteConnect({api_key: key, access_token: access, timeout});
  const profile = await client.getProfile();
  if (profile.user_id !== user) throw Error('Kite account mismatch');
  return indexSource(sdkTicker(key, access, [token]), index, token);
}
