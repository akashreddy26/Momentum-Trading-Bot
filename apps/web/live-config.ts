import { isIPv4 } from 'node:net';
import type { Policy } from '@tommy/trading-core/engine/policy';
export const indices = {
  NIFTY: { symbol: 'NIFTY 50', exchange: 'NSE', derivatives: 'NFO' },
  BANKNIFTY: { symbol: 'NIFTY BANK', exchange: 'NSE', derivatives: 'NFO' },
  SENSEX: { symbol: 'SENSEX', exchange: 'BSE', derivatives: 'BFO' }
} as const;
export type Index = keyof typeof indices;
export const tradingDay = (ms: number) => new Date(ms + 19800000).toISOString().slice(0, 10);
export const ist = (day: string, clock: string) => Date.parse(day + 'T' + clock + ':00+05:30');
export function liveConfig(input: unknown, policy: Readonly<Policy>) {
  if (!input || typeof input !== 'object')
    throw Error('Prod requires live settings');
  const v = input as Record<string, unknown>;
  const keys = ['tradingDate', 'tradingDates', 'registeredIPv4', 'entryCutoffIST', 'flattenIST', 'brokerDeadlineIST', 'lotsPerEntry', 'maxPendingINR',
    'maxSpreadBps', 'confirmMs', 'maxSignalAgeMs', 'cooldownMs', 'exitCostReserveINR'];
  if (Object.keys(v).some(k => !keys.includes(k)))
    throw Error('Unknown live configuration field');
  const integer = (name: string, max: number) => {
    const n = v[name];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > max)
      throw Error('Invalid live setting ' + name);
    return n;
  };
  const money = (name: string) => {
    const s = v[name];
    if (typeof s !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(s))
      throw Error('Invalid INR setting ' + name);
    const [units, decimal = ''] = s.split('.');
    const amount = Number(units) * 100 + Number(decimal.padEnd(2, '0'));
    if (!amount || amount > policy.capitalPaise)
      throw Error('Out-of-range ' + name);
    return amount;
  };
  const time = (name: string) => {
    const s = v[name];
    if (typeof s !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s))
      throw Error('Invalid IST time ' + name);
    return s;
  };
  if ('tradingDate' in v && 'tradingDates' in v)
    throw Error('Use only live.tradingDate when migrating a date list');
  // Keep previously approved days intact when loading an existing deployment.
  const dates = 'tradingDate' in v ? [v.tradingDate] : v.tradingDates;
  if (!Array.isArray(dates) || !dates.length || !dates.every(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
    Number.isFinite(ist(d, '12:00')) && tradingDay(ist(d, '12:00')) === d))
    throw Error('Set live.tradingDate to your session day in YYYY-MM-DD format');
  if (typeof v.registeredIPv4 !== 'string' || !isIPv4(v.registeredIPv4))
    throw Error('Configure the IPv4 registered with Zerodha');
  const entry = time('entryCutoffIST'), flatten = time('flattenIST'), deadline = time('brokerDeadlineIST');
  if (entry <= '09:25' || entry >= flatten || flatten > '15:15' || ist(dates[0], deadline) - ist(dates[0], flatten) < 300000)
    throw Error('Invalid entry, flatten or broker deadline');
  const confirmMs = integer('confirmMs', 10000), maxSignalAgeMs = integer('maxSignalAgeMs', 30000);
  if (confirmMs >= maxSignalAgeMs)
    throw Error('Confirmation must fit within signal age');
  return { dates: dates as string[], registeredIPv4: v.registeredIPv4, entry, flatten, deadline,
    lots: integer('lotsPerEntry', 100), pendingPaise: money('maxPendingINR'), costReserve: money('exitCostReserveINR'),
    spreadBps: integer('maxSpreadBps', 500), confirmMs, maxSignalAgeMs, cooldownMs: integer('cooldownMs', 86400000) };
}
export type LiveSettings = ReturnType<typeof liveConfig>;
