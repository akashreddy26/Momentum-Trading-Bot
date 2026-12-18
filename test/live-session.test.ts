import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { DatabaseSync, backup } from 'node:sqlite';
import type { Order, Trade, Position } from 'kiteconnect';
import type { Limit } from '@tommy/contracts';
import { inventory, type LiveOrder } from '@tommy/kite/inventory';
import { lockAccount, SessionJournal } from '@tommy/trading-core/storage/live';
import { LiveSession } from '../apps/web/live-session.ts';
import { consoleServer } from '../apps/web/server.ts';
import { createServices, parseConfig } from '../apps/web/services.ts';
const example = JSON.parse(readFileSync(new URL('../deploy/config.example.json', import.meta.url), 'utf8'));
const day = '2025-05-22', start = Date.parse(day + 'T11:00:00+05:30');
const config = parseConfig({ ...example, mode: 'prod', live: { ...example.live, registeredIPv4: '192.0.2.1', tradingDate: day } });
if (config.mode !== 'prod')
  throw Error();
const setup = { index: config.index, token: config.feed.indexToken, live: { ...config.live, lots: 2 }, policy: config.policy };
const credential = 'test-only-operator-credential';
function fixture(dir: string, policy = setup.policy) {
  let now = start;
  const c = { exchange: 'NFO', symbol: 'TEST25CE', token: 42, right: 'CALL', strike: 170, lot: 5, tickPaise: 5, expiry: day } as const;
  const book: Order[] = [], trades: Trade[] = [], positions: Position[] = [];
  let quantity = 0, buys = 0, sells = 0, cancels = 0, unknown = false;
  const broker = {
    account: 'TEST', contracts: [c], spot: { at: now, price: 170 }, quotes: new Map([[42, { at: now, bid: 10000, ask: 10010, bidSize: 10, askSize: 10 }]]),
    events: 0, feedGeneration: 0, feedError: false, subscribe() { }, closeFeed() { }, async loadMarket() { }, async checkSpot() { }, async authorize() { },
    async available() { return { available: 2500000, required: 100200 }; },
    async candles(_token: number, end: number) {
      const bars = Array.from({ length: 21 }, (_, i) => ({ end: end - (20 - i) * 60000, low: 100, high: 200, close: i % 2 ? 130 : 170 }));
      bars[19] = { end: end - 60000, low: 100, high: 150, close: 120 };
      return bars;
    },
    async reconcile(local: readonly LiveOrder[]) {
      return inventory(local, book, trades, positions, async (id) => book.filter(o => o.order_id === id), async () => 10);
    },
    async exitQuote() { return { bid: 10000, bidSize: 10, at: now }; },
    async place(o: Limit) {
      const order_id = String(book.length + 1);
      if (o.side === 'BUY')
        buys++;
      else
        sells++;
      book.push({ order_id, tag: o.tag, transaction_type: o.side, product: 'MIS', variety: 'regular', order_type: 'LIMIT',
        instrument_token: c.token, tradingsymbol: c.symbol, exchange: c.exchange, quantity: o.units, price: o.limitPaise / 100,
        status: 'OPEN', filled_quantity: 0 } as Order);
      if (unknown)
        throw Error('Lost ACK');
      return { orderId: order_id };
    },
    async cancel(id: string) { cancels++; book.find(o => o.order_id === id)!.status = 'CANCELLED'; return { orderId: id }; }
  };
  const journal = () => new SessionJournal<NonNullable<ReturnType<ConstructorParameters<typeof LiveSession>[1]['last']>>>(dir, 'TEST');
  let store = journal();
  const build = () => new LiveSession(broker, store, { ...setup, policy }, () => { }, () => now);
  let session = build();
  function tick(delta: number, bid = 10000) {
    now += delta;
    broker.spot.at = now;
    broker.quotes.set(42, { at: now, bid, ask: bid + 10, bidSize: 10, askSize: 10 });
    return session.step();
  }
  async function arm() {
    await tick(0);
    const proof = session.status().confirmation;
    assert.equal(session.start(), false);
    assert.equal(session.start(proof), true);
    assert.equal(session.start(proof), true);
    await tick(540000);
    assert.equal(buys, 0);
    await tick(60000);
  }
  function fill(id: string, n: number) {
    const o = book.find(o => o.order_id === id)!;
    o.filled_quantity += n;
    if (o.filled_quantity === o.quantity)
      o.status = 'COMPLETE';
    trades.push({ trade_id: String(trades.length + 1), order_id: id, exchange: c.exchange, instrument_token: c.token,
      tradingsymbol: c.symbol, transaction_type: o.transaction_type, product: 'MIS', average_price: o.price, quantity: n, fill_timestamp: new Date(now) } as Trade);
    quantity += o.transaction_type === 'BUY' ? n : -n;
    positions[0] = { tradingsymbol: c.symbol, exchange: c.exchange, instrument_token: c.token, product: 'MIS', quantity } as Position;
  }
  return { arm, tick, fill, book, trades, broker, get session() { return session; }, get counts() { return [buys, sells, cancels]; },
    loseAck() { unknown = true; }, recover() { store.close(); store = journal(); session = build(); }, close() { store.close(); } };
}
const make = (t: TestContext, policy = setup.policy) => {
  const dir = mkdtempSync(join(tmpdir(), 'tommy-live-'));
  const f = fixture(dir, policy);
  t.after(() => { f.close(); rmSync(dir, { force: true, recursive: true }); });
  return f;
};
test('Prod HTTP requires current confirmation, Stop wins over delayed Start', async (t) => {
  const f = make(t);
  const services = await createServices(config, credential, { csv() { throw Error(); }, async kite() { throw Error(); },
    async live() { return { start: p => f.session.start(p), stop: () => f.session.stop(), status: () => f.session.status(), shutdown: async () => { } }; } });
  await f.tick(0);
  const server = consoleServer(services, credential).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(done => server.close(() => done())));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const base = 'http://127.0.0.1:' + addr.port, headers = { Origin: base, Authorization: 'Bearer ' + credential };
  const state = await (await fetch(base + '/status', { headers })).json();
  assert.equal(state.state, 'Ready');
  assert.equal(state.ordersEnabled, false);
  const post = (path: string, proof?: string) => fetch(base + path, { method: 'POST', headers: { ...headers, ...(proof ? { 'X-Tommy-Confirmation': proof } : {}) } });
  assert.equal((await post('/start')).status, 409);
  assert.equal((await post('/start', state.confirmation)).status, 204);
  assert.equal((await post('/stop')).status, 204);
  await f.tick(1000);
  await f.tick(1000);
  assert.equal((await post('/start', state.confirmation)).status, 409);
  assert.deepEqual(f.counts, [0, 0, 0]);
});
test('Stop after lost placement ACK and a late fill recovers ownership, cancels and verifies flat', async (t) => {
  const f = make(t);
  await f.arm();
  f.loseAck();
  await f.tick(1000, 10005);
  assert.deepEqual(f.counts, [1, 0, 0]);
  assert.equal(f.session.status().canStart, false);
  f.fill('1', 10);
  f.recover();
  await f.tick(1000); // complete fill surfaced after the lost ACK
  assert.deepEqual(f.counts, [1, 1, 0]);
  assert.equal(f.session.status().state, 'Stopping');
  await f.tick(1000);
  assert.deepEqual(f.counts, [1, 1, 0]); // ambiguous SELL acknowledged only by tag
  f.fill('2', 10);
  await f.tick(1000);
  assert.equal(f.session.status().state, 'Stopped');
  assert.equal(f.session.status().openQuantity, 0);
  assert.ok(f.session.status().netPaise! < 0);
});
test('partial entry, cancellation and overlapping Stop never sell more than verified ownership', async (t) => {
  const f = make(t);
  await f.arm();
  await f.tick(1000, 10005);
  // Two lots in this fixture make a broker partial fill tradable in whole lots.
  f.fill('1', 5);
  f.session.stop();
  await f.tick(1000);
  assert.deepEqual(f.counts, [1, 0, 1]);
  f.fill('1', 5);
  await f.tick(1000);
  await f.tick(1000);
  assert.deepEqual(f.counts, [1, 1, 1]);
  assert.equal(f.book[1]?.quantity, 10);
  f.fill('2', 10);
  await f.tick(1000);
  assert.equal(f.session.status().openQuantity, 0);
});
test('unverified inventory blocks liquidation and shows unresolved state', async (t) => {
  const f = make(t);
  await f.arm();
  await f.tick(1000, 10005);
  f.fill('1', 10);
  f.trades.push({ ...f.trades[0]! });
  f.session.stop();
  await f.tick(1000);
  assert.deepEqual(f.counts, [1, 0, 0]);
  assert.equal(f.session.status().netPaise, null);
  assert.equal(f.session.status().state, 'Stopping');
});
test('concurrent account writers are excluded until owner closes', async () => {
  const release = await lockAccount('FIXTURELOCK');
  try {
    await assert.rejects(lockAccount('FIXTURELOCK'));
  }
  finally {
    release();
  }
});
test('a Stop while the entry margin request is in flight prevents dispatch', async (t) => {
  const f = make(t);
  await f.arm();
  f.broker.available = async () => { f.session.stop(); return { available: 2500000, required: 100200 }; };
  await f.tick(1000, 10005);
  assert.deepEqual(f.counts, [0, 0, 0]);
  await f.tick(1000);
  assert.equal(f.session.status().state, 'Stopped');
});
test('confirmed partial fill triggers loss liquidation and the halt survives SQLite recovery', async (t) => {
  const f = make(t, { ...setup.policy, maxLossPaise: 1000 });
  await f.arm();
  await f.tick(1000, 10005);
  f.fill('1', 5);
  await f.tick(1000);
  assert.equal(f.session.status().halt, 'Session maximum loss');
  assert.deepEqual(f.counts, [1, 0, 1]);
  f.recover();
  await f.tick(1000);
  assert.deepEqual(f.counts, [1, 1, 1]);
  assert.equal(f.book[1]!.quantity, 5);
  f.fill('2', 5);
  await f.tick(1000);
  assert.equal(f.session.status().halt, 'Session maximum loss');
  assert.equal(f.session.status().openQuantity, 0);
});
test('maximum holding time starts at the first partial fill', async (t) => {
  const f = make(t);
  await f.arm();
  await f.tick(1000, 10005);
  f.fill('1', 5);
  await f.tick(15000);
  f.fill('1', 5);
  await f.tick(setup.policy.maxHoldMs - 15000);
  assert.deepEqual(f.counts, [1, 1, 0]);
  assert.equal(f.book[1]!.quantity, 10);
});
test('online ledger backup restores the session ID, halt and unresolved references', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tommy-restore-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const state = { id: 'session', halt: 'Session maximum loss', open: 5, refs: ['123'] };
  const writer = new SessionJournal<typeof state>(dir, 'TEST');
  try {
    writer.save(state.id, 'Stop', state);
    const source = new DatabaseSync(join(dir, 'live-TEST.sqlite'), { readOnly: true });
    try {
      await backup(source, join(dir, 'live-RESTORED.sqlite'));
    }
    finally {
      source.close();
    }
    const restored = new SessionJournal<typeof state>(dir, 'RESTORED');
    try {
      assert.deepEqual(restored.last(), state);
    }
    finally {
      restored.close();
    }
  }
  finally {
    writer.close();
  }
});
