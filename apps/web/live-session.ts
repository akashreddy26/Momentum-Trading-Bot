import { randomBytes, randomUUID } from 'node:crypto';
import type { Bar, Limit } from '@tommy/contracts';
import { LiveKite } from '@tommy/kite/live';
import { terminalOrder, type LiveOrder } from '@tommy/kite/inventory';
import { reversal } from '@tommy/index-engine/reversal';
import { evaluateHolding, type Policy } from '@tommy/trading-core/engine/policy';
import { lockAccount, SessionJournal } from '@tommy/trading-core/storage/live';
import { indices, ist, tradingDay, type Index, type LiveSettings } from './live-config.ts';
type Setup = {
  index: Index;
  token: number;
  policy: Readonly<Policy>;
  live: LiveSettings;
};
type Run = Setup & {
  id: string;
  strategy: string;
  day: string;
  start: number;
  reason: string;
  ended: boolean;
  orders: LiveOrder[];
  net: number | null;
  open: number;
  updates: string[];
  targetSince: number | null;
  exitReason: string;
  lastBuy: number;
  lossHalt: number | null;
};
type Broker = Pick<LiveKite, 'account' | 'loadMarket' | 'checkSpot' | 'subscribe' | 'closeFeed' | 'contracts' | 'spot' | 'quotes' | 'feedError' | 'events' | 'feedGeneration' | 'available' | 'candles' | 'reconcile' | 'authorize' | 'exitQuote' | 'place' | 'cancel'>;
type Journal = Pick<SessionJournal<Run>, 'save' | 'last' | 'close'>;
const fresh = (at: number, now: number) => Number.isFinite(at) && at <= now && now - at <= 3000;
const strategy = 'range-reversal-atm-v1';
export class LiveSession {
  private broker: Broker;
  private journal: Journal;
  private setup: Setup;
  private clock: () => number;
  private run: Run | null;
  private ready = false;
  private checked = 0;
  private challenge = randomUUID();
  private used = '';
  private feedDay = '';
  private bars: Bar[] = [];
  private historyEnd = 0;
  private candidate: {
    end: number;
    token: number;
    bid: number;
    at: number;
    generation: number;
  } | null = null;
  private consumed = 0;
  private message = 'Checking live account and market';
  private healthy = false;
  private quoteValidUntil = 0;
  private lastTargetObservation = 0;
  private storageFault = false;
  private busy = false;
  private closing = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private unlock: () => void;
  private reload: (() => Setup) | undefined;
  constructor(broker: Broker, journal: Journal, setup: Setup, unlock: () => void, clock = Date.now, reload?: () => Setup) {
    this.broker = broker;
    this.journal = journal;
    this.setup = setup;
    this.unlock = unlock;
    this.clock = clock;
    this.reload = reload;
    this.run = journal.last();
    if (this.run && !this.run.ended)
      this.stop('Process restart');
  }
  supervise() { this.timer = setInterval(() => void this.step(), 1000); void this.step(); }
  private record(message: string, detail?: unknown) {
    const r = this.run;
    if (!r)
      return;
    this.message = message;
    r.updates = [...r.updates.slice(-9), message];
    try {
      this.journal.save(r.id, message, r, detail);
    } catch {
      this.storageFault = true;
      this.ready = false;
      r.reason = 'Storage failure';
      this.message = 'Storage failure. Check orders and positions in Kite.';
      throw Error(this.message);
    }
  }
  status() {
    const r = this.run, active = r && !r.ended, now = this.clock();
    const feedFresh = !!this.broker.spot && fresh(this.broker.spot.at, now);
    const ready = this.ready && now - this.checked <= 15000 && feedFresh && !this.closing;
    const gate = !!(active && !r.reason && !r.open && r.orders.every(o => terminalOrder(o.status)) && this.healthy &&
      feedFresh && this.historyEnd === Math.floor(now / 60000) * 60000 &&
      this.bars.length === 21 && r.net !== null && now - r.start >= 600000 && now < ist(r.day, r.live.entry));
    return { mode: 'prod', source: 'kite', index: active ? r.index : this.setup.index, account: this.broker.account,
      enabled: !!active || ready, canStart: !active && ready, canStop: !!active, confirmation: this.challenge,
      state: active ? (r.reason ? 'Stopping' : r.open ? 'Managing position' : gate ? 'Trading' : 'Warming') : ready ? 'Ready' : r?.ended ? 'Stopped' : 'Checking',
      ordersEnabled: gate, orderStatus: active ? (r.reason ? 'Exit and cancel only' : gate ? 'Live entries eligible' : 'Live entries gated') : 'Awaiting confirmed Start',
      reason: this.message, message: this.message, events: this.broker.events, intents: r?.orders.length ?? 0, updates: r?.updates ?? [],
      capitalPaise: (active ? r.policy : this.setup.policy).capitalPaise, maxLossPaise: (active ? r.policy : this.setup.policy).maxLossPaise,
      feedFresh, netPaise: (this.healthy || r?.ended) && (!r?.open || now <= this.quoteValidUntil) ? r?.net ?? null : null,
      openQuantity: r?.open ?? (ready ? 0 : null), halt: r?.reason ?? '',
      unresolved: r?.orders.filter(o => !terminalOrder(o.status)).map(o => o.id ?? o.tag) ?? [] };
  }
  start(proof?: string) {
    if (proof && proof === this.used && this.run && !this.run.ended)
      return true;
    if (this.run && !this.run.ended)
      return false;
    this.refreshSetup();
    if (!proof || proof !== this.challenge || !this.status().canStart)
      return false;
    const now = this.clock(), day = tradingDay(now);
    if (!this.inWindow(this.setup, day, now, true))
      return false;
    this.run = { ...this.setup, id: randomUUID(), strategy, day, start: now, reason: '', ended: false, orders: [], net: 0, open: 0, updates: [],
      targetSince: null, exitReason: '', lastBuy: 0, lossHalt: null };
    this.ready = false;
    this.used = proof;
    this.challenge = randomUUID();
    this.historyEnd = 0;
    this.bars = [];
    this.candidate = null;
    this.consumed = 0;
    this.record('Operator confirmed Start. Warming for ten minutes.');
    this.broker.subscribe(this.setup.token);
    return true;
  }
  stop(reason = 'Operator Stop') {
    this.challenge = randomUUID();
    this.ready = false;
    if (this.run && !this.run.ended && !this.run.reason) {
      this.run.reason = reason;
      this.record(reason);
    }
  }
  private inWindow(s: Setup, day: string, now: number, starting = false) {
    return s.live.dates.includes(day) && tradingDay(now) === day && now >= ist(day, '09:15') &&
      now + (starting ? 600000 : 0) < ist(day, s.live.entry);
  }
  private refreshSetup() {
    if (!this.reload)
      return;
    let next: Setup;
    try {
      next = this.reload();
    } catch {
      this.ready = false;
      this.challenge = randomUUID();
      throw Error('Account configuration changed or invalid. Check the private file.');
    }
    if (JSON.stringify(next) !== JSON.stringify(this.setup)) {
      this.setup = next;
      this.ready = false;
      this.challenge = randomUUID();
      this.feedDay = '';
      this.checked = 0;
    }
  }
  private async prepare() {
    this.refreshSetup();
    const now = this.clock(), day = tradingDay(now), s = this.setup;
    if (!this.inWindow(s, day, now, true)) {
      this.ready = false;
      this.message = 'Outside configured trading date or Start window';
      this.broker.closeFeed();
      this.feedDay = '';
      return;
    }
    if (this.feedDay !== day || this.broker.feedError) {
      await this.broker.authorize(indices[s.index], s.live.registeredIPv4);
      await this.broker.loadMarket(s.index, s.token, indices[s.index], day);
      this.feedDay = day;
    }
    if (now - this.checked < 10000 && this.ready) {
      await this.broker.checkSpot(indices[s.index], s.token);
      return;
    }
    await this.broker.authorize(indices[s.index], s.live.registeredIPv4);
    await this.broker.reconcile([]);
    if ((await this.broker.available()).available < s.policy.capitalPaise)
      throw Error('Buying power below configured capital');
    await this.broker.checkSpot(indices[s.index], s.token);
    if (this.run && !this.run.ended || this.closing)
      return;
    this.ready = true;
    this.checked = this.clock();
    this.message = 'Account and inventory checked. Waiting for fresh feed and confirmed Start.';
  }
  async step() {
    if (this.busy || this.storageFault)
      return;
    this.busy = true;
    try {
      if (!this.run || this.run.ended) {
        if (!this.closing)
          await this.prepare();
        return;
      }
      await this.manage(this.run);
    } catch (error) {
      this.healthy = false;
      this.ready = false;
      this.candidate = null;
      const message = error instanceof Error && /^(Broker reconciliation|Buying power|Account|Underlying instrument|Missing or ambiguous|Storage failure|Order margin|Broker charges|Kite login)/.test(error.message)
        ? error.message : 'Kite check failed. Verify login, egress, broker orders and feed.';
      if (this.run && !this.run.ended && !this.storageFault) {
        try {
          this.stop('Reconciliation or broker check failed');
          if (this.message !== message)
            this.record(message);
        }
        catch { /* record() already latched the storage fault and blocked subsequent effects. */ }
      }
      else if (!this.storageFault)
        this.message = message;
    }
    finally {
      this.busy = false;
    }
  }
  private async manage(r: Run) {
    const now = this.clock(), broker = this.broker;
    if (now >= ist(r.day, r.live.flatten))
      this.stop('Flatten deadline');
    const verified = await broker.reconcile(r.orders);
    const changes = verified.orders.filter((o, i) => JSON.stringify(o) !== JSON.stringify(r.orders[i]));
    r.orders = verified.orders;
    const position = [...verified.holdings].filter(([, units]) => units > 0);
    if (position.length > 1)
      throw Error('Broker reconciliation found multiple open positions');
    const [token, units] = position[0] ?? [0, 0];
    const buy = r.orders.findLast(o => o.token === token && o.side === 'BUY' && o.filled > 0);
    let quote = broker.quotes.get(token) as {
      at: number;
      bid: number;
      bidSize: number;
    } | undefined | null;
    if (buy && (!quote || !fresh(quote.at, this.clock())))
      quote = await broker.exitQuote(buy).catch(() => null);
    const bid = quote && fresh(quote.at, this.clock()) ? quote.bid : null;
    this.quoteValidUntil = quote ? quote.at + 3000 : 0;
    r.open = units;
    r.net = units ? (bid === null || (quote?.bidSize ?? 0) < units ? null : verified.cash + units * bid - r.live.costReserve) : verified.cash;
    this.healthy = true;
    for (const o of changes)
      this.record(o.side + ' ' + o.symbol + ' ' + o.status + ' filled ' + o.filled + '/' + o.units + ' #' + o.id);
    if (r.net !== null && r.net <= -r.policy.maxLossPaise && r.lossHalt == null) {
      r.lossHalt = r.net;
      this.stop('Session maximum loss');
      this.record('Loss halt latched at ' + r.net + ' paise');
    }
    if (r.orders.some(o => o.status === 'REJECTED' && o.side === 'SELL'))
      this.stop('Exit rejected. Check Kite order history.');
    if (buy && buy.firstFill !== null) {
      if (this.clock() - this.lastTargetObservation > 3000)
        r.targetSince = null;
      this.lastTargetObservation = this.clock();
      const exit = evaluateHolding(r.policy, { firstFillMs: buy.firstFill, now: this.clock(), units: buy.filled,
        entryNotionalPaise: BigInt(buy.notional), bidPaise: bid, sessionNetPaise: r.net === null ? null : BigInt(r.net),
        targetSince: r.targetSince, stop: !!r.reason, flatten: this.clock() >= ist(r.day, r.live.flatten) });
      r.targetSince = exit.targetSince;
      if (!['await-fresh-bid', 'hold', 'confirm-target'].includes(exit.reason) && !r.exitReason) {
        r.exitReason = exit.reason;
        this.record(exit.reason);
      }
    }
    const working = r.orders.filter(o => !terminalOrder(o.status));
    for (const o of working) {
      if (o.id && !o.cancelRequested && (this.clock() - o.at >= r.policy.entryTimeoutMs ||
        (o.side === 'BUY' && (r.reason || r.exitReason || this.clock() >= ist(r.day, r.live.entry))))) {
        o.cancelRequested = true;
        this.record('Cancel requested #' + o.id);
        await broker.cancel(o.id);
        return;
      }
    }
    if (units && buy && (r.reason || r.exitReason) && bid && !working.some(o => o.side === 'SELL')) {
      if (this.clock() >= ist(r.day, r.live.deadline) || tradingDay(this.clock()) !== r.day) {
        this.message = 'Deadline passed with verified exposure. Intervene in Kite.';
        return;
      }
      const last = r.orders.at(-1);
      if (last?.side === 'SELL' && last.status === 'REJECTED') {
        this.message = 'Exit rejected #' + last.id + '. Manual broker intervention required.';
        return;
      }
      const proof = await broker.reconcile(r.orders);
      const reserved = proof.orders.filter(o => o.token === token && o.side === 'SELL' && !terminalOrder(o.status))
        .reduce((sum, o) => sum + o.units - o.filled, 0);
      if ((proof.holdings.get(token) ?? 0) - reserved !== units || !quote || !fresh(quote.at, this.clock()) ||
        this.clock() >= ist(r.day, r.live.deadline))
        return;
      await this.submit(r, { ...buy, side: 'SELL', units, limitPaise: Math.floor(bid / buy.tickPaise) * buy.tickPaise }, token);
      return;
    }
    if (working.length || units) {
      if (units && (r.reason || r.exitReason) && !bid)
        this.message = 'Awaiting a fresh executable bid to flatten. Check Kite positions.';
      return;
    }
    if (changes.some(o => o.side === 'SELL' && o.filled > 0)) {
      const begin = r.orders.findLastIndex(o => o.side === 'BUY');
      const pnl = r.orders.slice(begin).reduce((sum, o) => sum + (o.side === 'BUY' ? -o.notional : o.notional) - o.fees, 0);
      this.record('Trade closed. Net P&L INR ' + (pnl / 100).toFixed(2));
    }
    r.targetSince = null;
    r.exitReason = '';
    if (r.reason) {
      r.ended = true;
      this.record('Broker verified flat. ' + r.reason);
      broker.closeFeed();
      this.feedDay = '';
      this.checked = 0;
      return;
    }
    if (!this.inWindow(r, r.day, this.clock()))
      return;
    await this.entry(r);
  }
  private async entry(r: Run) {
    const broker = this.broker, now = this.clock(), end = Math.floor(now / 60000) * 60000;
    if (broker.feedError) {
      this.stop('Market feed disconnected');
      return;
    }
    if (this.historyEnd !== end) {
      this.bars = await broker.candles(r.token, end);
      this.historyEnd = this.bars.length === 21 && this.bars.at(-1)?.end === end &&
        this.bars.every((b, i) => !i || b.end - this.bars[i - 1]!.end === 60000) ? end : 0;
      this.candidate = null;
    }
    const spot = broker.spot;
    if (!this.historyEnd || !spot || !fresh(spot.at, this.clock()) || spot.at < end || r.reason || now - r.start < 600000 ||
      now - r.lastBuy < r.live.cooldownMs || now - end > r.live.maxSignalAgeMs || this.consumed === end)
      return;
    const right = reversal(this.bars, end);
    if (!right)
      return;
    const c = broker.contracts.filter(c => c.right === right).sort((a, b) => Math.abs(a.strike - spot.price) - Math.abs(b.strike - spot.price) || a.strike - b.strike)[0];
    if (!c)
      return;
    const units = c.lot * r.live.lots;
    const eligible = () => {
      const q = broker.quotes.get(c.token), at = this.clock(), s = broker.spot;
      const previous = this.bars.at(-2)!;
      if (!s || (right === 'CALL' ? s.price <= previous.close : s.price >= previous.close) ||
        !fresh(s.at, at) || s.at < end || !q || q.at < end || !fresh(q.at, at) || Math.abs(q.at - s.at) > 2000 ||
        q.askSize < units || q.bidSize < c.lot || q.bid <= 0 || q.ask < q.bid || q.ask % c.tickPaise ||
        (q.ask - q.bid) * 10000 > q.bid * r.live.spreadBps || at - end > r.live.maxSignalAgeMs ||
        r.reason || !this.inWindow(r, r.day, at))
        return;
      return q;
    };
    const q = eligible();
    if (!q) {
      this.candidate = null;
      return;
    }
    if (this.candidate?.token !== c.token || this.candidate.end !== end || this.candidate.generation !== broker.feedGeneration) {
      this.candidate = { end, token: c.token, bid: q.bid, at: q.at, generation: broker.feedGeneration };
      this.record('Validating ' + right + ' ' + c.symbol, { bars: this.bars, spot, contract: c, quote: q });
      return;
    }
    const base = this.candidate;
    if (q.at - base.at < r.live.confirmMs || q.bid < base.bid + c.tickPaise)
      return;
    const order = { ...c, side: 'BUY' as const, units, limitPaise: q.ask, tag: '' };
    const cap = Math.min(r.live.pendingPaise, r.policy.capitalPaise + Math.min(0, r.net ?? -r.policy.capitalPaise));
    if (order.limitPaise * units + r.live.costReserve * 2 > cap)
      return;
    await broker.authorize(indices[r.index], r.live.registeredIPv4);
    const margin = await broker.available(order);
    await broker.reconcile(r.orders);
    const final = eligible();
    if (!final || broker.feedGeneration !== base.generation || final.ask > order.limitPaise || final.bid < base.bid + c.tickPaise ||
      Math.max(margin.required, units * order.limitPaise + r.live.costReserve) + r.live.costReserve > Math.min(cap, margin.available))
      return;
    this.consumed = end;
    r.lastBuy = this.clock();
    await this.submit(r, order, c.token, { end, base, quote: final, spot: broker.spot, buyingPower: margin, cap });
  }
  private async submit(r: Run, order: Limit, token: number, detail?: unknown) {
    const tag = 'TM' + randomBytes(9).toString('hex');
    const o: LiveOrder = { exchange: order.exchange, symbol: order.symbol, lot: order.lot, tickPaise: order.tickPaise, side: order.side,
      units: order.units, limitPaise: order.limitPaise, tag, token, at: this.clock(), id: null, status: 'Submitting', filled: 0,
      notional: 0, fees: 0, firstFill: null, cancelRequested: false };
    r.orders.push(o);
    this.record('Claimed ' + o.side + ' ' + o.symbol + ' ' + tag, detail);
    const ack = await this.broker.place(o);
    o.id = ack.orderId;
    this.record('Kite acknowledged #' + o.id);
  }
  async shutdown() {
    this.closing = true;
    this.stop('Service shutdown');
    if (this.timer)
      clearInterval(this.timer);
    // Keep polling during orderly shutdown. The journal retains any work needing intervention.
    const deadline = Date.now() + 90000;
    while ((this.busy || (this.run && !this.run.ended && !this.storageFault)) && Date.now() < deadline) {
      await this.step();
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    while (this.busy)
      await new Promise(resolve => setTimeout(resolve, 50));
    this.broker.closeFeed();
    this.journal.close();
    this.unlock();
  }
}
export async function liveServices(setup: Setup, reload?: () => Setup) {
  const broker = new LiveKite(setup.policy.ackTimeoutMs);
  const unlock = await lockAccount(broker.account);
  try {
    const journal = new SessionJournal<Run>(process.env.TOMMY_STATE_DIR!, broker.account);
    const session = new LiveSession(broker, journal, setup, unlock, Date.now, reload);
    session.supervise();
    return { start: (confirmation?: string) => session.start(confirmation), stop: () => session.stop(), status: () => session.status(), shutdown: () => session.shutdown() };
  } catch (error) {
    unlock();
    throw error;
  }
}
