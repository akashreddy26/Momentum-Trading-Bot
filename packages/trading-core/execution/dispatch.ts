import { exposure, net, orderEdge, sessionEdge, terminal, whole } from '../engine/machines.ts';
import type { Context, Evidence, Intent, Order, Snapshot, State } from '../engine/machines.ts';
import type { Ledger } from '../storage/ledger.ts';
import { applyEvidence, reconcile } from './reconcile.ts';

// This slice has no external I/O adapter: the only broker is simulated in memory.
export class ScriptedBroker {
  readonly placements: string[] = [];
  readonly cancellations: string[] = [];
  private placeScript: (o: Readonly<Order>) => Evidence | undefined;
  private cancelScript: (brokerId: string) => Evidence | undefined;

  constructor(place: (o: Readonly<Order>) => Evidence | undefined = () => undefined,
    cancel: (id: string) => Evidence | undefined = () => undefined) {
    this.placeScript = place;
    this.cancelScript = cancel;
  }

  place(o: Readonly<Order>) { this.placements.push(o.id); return this.placeScript(o); }
  cancel(id: string) { this.cancellations.push(id); return this.cancelScript(id); }
}

const fresh = (s: State) => s.context !== null && s.context.validUntilMs > s.now;
const invalidate = (o: Order) => {
  o.state = orderEdge(o.state, 'invalidate');
};
function closeEntries(s: State) {
  for (const o of s.orders) if (o.side === 'buy' && !terminal(o)) {
    if (o.state === 'Recorded') invalidate(o);
    else if (o.cancel === 'none') o.cancel = 'wanted';
  }
}

function stop(s: State, reason: string) {
  s.session = sessionEdge(s.session, 'stop');
  if (s.session !== 'Stopping') return;
  s.stopReason ??= reason;
  closeEntries(s);
}

function block(s: State, connection: 'Disconnected' | 'Reconciling') {
  s.session = sessionEdge(s.session, 'gap');
  s.context = null;
  s.connection = connection;
}

function risk(s: State) {
  const value = net(s);
  if (s.startedMs !== null && s.session !== 'Ended' && value !== null && s.halt === null &&
      value <= -BigInt(s.config.maxLossPaise)) {
    s.halt = { netPaise: value.toString(), at: s.now };
    stop(s, 'max-loss');
  }
}

function advance(s: State, now: number) {
  if (!whole(now) || now < s.now) throw new Error('Clock must be monotonic safe-integer milliseconds');
  s.now = now;
  if (!fresh(s)) s.session = sessionEdge(s.session, 'gap');
  if (!s.cutoff && now >= s.config.entryCutoffMs) {
    s.cutoff = true;
    closeEntries(s);
  }
  if (now >= s.config.flattenMs && s.startedMs !== null) stop(s, 'flatten-deadline');
  for (const o of s.orders) if (!terminal(o) && o.expiresMs <= now) {
    if (o.state === 'Recorded') invalidate(o);
    else if (o.cancel === 'none') o.cancel = 'wanted';
  }
}

function allowed(s: State, i: Intent, alreadyReserved: boolean) {
  const x = exposure(s);
  const quantity = BigInt(i.quantity);
  if (s.connection !== 'Connected' || i.expiresMs <= s.now || !fresh(s)) return false;
  if (i.side === 'sell') return (s.session === 'Stopping' || s.session === 'Active') &&
    x.sellReserved + (alreadyReserved ? 0n : quantity) <= x.owned;
  if (s.session !== 'Active' || s.cutoff || s.halt || net(s) === null ||
      s.orders.some(o => o.state === 'Submitting' || o.state === 'Unknown' || o.cancel === 'ambiguous')) return false;
  return x.owned + x.buyRemaining + (alreadyReserved ? 0n : quantity) <= BigInt(s.config.maxQuantity) &&
    x.buySpent + x.buyReserved + (alreadyReserved ? 0n : quantity * BigInt(i.limitPaise) + BigInt(i.feeReservePaise)) <=
    BigInt(s.config.capitalPaise);
}

