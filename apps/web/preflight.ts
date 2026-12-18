import { LiveKite } from '@tommy/kite/live';
import { loadFile } from './config.ts';
import { parseConfig } from './services.ts';
import { indices } from './live-config.ts';
async function main() {
  const args = process.argv.slice(2), paths = args.filter(s => !s.startsWith('--'));
  if (paths.length > 1 || args.some(s => s.startsWith('--') && s !== '--config-only'))
    throw Error('Usage: kite:preflight -- [config.json] [--config-only]');
  const config = parseConfig(loadFile(paths[0]));
  if (args.includes('--config-only')) {
    console.log(JSON.stringify(config.policy));
    return;
  }
  if (config.mode !== 'prod')
    throw Error('Read-only live preflight requires a Prod configuration');
  const broker = new LiveKite(config.policy.ackTimeoutMs);
  try {
    await broker.authorize(indices[config.index], config.live.registeredIPv4);
    await broker.reconcile([]);
    if ((await broker.available()).available < config.policy.capitalPaise)
      throw Error();
  } catch {
    throw Error('Preflight failed. Check identity, egress, permissions, funds and open broker inventory.');
  }
  console.log('Account, registered egress comparison, funds and flat inventory checks passed.');
}
main().catch(e => { console.error(e instanceof SyntaxError ? 'Invalid JSON' : e.message); process.exitCode = 1; });
