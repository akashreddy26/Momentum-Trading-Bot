import { login } from '@tommy/kite/login';
import { credentials } from '@tommy/kite/session';
import { sdkTicker } from '@tommy/kite/stream';
import { loadFile } from './config.ts';
import { parseConfig } from './services.ts';
async function run() {
  const [action, ...args] = process.argv.slice(2);
  const paths = args.filter(s => !s.startsWith('--'));
  if (paths.length > 1 || args.some(s => s.startsWith('--') && (action !== 'login' || s !== '--url')))
    throw Error('Invalid arguments');
  const raw = loadFile(paths[0]);
  const config = parseConfig(raw);
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0')
    throw Error('Kite requires certificate-verified TLS');
  if (action === 'login') {
    await login(args.includes('--url'));
    return;
  }
  const indexToken = config.feed.source === 'kite' ? config.feed.indexToken : raw.indexToken;
  if (action !== 'feed' || !Number.isSafeInteger(indexToken) || indexToken <= 0)
    throw Error('The Kite feed check requires a positive indexToken');
  const c = credentials();
  const sub = sdkTicker(c.key, c.access, [indexToken]).subscribe({ next: e => console.log(e.kind, e.kind === 'ticks' ? e.ticks.length : ''),
    error: () => { console.error('Feed failed'); process.exitCode = 1; } });
  process.once('SIGINT', () => sub.unsubscribe());
}
run().catch(() => { console.error('Kite command failed. Check the file, credentials and login token.'); process.exitCode = 1; });
