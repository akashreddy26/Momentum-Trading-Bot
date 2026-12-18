import { readPolicy } from '@tommy/trading-core/engine/policy';
import { csvClient } from '@tommy/dev-source/client';
import { kiteSource } from '@tommy/kite/source';
import type { MarketSource } from '@tommy/contracts';
import { ObservationSession, DevIntentLog } from './session.ts';
import { indices, liveConfig, type Index } from './live-config.ts';
import { liveServices } from './live-session.ts';

export function parseConfig(input: unknown) {
  if (!input || typeof input !== 'object') throw Error('Expected an application config');
  const {mode, index, source: legacySource, indexToken, policy} = input as Record<string, unknown>;
  if ((mode !== 'dev' && mode !== 'prod') || typeof index !== 'string' || !index.trim()) {
    throw Error('Invalid environment or index');
  }
  function feedConfig() {
    const source = legacySource === undefined ? (mode === 'prod' ? 'kite' : 'csv') : legacySource;
    if (mode === 'dev' && source === 'csv') return {source} as const;
    if (source === 'kite' && typeof indexToken === 'number' && Number.isSafeInteger(indexToken) && indexToken > 0) {
      return {source, indexToken} as const;
    }
    throw Error('Dev accepts CSV or Kite. Prod requires Kite. Kite requires a positive indexToken.');
  }
  const feed = feedConfig(), checked = readPolicy(policy);
  if (mode === 'prod') {
    if (feed.source !== 'kite' || !Object.hasOwn(indices,index)) throw Error('Invalid Prod index');
    return {mode,index:index as Index,feed,policy:checked,live:liveConfig((input as Record<string,unknown>).live,checked)} as const;
  }
  return {mode, index, feed, policy:checked} as const;
}

interface FeedProviders {
  live?: typeof liveServices;
  csv(): MarketSource;
  kite(index: string, token: number, timeout: number): Promise<MarketSource>;
}

export async function createServices(config: ReturnType<typeof parseConfig>, secret: string,
  providers: FeedProviders = {csv: csvClient, kite: kiteSource}, reload?:()=>ReturnType<typeof parseConfig>) {
  const {mode, index, policy, feed} = config;
  if (config.mode==='prod') {
    if(secret.length<24)throw Error('Configure TOMMY_OPERATOR_TOKEN (at least 24 characters)');
    const next = () => {
      const c=reload ? reload() : config;
      if(c.mode!=='prod' || c.policy.ackTimeoutMs!==policy.ackTimeoutMs)throw Error('Restart service for runtime or broker timeout changes');
      return {index:c.index,token:c.feed.indexToken,policy:c.policy,live:c.live};
    };
    return (providers.live ?? liveServices)(next(),reload ? next : undefined);
  }
  const intentLog = new DevIntentLog();
  let source: MarketSource | undefined;
  let reason = '';
  if (secret.length < 24) {
    reason = 'Configure TOMMY_OPERATOR_TOKEN (at least 24 characters)';
  } else {
    try {
      source = feed.source === 'csv' ? providers.csv() : await providers.kite(index, feed.indexToken, policy.ackTimeoutMs);
    } catch {
      reason = 'Market data source initialization failed. Verify source configuration and account.';
    }
  }
  const session = new ObservationSession(source, index, policy.capitalPaise, intentLog);
  return {
    start: (_confirmation?:string) => {session.start();return true;},
    stop: () => session.stop(),
    shutdown: async () => session.stop(),
    status: () => ({
      ...session.view.value, index, mode, source: feed.source, enabled: !!source, reason,
      ordersEnabled: false, orderStatus: 'Disabled in Dev',
      capitalPaise: policy.capitalPaise, maxLossPaise: policy.maxLossPaise
    })
  };
}
