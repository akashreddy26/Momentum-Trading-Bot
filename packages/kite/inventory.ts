import type { Order, Trade, Position } from 'kiteconnect';
import type { Limit } from '@tommy/contracts';
export type Contract = Pick<Limit, 'symbol' | 'exchange' | 'tickPaise' | 'lot'> & {
  token: number;
  strike: number;
  right: 'CALL' | 'PUT';
  expiry: string;
};
export type LiveOrder = Limit & {
  token: number;
  at: number;
  id: string | null;
  status: string;
  filled: number;
  notional: number;
  fees: number;
  firstFill: number | null;
  cancelRequested: boolean;
};
export const terminalOrder = (status: string) => ['COMPLETE', 'CANCELLED', 'REJECTED'].includes(status);
function verify(ok: unknown): asserts ok { if (!ok)
  throw Error('Broker reconciliation incomplete or inconsistent'); }
export async function inventory(local: readonly LiveOrder[], book: readonly Order[], trades: readonly Trade[], positions: readonly Position[], history: (id: string) => Promise<Order[]>, charges: (o: LiveOrder, quantity: number, notional: number) => Promise<number>) {
  verify(Array.isArray(book) && Array.isArray(trades) && Array.isArray(positions));
  const holdings = new Map<number, number>();
  const known = new Set<string>();
  const verified: LiveOrder[] = [];
  let cash = 0;
  for (const saved of local) {
    const matches = book.filter(b => b.tag === saved.tag || (saved.id !== null && b.order_id === saved.id));
    verify(matches.length === 1);
    const b = matches[0]!;
    const same = (row: Order) => row.order_id === b.order_id && row.tag === saved.tag &&
      row.instrument_token === saved.token && row.tradingsymbol === saved.symbol && row.exchange === saved.exchange &&
      row.quantity === saved.units && row.transaction_type === saved.side && row.product === 'MIS' &&
      row.order_type === 'LIMIT' && row.variety === 'regular' && Math.round(row.price * 100) === saved.limitPaise;
    verify(same(b) && /^\d+$/.test(b.order_id) && (!saved.id || b.order_id === saved.id) && !known.has(b.order_id));
    verify(['COMPLETE', 'CANCELLED', 'REJECTED', 'OPEN', 'OPEN PENDING', 'VALIDATION PENDING', 'PUT ORDER REQ RECEIVED', 'CANCEL PENDING', 'MODIFY PENDING'].includes(b.status));
    verify(!terminalOrder(saved.status) || saved.status === b.status);
    const updated = { ...saved, id: b.order_id, status: b.status };
    if (saved.status !== b.status || saved.filled !== b.filled_quantity) {
      const last = (await history(b.order_id)).at(-1);
      verify(last && same(last) && last.status === b.status && last.filled_quantity === b.filled_quantity);
    }
    const seen = new Set<string>();
    let filled = 0, notional = 0, firstFill: number | null = null;
    for (const t of trades.filter(t => t.order_id === b.order_id)) {
      verify(t.trade_id && !seen.has(t.trade_id) && t.instrument_token === saved.token && t.exchange === saved.exchange &&
        t.tradingsymbol === saved.symbol && t.product === 'MIS' && t.transaction_type === saved.side);
      seen.add(t.trade_id);
      const px = Math.round(t.average_price * 100), at = new Date(t.fill_timestamp).getTime();
      verify(Number.isSafeInteger(t.quantity) && t.quantity > 0 && Number.isSafeInteger(px) && px > 0 && Number.isFinite(at) &&
        at >= Math.floor(saved.at / 1000) * 1000 && at <= Date.now() + 1000 &&
        (saved.side === 'BUY' ? px <= saved.limitPaise : px >= saved.limitPaise));
      filled += t.quantity;
      notional += px * t.quantity;
      firstFill = firstFill === null ? at : Math.min(firstFill, at);
    }
    verify(filled === b.filled_quantity && filled >= saved.filled && filled <= saved.units && Number.isSafeInteger(notional) &&
      notional >= saved.notional && (filled !== saved.filled || notional === saved.notional) &&
      (b.status !== 'COMPLETE' || filled === saved.units));
    const fees = filled !== saved.filled ? await charges(updated, filled, notional) : saved.fees;
    verify(Number.isSafeInteger(fees) && fees >= 0);
    Object.assign(updated, { filled, notional, fees, firstFill });
    verified.push(updated);
    known.add(b.order_id);
    const sign = saved.side === 'BUY' ? 1 : -1;
    const units = (holdings.get(saved.token) ?? 0) + sign * filled;
    verify(units >= 0);
    holdings.set(saved.token, units);
    cash -= sign * notional + fees;
  }
  verify(book.every(b => known.has(b.order_id) || terminalOrder(b.status)));
  const firstClaim = local[0]?.at;
  if (firstClaim !== undefined)
    verify(trades.every(t => known.has(t.order_id) ||
      new Date(t.fill_timestamp).getTime() < Math.floor(firstClaim / 1000) * 1000 ||
      !local.some(o => o.exchange === t.exchange && o.token === t.instrument_token)));
  const seenPositions = new Set<number>();
  for (const p of positions) {
    if (p.quantity === 0 && !holdings.get(p.instrument_token))
      continue;
    verify(p.product === 'MIS' && !seenPositions.has(p.instrument_token) && holdings.get(p.instrument_token) === p.quantity &&
      local.some(o => o.token === p.instrument_token && o.exchange === p.exchange && o.symbol === p.tradingsymbol));
    seenPositions.add(p.instrument_token);
  }
  verify([...holdings].every(([token, n]) => !n || seenPositions.has(token)) && Number.isSafeInteger(cash));
  return { orders: verified, holdings, cash };
}