export type Event =
  | { type: 'ready' | 'start' | 'tick' | 'disconnect' | 'reconnect' }
  | { type: 'recover' }
  | { type: 'stop'; reason: string }
  | { type: 'context'; value: Context }
  | { type: 'snapshot'; value: Snapshot }
  | { type: 'evidence'; value: Evidence }
  | { type: 'intent'; value: Intent }
  | { type: 'claim' | 'unknown' | 'cancelClaim' | 'cancelUnknown'; id: string };

export class Engine {
  readonly #writer: Ledger;
  readonly #broker: ScriptedBroker;
  readonly #clock: () => number;
  #closedToEffects = false;

  constructor(writer: Ledger, broker: ScriptedBroker, clock: () => number) {
    this.#writer = writer;
    this.#broker = broker;
    this.#clock = clock;
    this.#record({ type: 'recover' });
  }

  send(event: Exclude<Event, { id: string } | { type: 'recover' }>, beforeCommit?: () => void) {
    return this.#record(event, beforeCommit);
  }

  #record(event: Event, beforeCommit?: () => void): string {
    if (this.#closedToEffects) throw new Error('Writer fault; reopen and reconcile');
    const at = this.#clock();
    try {
      return this.#writer.record({ at, event: event.type, input: event }, s => {
        advance(s, at);
        const result = this.#reduce(s, event);
        risk(s);
        return result;
      }, beforeCommit);
    } catch (error) {
      this.#closedToEffects = true;
      throw error;
    }
  }

  #reduce(s: State, e: Event): string {
    switch (e.type) {
      case 'recover':
        block(s, 'Reconciling');
        if (s.startedMs !== null && s.session !== 'Ended') {
          s.session = sessionEdge('Initializing', 'restore');
          stop(s, 'restart');
        }
        for (const o of s.orders) {
          o.state = orderEdge(o.state, 'unknown');
          if (o.cancel === 'claimed') o.cancel = 'ambiguous';
        }
        return 'recovery-required';
      case 'ready':
        if (s.session !== 'Initializing' || s.connection !== 'Connected' || s.orders.length) return 'preflight-blocked';
        s.session = sessionEdge(s.session, 'ready'); return 'ready';
      case 'start':
        if (s.session !== 'Ready' || s.connection !== 'Connected' || s.cutoff ||
            s.config.entryCutoffMs - s.now <= 600_000) return 'start-blocked';
        s.startedMs = s.now;
        s.session = sessionEdge(s.session, 'start'); return 'started';
      case 'context':
        if (s.connection !== 'Connected' || !whole(e.value.validUntilMs, s.now + 1) ||
            !whole(e.value.bidPaise, 1) || !whole(e.value.closeFeePaise)) return 'context-blocked';
        s.context = e.value;
        // Fall through semantically to the same warm-up check as a timer.
        return this.#reduce(s, { type: 'tick' });
      case 'tick':
        if (s.session === 'Warming' && s.startedMs !== null && s.now - s.startedMs >= 600_000 &&
            !s.cutoff && s.connection === 'Connected' && fresh(s)) {
          s.session = sessionEdge(s.session, 'context'); return 'active';
        }
        return 'tick';
      case 'stop': stop(s, e.reason); return 'stop-requested';
      case 'disconnect':
        block(s, 'Disconnected');
        for (const o of s.orders) {
          o.state = orderEdge(o.state, 'unknown');
          if (o.cancel === 'claimed') o.cancel = 'ambiguous';
        }
        return 'disconnected';
      case 'reconnect': block(s, 'Reconciling'); return 'reconciling';
      case 'snapshot': {
        if (s.connection === 'Disconnected') return 'reconnect-required';
        if (!reconcile(s, e.value)) { block(s, 'Reconciling'); return 'snapshot-inconclusive'; }
        s.connection = 'Connected';
        risk(s);
        const currentProof = s.orders.every(o => !o.claimed ||
          e.value.orders.some(record => record.intentId === o.id && record.revision === o.revision));
        if (s.session === 'Stopping' && currentProof && exposure(s).owned === 0n && s.orders.every(terminal)) {
          s.session = sessionEdge(s.session, 'flat'); return 'flat-verified';
        }
        return 'reconciled';
      }
      case 'evidence': {
        const result = applyEvidence(s, e.value);
        if (result === 'conflict') {
          s.session = sessionEdge(s.session, 'contradiction');
          if (s.session === 'Stopping') s.stopReason ??= 'conflicting-broker-evidence';
          block(s, 'Reconciling');
        }
        return result;
      }
      case 'intent': {
        const i = e.value;
        if (!i.id || !['buy', 'sell'].includes(i.side) || !whole(i.quantity, 1) || i.quantity % s.config.lot ||
            !whole(i.limitPaise, 1) || !whole(i.feeReservePaise) || !whole(i.expiresMs) ||
            s.orders.some(o => o.id === i.id) || !allowed(s, i, false)) return 'intent-blocked';
        s.orders.push({ ...i, state: 'Recorded', claimed: false, cancel: 'none', brokerId: null,
          revision: 0, filled: 0, notionalPaise: 0, feePaise: 0 });
        return 'recorded';
      }
      case 'claim': {
        const o = s.orders.find(o => o.id === e.id);
        if (!o || o.claimed || o.state !== 'Recorded') return 'claim-blocked';
        if (!allowed(s, o, true)) { invalidate(o); return 'invalidated'; }
        o.state = orderEdge(o.state, 'claim'); o.claimed = true; return 'claimed';
      }
      case 'unknown': {
        const o = s.orders.find(o => o.id === e.id);
        if (o?.state !== 'Submitting') return 'ignored';
        o.state = orderEdge(o.state, 'unknown'); block(s, 'Reconciling'); return 'unknown';
      }
      case 'cancelClaim': {
        const o = s.orders.find(o => o.id === e.id);
        if (!o?.brokerId || o.cancel !== 'wanted' || s.connection !== 'Connected' ||
            !['Pending', 'PartiallyFilled'].includes(o.state)) return 'cancel-blocked';
        o.cancel = 'claimed'; return 'cancel-claimed';
      }
      case 'cancelUnknown': {
        const o = s.orders.find(o => o.id === e.id);
        if (o?.cancel !== 'claimed' || terminal(o)) return 'ignored';
        o.cancel = 'ambiguous'; block(s, 'Reconciling'); return 'cancel-ambiguous';
      }
    }
  }

  release(id: string, afterClaim?: () => void) {
    if (this.#record({ type: 'claim', id }) !== 'claimed') return false;
    afterClaim?.(); // crash injection point; normal execution has no await here
    const o = this.#writer.read().orders.find(order => order.id === id);
    if (!o || o.state !== 'Submitting') return false;
    let answer: Evidence | undefined;
    try { answer = this.#broker.place(o); }
    catch { this.#record({ type: 'unknown', id }); return true; }
    if (answer?.intentId === id) {
      const result = this.#record({ type: 'evidence', value: answer });
      if (result === 'conflict') this.#record({ type: 'unknown', id });
    } else this.#record({ type: 'unknown', id });
    return true;
  }

  releaseCancel(id: string, afterClaim?: () => void) {
    if (this.#record({ type: 'cancelClaim', id }) !== 'cancel-claimed') return false;
    afterClaim?.();
    const found = this.#writer.read().orders.find(order => order.id === id);
    if (!found?.brokerId || found.cancel !== 'claimed') return false;
    let answer: Evidence | undefined;
    try { answer = this.#broker.cancel(found.brokerId); } catch { /* ambiguous */ }
    if (answer?.intentId === id) this.#record({ type: 'evidence', value: answer });
    this.#record({ type: 'cancelUnknown', id });
    return true;
  }
}