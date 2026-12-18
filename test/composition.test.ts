import test from 'node:test';
import assert from 'node:assert/strict';
import { once, EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { Subject, firstValueFrom } from 'rxjs';
import type { Ticker } from 'kiteconnect';
import type { MarketEvent } from '@tommy/contracts';
import { sdkTicker, tickerEvents } from '@tommy/kite/stream';
import { createServices, parseConfig } from '../apps/web/services.ts';
import { consoleServer } from '../apps/web/server.ts';

const dev = JSON.parse(readFileSync(new URL('../deploy/config.example.json', import.meta.url), 'utf8'));
const token = 'fixture-operator-credential';

for (const [mode, source] of [['dev','csv'], ['dev','kite']] as const) {
  test(`${mode}/${source}: app selects one provider, HTTP controls use that session`, async t => {
    const stream = new Subject<MarketEvent>();
    const providers: string[] = [];
    const services = await createServices(parseConfig({...dev, mode, ...(source==='kite' ? {source} : {}), indexToken: 42}), token, {
      csv() { providers.push('csv'); return {events$: stream}; },
      async kite(index, id) {
        providers.push('kite');
        assert.equal(index, dev.index);
        assert.equal(id, 42);
        return {events$: stream};
      }
    });
    assert.deepEqual(providers, [source]);
    const server = consoleServer(services, token).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {services.stop(); server.closeAllConnections(); return new Promise<void>(done => server.close(() => done()));});
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const base = 'http://127.0.0.1:' + address.port;
    const headers = {Authorization: 'Bearer ' + token, Origin: base};
    const state = async () => (await fetch(base + '/status', {headers})).json();
    assert.equal((await fetch(base + '/status')).status, 401);
    assert.equal((await fetch(base + '/start', {method: 'POST', headers: {...headers, Origin: 'http://elsewhere'}})).status, 403);
    assert.equal((await state()).mode, mode);
    for (let i=0; i<2; i++) assert.equal((await fetch(base + '/start', {method:'POST', headers})).status, 204);
    assert.equal(stream.observers.length, 1);
    for (let i=0; i<12; i++) stream.next({kind:'gap'});
    const active = await state();
    assert.equal(active.events, 12);
    assert.equal(active.updates.length, 10);
    assert.equal(active.ordersEnabled, false);
    assert.equal(active.source, source);
    assert.equal((await fetch(base + '/stop', {method:'POST', headers})).status, 204);
    assert.equal(stream.observers.length, 0);
    assert.equal((await state()).state, 'Stopped');
  });
}

test('invalid environments and unusable production feeds fail before Start', async () => {
  for (const patch of [{mode:'prod'}, {mode:'paper'}, {source:'kite', indexToken:0}]) {
    assert.throws(() => parseConfig({...dev,...patch}));
  }
  assert.throws(()=>parseConfig({...dev,mode:'prod',source:'csv'}),/Prod requires Kite/);
  assert.throws(()=>parseConfig({...dev,mode:'prod'}),/tradingDate/);
  const cfg = parseConfig({...dev, mode:'prod', indexToken:42,
    live:{...dev.live,tradingDate:'2026-12-10',registeredIPv4:'192.0.2.1'}});
  assert.equal(cfg.feed.source,'kite');
  await assert.rejects(createServices(cfg, ''), /TOKEN/);
});

test('Prod accepts one explicit IST day and preserves existing date restrictions', () => {
  const {tradingDate: _blank, ...settings} = dev.live;
  const configWith = (days: object) => parseConfig({...dev,mode:'prod',
    live:{...settings,registeredIPv4:'192.0.2.1',...days}});
  for (const value of ['', '10/12/2026', '2026-02-30', ['2026-12-10']])
    assert.throws(()=>configWith({tradingDate:value}),/YYYY-MM-DD/);
  assert.throws(()=>configWith({tradingDate:'2026-12-10',tradingDates:['2026-12-11']}),/only/);
  const days=['2026-12-10','2026-12-11'];
  const legacy=configWith({tradingDates:days});
  assert.ok(legacy.mode==='prod');
  assert.deepEqual(legacy.live.dates,days);
});

test('SDK callbacks share one subscription, resubscribe on reconnect, and close on final unsubscribe', () => {
  const bus = new EventEmitter();
  let created = 0, disconnected = 0, subscriptions = 0;
  const feed = tickerEvents([42,42], () => {
    created++;
    return Object.assign(bus, {
      connect() {}, modeFull:'full', autoReconnect() {}, disconnect() { disconnected++; },
      subscribe(tokens: number[]) { assert.deepEqual(tokens,[42]); subscriptions++; }, setMode() {}
    }) as unknown as Ticker;
  });
  const seen: string[] = [];
  const first = feed.subscribe(event => seen.push(event.kind));
  const second = feed.subscribe();
  for (const event of ['connect','ticks','order_update','disconnect','connect']) bus.emit(event, []);
  assert.deepEqual(seen, ['connected','ticks','order','gap','connected']);
  assert.equal(created, 1); assert.equal(subscriptions, 2);
  first.unsubscribe(); assert.equal(disconnected, 0);
  second.unsubscribe(); assert.equal(disconnected, 1);
});

test('failed ticker worker ends only the feed; invalid tokens never connect', async () => {
  await assert.rejects(firstValueFrom(sdkTicker('', '', [0])), /Kite feed worker/);
});
