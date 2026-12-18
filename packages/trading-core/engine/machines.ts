import { createMachine, transition } from 'xstate';

export const orderStates = ['Recorded', 'Submitting', 'Unknown', 'Pending', 'PartiallyFilled', 'Filled', 'Rejected', 'Cancelled'] as const;
export type OrderState = typeof orderStates[number];
type OrderEdge = 'claim' | 'invalidate' | 'unknown' | 'open' | 'partial' | 'filled' | 'rejected' | 'cancelled';
const working = { open: 'Pending', partial: 'PartiallyFilled', filled: 'Filled', rejected: 'Rejected', cancelled: 'Cancelled' } as const;
const orderMachine = createMachine({
  types: {} as { events: { type: OrderEdge } },
  initial: 'Recorded',
  states: {
    Recorded: { on: { claim: 'Submitting', invalidate: 'Cancelled' } },
    Submitting: { on: { ...working, unknown: 'Unknown' } },
    Unknown: { on: working },
    Pending: { on: working },
    PartiallyFilled: { on: { partial: 'PartiallyFilled', filled: 'Filled', rejected: 'Rejected', cancelled: 'Cancelled' } },
    Filled: {}, Rejected: {}, Cancelled: {},
  },
});

export function orderEdge(value: OrderState, type: OrderEdge): OrderState {
  return transition(orderMachine, orderMachine.resolveState({ value }), { type })[0].value as OrderState;
}

export type SessionState = 'Initializing' | 'Ready' | 'Warming' | 'Active' | 'Stopping' | 'Ended';
type SessionEdge = 'ready' | 'restore' | 'start' | 'context' | 'gap' | 'stop' | 'flat' | 'contradiction';
const sessionMachine = createMachine({
  types: {} as { events: { type: SessionEdge } },
  initial: 'Initializing',
  states: {
    Initializing: { on: { ready: 'Ready', restore: 'Stopping', stop: 'Stopping' } },
    Ready: { on: { start: 'Warming', stop: 'Stopping' } },
    Warming: { on: { context: 'Active', stop: 'Stopping' } },
    Active: { on: { gap: 'Warming', stop: 'Stopping' } },
    Stopping: { on: { flat: 'Ended' } },
    Ended: { on: { contradiction: 'Stopping' } },
  },
});

export function sessionEdge(value: SessionState, type: SessionEdge): SessionState {
  return transition(sessionMachine, sessionMachine.resolveState({ value }), { type })[0].value as SessionState;
}

export interface Config {
  readonly mode: 'dev' | 'prod';
  readonly account: string;
  readonly instrument: string;
  readonly lot: number;
  readonly maxQuantity: number;
  readonly capitalPaise: number;
  readonly maxLossPaise: number;
  readonly entryCutoffMs: number;
  readonly flattenMs: number;
}

export interface Intent {
  readonly id: string;
  readonly side: 'buy' | 'sell';
  readonly quantity: number;
  readonly limitPaise: number;
  readonly feeReservePaise: number;
  readonly expiresMs: number;
}

export type Cancel = 'none' | 'wanted' | 'claimed' | 'ambiguous';
export interface Order extends Intent {
  state: OrderState;
  claimed: boolean;
  cancel: Cancel;
  brokerId: string | null;
  revision: number;
  filled: number;
  notionalPaise: number;
  feePaise: number;
}

export interface Evidence {
  account: string;
  instrument: string;
  intentId: string;
  brokerId: string;
  side: Intent['side'];
  quantity: number;
  revision: number;
  status: 'open' | 'filled' | 'rejected' | 'cancelled';
  filled: number;
  notionalPaise: number;
  feePaise: number;
}

export interface Snapshot {
  account: string;
  instrument: string;
  complete: boolean;
  ownership: 'exclusive' | 'ambiguous';
  position: number;
  orders: Evidence[];
}

export type Context = { validUntilMs: number; bidPaise: number; closeFeePaise: number };
export interface State {
  config: Config;
  session: SessionState;
  connection: 'Connecting' | 'Connected' | 'Disconnected' | 'Reconciling';
  startedMs: number | null;
  halt: { at: number; netPaise: string } | null;
  stopReason: string | null;
  cutoff: boolean;
  context: Context | null;
  now: number;
  orders: Order[];
}

export const whole = (n: number, min = 0) => Number.isSafeInteger(n) && n >= min;
export const terminal = (o: Order) => o.state === 'Filled' || o.state === 'Rejected' || o.state === 'Cancelled';
const money = BigInt;

export function exposure(s: State) {
  let owned = 0n, cash = 0n, buyReserved = 0n, buySpent = 0n, buyRemaining = 0n, sellReserved = 0n;
  for (const o of s.orders) {
    const filled = money(o.filled);
    const remainder = terminal(o) ? 0n : money(o.quantity) - filled;
    cash -= money(o.feePaise);
    if (o.side === 'buy') {
      owned += filled;
      cash -= money(o.notionalPaise);
      buySpent += money(o.notionalPaise) + money(o.feePaise);
      buyRemaining += remainder;
      if (!terminal(o)) buyReserved += remainder * money(o.limitPaise) + money(Math.max(0, o.feeReservePaise - o.feePaise));
    } else {
      owned -= filled;
      cash += money(o.notionalPaise);
      sellReserved += remainder;
    }
  }
  return { owned, cash, buyReserved, buySpent, buyRemaining, sellReserved };
}

export function net(s: State): bigint | null {
  const { owned, cash } = exposure(s);
  if (s.connection !== 'Connected' || owned < 0n) return null;
  if (owned === 0n) return cash;
  if (!s.context || s.context.validUntilMs <= s.now) return null;
  return cash + owned * money(s.context.bidPaise) - money(s.context.closeFeePaise);
}

export function validateConfig(c: Config) {
  if (!['dev', 'prod'].includes(c.mode) || !c.account || !c.instrument ||
      !whole(c.lot, 1) || !whole(c.maxQuantity, c.lot) || c.maxQuantity % c.lot !== 0 ||
      !whole(c.capitalPaise, 1) || !whole(c.maxLossPaise, 1) || c.maxLossPaise > c.capitalPaise ||
      !whole(c.entryCutoffMs, 1) || !whole(c.flattenMs, c.entryCutoffMs + 1)) {
    throw new Error('Invalid offline session configuration');
  }
}