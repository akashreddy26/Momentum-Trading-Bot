export interface Policy {
  capitalPaise: number; maxLossPaise: number; ackTimeoutMs: number; entryTimeoutMs: number;
  maxHoldMs: number; profitTargetBps: number; hardStopBps: number; targetConfirmMs: number;
}
export function readPolicy(value: unknown): Readonly<Policy> {
  if (!value || typeof value !== 'object') throw Error('Expected session configuration');
  const v = value as Record<string,unknown>;
  const keys = ['version','maxCapitalINR','maxSessionLossINR','ackTimeoutMs','entryTimeoutMs','maxHoldMs','profitTargetBps','hardStopBps','targetConfirmMs'];
  if (v.version !== 1 || Object.keys(v).some(k => !keys.includes(k))) throw Error('Invalid session policy schema');
  function money(key: string) {
    const raw = v[key]; if (typeof raw !== 'string' || !/^\d{1,12}(?:\.\d{1,2})?$/.test(raw)) throw Error(`Invalid ${key}: use decimal INR string`);
    const [whole, frac=''] = raw.split('.'); const n = Number(whole)*100 + Number(frac.padEnd(2,'0')); if (!n) throw Error(`Zero ${key}`); return n;
  }
  function integer(key: string, max: number) {
    const n = v[key]; if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1 || n > max) throw Error(`Invalid ${key}`); return n;
  }
  const p = {capitalPaise:money('maxCapitalINR'),maxLossPaise:money('maxSessionLossINR'),ackTimeoutMs:integer('ackTimeoutMs',60000),
    entryTimeoutMs:integer('entryTimeoutMs',86400000),maxHoldMs:integer('maxHoldMs',86400000),profitTargetBps:integer('profitTargetBps',10000),
    hardStopBps:integer('hardStopBps',9999),targetConfirmMs:integer('targetConfirmMs',86400000)};
  if (p.maxLossPaise>p.capitalPaise || p.ackTimeoutMs>=p.entryTimeoutMs || p.targetConfirmMs>=p.maxHoldMs) throw Error('Inconsistent session limits');
  return Object.freeze(p);
}

// Fresh bid observations only. Caller persists targetSince; clear it on gaps or below-target quotes.
export function evaluateHolding(p: Readonly<Policy>, h: { firstFillMs:number; now:number; units:number; entryNotionalPaise:bigint;
  bidPaise:number|null; sessionNetPaise:bigint|null; targetSince:number|null; stop:boolean; flatten:boolean }) {
  if (![h.firstFillMs,h.now,h.units].every(Number.isSafeInteger) || h.firstFillMs<0 || h.now<h.firstFillMs || h.units<1 || h.entryNotionalPaise<=0n ||
    (h.bidPaise!==null && (!Number.isSafeInteger(h.bidPaise)||h.bidPaise<=0)) ||
    (h.targetSince!==null && (!Number.isSafeInteger(h.targetSince)||h.targetSince<h.firstFillMs||h.targetSince>h.now))) throw Error('Invalid verified holding');
  const done = (reason:string) => ({reason,targetSince:null});
  if (h.stop) return done('operator-stop');
  if (h.sessionNetPaise!==null && h.sessionNetPaise<=-BigInt(p.maxLossPaise)) return done('session-loss');
  if (h.flatten) return done('flatten-deadline');
  if (h.now-h.firstFillMs>=p.maxHoldMs) return done('max-hold');
  if (h.bidPaise===null) return done('await-fresh-bid');
  const move = (BigInt(h.bidPaise)*BigInt(h.units)-h.entryNotionalPaise)*10000n;
  if (move<=-h.entryNotionalPaise*BigInt(p.hardStopBps)) return done('hard-stop');
  if (move<h.entryNotionalPaise*BigInt(p.profitTargetBps)) return done('hold');
  const since = h.targetSince??h.now;
  return h.now-since>=p.targetConfirmMs ? done('profit-target') : {reason:'confirm-target',targetSince:since};
}