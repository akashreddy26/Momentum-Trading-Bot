import { exposure, orderEdge, terminal, whole } from '../engine/machines.ts';
import type { Evidence, Snapshot, State } from '../engine/machines.ts';

// The offline broker supplies a versioned cumulative record, not a second fill
// stream. A live adapter must derive such a record from verified trades/history.
export function applyEvidence(s: State, e: Evidence): 'applied' | 'ignored' | 'conflict' {
  const o = s.orders.find(o => o.id === e.intentId);
  if (!o || !o.claimed || e.account !== s.config.account || e.instrument !== s.config.instrument ||
      !e.brokerId || (o.brokerId !== null && o.brokerId !== e.brokerId) ||
      s.orders.some(other => other !== o && other.brokerId === e.brokerId) ||
      e.side !== o.side || e.quantity !== o.quantity || !whole(e.revision, 1)) return 'conflict';
  if (e.revision < o.revision) return 'ignored';
  if (!['open', 'filled', 'rejected', 'cancelled'].includes(e.status) ||
      !whole(e.filled) || e.filled > o.quantity || !whole(e.notionalPaise) || !whole(e.feePaise) ||
      (e.filled === o.quantity) !== (e.status === 'filled') ||
      (e.filled === 0 ? e.notionalPaise !== 0 : e.notionalPaise === 0)) return 'conflict';
  const next = e.status === 'open' ? (e.filled > 0 ? 'PartiallyFilled' : 'Pending') :
    e.status === 'filled' ? 'Filled' : e.status === 'rejected' ? 'Rejected' : 'Cancelled';
  if (e.revision === o.revision) {
    return o.state === next && o.filled === e.filled && o.notionalPaise === e.notionalPaise &&
      o.feePaise === e.feePaise ? 'ignored' : 'conflict';
  }
  // Terminal changes need a separate live correction workflow. Never infer a
  // reopened remainder from a later, contradictory report in this slice.
  if (terminal(o) && (next !== o.state || e.filled !== o.filled ||
      e.notionalPaise !== o.notionalPaise || e.feePaise !== o.feePaise)) return 'conflict';
  if (e.filled < o.filled || e.notionalPaise < o.notionalPaise || e.feePaise < o.feePaise ||
      (e.filled === o.filled && e.notionalPaise !== o.notionalPaise)) return 'conflict';
  const delta = BigInt(e.filled - o.filled);
  const cost = BigInt(e.notionalPaise - o.notionalPaise);
  if ((o.side === 'buy' && cost > delta * BigInt(o.limitPaise)) ||
      (o.side === 'sell' && (cost < delta * BigInt(o.limitPaise) || delta > exposure(s).owned))) return 'conflict';
  const edge = e.status === 'open' ? (e.filled > 0 ? 'partial' : 'open') : e.status;
  if (!terminal(o)) o.state = orderEdge(o.state, edge);
  Object.assign(o, { brokerId: e.brokerId, revision: e.revision, filled: e.filled,
    notionalPaise: e.notionalPaise, feePaise: e.feePaise });
  if (terminal(o)) o.cancel = 'none';
  return 'applied';
}

export function reconcile(s: State, snap: Snapshot): boolean {
  if (snap.account !== s.config.account || snap.instrument !== s.config.instrument ||
      !snap.complete || snap.ownership !== 'exclusive' || !whole(snap.position)) return false;
  const candidate = structuredClone(s);
  const ids = new Set<string>();
  for (const entry of snap.orders) {
    if (ids.has(entry.intentId) || applyEvidence(candidate, entry) === 'conflict') return false;
    ids.add(entry.intentId);
  }
  if (candidate.orders.some(o => o.claimed && !ids.has(o.id)) ||
      exposure(candidate).owned !== BigInt(snap.position) ||
      exposure(candidate).sellReserved > exposure(candidate).owned ||
      candidate.orders.some(o => o.state === 'Submitting' || o.state === 'Unknown')) return false;
  s.orders = candidate.orders;
  return true;
}