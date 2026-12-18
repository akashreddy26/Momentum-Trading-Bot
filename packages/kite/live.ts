import { get } from 'node:https';
import type { Subscription } from 'rxjs';
import { credentials } from './session.ts';
import { KiteOrders } from './orders.ts';
import { sdkTicker } from './stream.ts';
import { indexSource } from './data.ts';
import { inventory, type Contract, type LiveOrder } from './inventory.ts';
import type { Limit, Bar } from '@tommy/contracts';
export type BookQuote = {
  at: number;
  bid: number;
  ask: number;
  bidSize: number;
  askSize: number;
};
export type MarketSpec = {
  symbol: string;
  exchange: 'NSE' | 'BSE';
  derivatives: 'NFO' | 'BFO';
};
export function publicIPv4(): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = get('https://checkip.amazonaws.com/', { family: 4, signal: AbortSignal.timeout(5000) }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; if (body.length > 100)
        req.destroy(Error('Invalid egress response')); });
      res.on('error', reject);
      res.on('end', () => res.statusCode === 200 ? resolve(body.trim()) : reject(Error('Egress check failed')));
    });
    req.on('error', reject);
  });
}
const paise = (n: number) => Math.round(n * 100);
const localDateTime = (ms: number) => new Date(ms + 19800000).toISOString().slice(0, 19).replace('T', ' ');
export class LiveKite extends KiteOrders {
  readonly account: string;
  readonly key: string;
  private access = '';
  contracts: Contract[] = [];
  quotes = new Map<number, BookQuote>();
  spot: {
    at: number;
    price: number;
  } | null = null;
  feed: Subscription | undefined;
  feedError = false;
  events = 0;
  feedGeneration = 0;
  private liveBars: Bar[] = [];
  constructor(timeout: number) {
    const key = process.env.KITE_API_KEY, user = process.env.KITE_USER_ID;
    if (!key || !user || !process.env.TOMMY_STATE_DIR)
      throw Error('Configure Kite API key, user ID and private state directory');
    super(key, '', timeout);
    this.account = user;
    this.key = key;
  }
  private refreshLogin() {
    let c;
    try {
      c = credentials();
    } catch {
      throw Error('Kite login required. Run kite:login for this account.');
    }
    if (c.access !== this.access) {
      if (this.feed) {
        this.closeFeed();
        this.feedError = true;
      }
      this.api.setAccessToken(c.access);
      this.access = c.access;
    }
  }
  private async identity() {
    this.refreshLogin();
    try {
      const profile = await this.profile();
      if (profile.user_id === this.account)
        return profile;
    } catch (error) {
      if ((error as {
        error_type?: string;
      })?.error_type === 'TokenException')
        throw Error('Kite login expired. Run kite:login for this account.');
      throw Error('Account identity check failed. Verify Kite login and connectivity.');
    }
    throw Error('Account identity mismatch');
  }
  async authorize(spec: MarketSpec, expectedIP: string) {
    const [p, ip] = await Promise.all([this.identity(), publicIPv4()]);
    if (p.user_id !== this.account || !p.products.includes('MIS') || !p.exchanges.includes(spec.derivatives) ||
      !p.order_types.includes('LIMIT') || ip !== expectedIP)
      throw Error('Account, derivative permissions or registered egress mismatch');
  }
  async loadMarket(index: string, token: number, spec: MarketSpec, day: string) {
    const [underlying, options] = await Promise.all([this.api.getInstruments(spec.exchange), this.api.getInstruments(spec.derivatives)]);
    const found = underlying.filter(i => i.exchange === spec.exchange && i.segment === 'INDICES' && i.tradingsymbol === spec.symbol);
    if (found.length !== 1 || Number(found[0]!.instrument_token) !== token)
      throw Error('Underlying instrument master mismatch');
    const chain = options.filter(i => i.exchange === spec.derivatives && i.segment === spec.derivatives + '-OPT' &&
      i.name === index && (i.instrument_type === 'CE' || i.instrument_type === 'PE') && i.expiry instanceof Date &&
      i.expiry.toISOString().slice(0, 10) >= day);
    const expiry = chain.map(i => i.expiry.toISOString().slice(0, 10)).sort()[0];
    const contracts: Contract[] = chain.filter(i => i.expiry.toISOString().slice(0, 10) === expiry).map(i => ({
      exchange: spec.derivatives, symbol: i.tradingsymbol, token: Number(i.instrument_token), lot: i.lot_size, tickPaise: paise(i.tick_size),
      right: i.instrument_type === 'CE' ? 'CALL' : 'PUT', strike: paise(i.strike), expiry: expiry!
    }));
    if (!contracts.length || contracts.length > 2999 || contracts.some(c => ![c.lot, c.strike, c.tickPaise, c.token].every(n => Number.isSafeInteger(n) && n > 0)) ||
      new Set(contracts.map(c => c.token)).size !== contracts.length || new Set(contracts.map(c => c.right + c.strike)).size !== contracts.length)
      throw Error('Missing or ambiguous option master');
    this.contracts = contracts;
  }
  async checkSpot(spec: MarketSpec, token: number) {
    const key = spec.exchange + ':' + spec.symbol;
    const q = (await this.api.getQuote([key]))[key];
    if (!q || q.instrument_token !== token || !(q.last_price > 0))
      throw Error('Underlying instrument quote unavailable');
    this.spot = { at: new Date(q.timestamp).getTime(), price: paise(q.last_price) };
  }
  subscribe(token: number) {
    const contracts = this.contracts;
    this.closeFeed();
    this.feedError = false;
    this.events = 0;
    const stream = sdkTicker(this.key, this.access, [token, ...contracts.map(c => c.token)]);
    let boundary = (Math.floor(Date.now() / 60000) + 1) * 60000;
    this.feed = stream.subscribe({ next: e => {
        if (e.kind === 'gap' || e.kind === 'connected') {
          this.feedGeneration++;
          this.spot = null;
          this.quotes.clear();
          this.liveBars = [];
          boundary = (Math.floor(Date.now() / 60000) + 1) * 60000;
          return;
        }
        if (e.kind !== 'ticks')
          return;
        this.events += e.ticks.length;
        for (const t of e.ticks) {
          const at = 'exchange_timestamp' in t ? t.exchange_timestamp?.getTime() : undefined;
          if (!at || at > e.received || e.received - at > 3000)
            continue;
          if (t.instrument_token === token) {
            const price = paise(t.last_price);
            if (Number.isSafeInteger(price) && price > 0 && at >= (this.spot?.at ?? 0))
              this.spot = { at, price };
          }
          else if ('depth' in t && at >= (this.quotes.get(t.instrument_token)?.at ?? 0)) {
            const b = t.depth?.buy[0], a = t.depth?.sell[0];
            this.quotes.delete(t.instrument_token);
            if (b && a && b.price > 0 && a.price >= b.price && b.quantity > 0 && a.quantity > 0)
              this.quotes.set(t.instrument_token, { at, bid: paise(b.price), ask: paise(a.price), bidSize: b.quantity, askSize: a.quantity });
          }
        }
      }, error: () => { this.spot = null; this.quotes.clear(); this.feedError = true; } });
    this.feed.add(indexSource(stream, 'index', token).events$.subscribe({ next: event => {
        if (event.kind === 'gap') {
          this.liveBars = [];
          boundary = (Math.floor(Date.now() / 60000) + 1) * 60000;
        }
        if (event.kind === 'bar' && event.bar.end > boundary)
          this.liveBars = [...this.liveBars.slice(-20), event.bar];
      }, error: () => { this.liveBars = []; } }));
  }
  closeFeed() { this.feed?.unsubscribe(); this.feed = undefined; this.spot = null; this.quotes.clear(); this.liveBars = []; }
  async candles(token: number, end: number): Promise<Bar[]> {
    const live = this.liveBars.filter(b => b.end <= end);
    if (live.length === 21 && live.at(-1)?.end === end)
      return live;
    const historyEnd = live.at(-1)?.end === end ? live[0]!.end - 60000 : end;
    const history = await this.api.getHistoricalData(token, 'minute', localDateTime(end - 7 * 86400000), localDateTime(historyEnd - 1));
    const bars = history.map(c => ({ end: c.date.getTime() + 60000, high: paise(c.high), low: paise(c.low), close: paise(c.close) }))
      .filter(b => b.end <= historyEnd);
    return [...bars, ...live.filter(b => b.end > historyEnd)].slice(-21);
  }
  async available(order?: Limit) {
    const m = await this.margins();
    if (!m?.enabled || !Number.isFinite(m.available.live_balance) || !Number.isFinite(m.net))
      throw Error('Buying power unavailable');
    const available = Math.floor(Math.min(m.available.live_balance, m.net) * 100);
    if (!order)
      return { available, required: 0 };
    const [estimate] = await this.api.orderMargins([{ exchange: order.exchange, tradingsymbol: order.symbol,
        transaction_type: 'BUY', variety: 'regular', product: 'MIS', order_type: 'LIMIT', quantity: order.units, price: order.limitPaise / 100, trigger_price: 0 }], 'full');
    if (!estimate || !Number.isFinite(estimate.total) || !Number.isFinite(estimate.charges.total) || estimate.total < 0 || estimate.charges.total < 0)
      throw Error('Order margin estimate unavailable');
    return { available, required: Math.ceil(estimate.total * 100) + Math.ceil(estimate.charges.total * 100) };
  }
  async reconcile(orders: readonly LiveOrder[]) {
    await this.identity();
    const [book, trades, positions] = await Promise.all([this.orders(), this.trades(), this.positions()]);
    return inventory(orders, book, trades, positions.net, id => this.history(id), async (o, quantity, notional) => {
      const [row] = await this.api.getvirtualContractNote([{ order_id: o.id!, exchange: o.exchange, tradingsymbol: o.symbol,
          transaction_type: o.side, variety: 'regular', product: 'MIS', order_type: 'LIMIT', quantity, average_price: notional / quantity / 100 }]);
      if (!row || row.quantity !== quantity || row.tradingsymbol !== o.symbol || row.transaction_type !== o.side)
        throw Error('Broker charges unavailable');
      return Math.ceil(row.charges.total * 100);
    });
  }
  async exitQuote(o: LiveOrder) {
    const name = o.exchange + ':' + o.symbol;
    const q = (await this.api.getQuote([name]))[name];
    if (!q || q.instrument_token !== o.token || !q.depth.buy[0]?.quantity)
      return null;
    const at = new Date(q.timestamp).getTime(), bid = paise(q.depth.buy[0].price);
    return Number.isSafeInteger(bid) && bid > 0 ? { at, bid, bidSize: q.depth.buy[0].quantity } : null;
  }
}
