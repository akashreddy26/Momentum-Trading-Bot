import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { exposure, net } from '@tommy/trading-core/engine/machines';
import { Engine, ScriptedBroker } from '@tommy/trading-core/execution/dispatch';
import { Ledger } from '@tommy/trading-core/storage/ledger';
import { config, evidence, fixture, intent, snapshot } from './fixture.ts';

const buy = intent();
const pathTo = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);
for (const point of ['K01', 'K02', 'K03', 'K04', 'K05'] as const) {
  test(`${point} process death and reopen SQLite without duplicate dispatch`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'tommy-death-'));
    let reopened: Ledger | undefined;
    t.after(() => { reopened?.close(); rmSync(dir, { recursive: true, force: true }); });
    const file = join(dir, 'journal.sqlite');
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { config, evidence, intent, snapshot } from ${pathTo('./fixture.ts')};
      import { Ledger } from '@tommy/trading-core/storage/ledger';
      import { Engine, ScriptedBroker } from '@tommy/trading-core/execution/dispatch';
      const point = ${JSON.stringify(point)};
      const die = () => process.exit(71);
      const writer = new Ledger(${JSON.stringify(file)}, config);
      const broker = new ScriptedBroker(o => {
        if (point === 'K04') { process.stdout.write('broker accepted'); die(); }
        return evidence(o, 'open', 1, 0);
      });
      let now = 1;
      const engine = new Engine(writer, broker, () => now);
      engine.send(snapshot()); engine.send({type: 'ready'}); engine.send({type: 'start'});
      now = 600001;
      engine.send({type: 'context', value: {bidPaise: 100, closeFeePaise: 0, validUntilMs: 980000}});
      engine.send({type: 'intent', value: intent()}, point === 'K01' ? die : undefined);
      if (point === 'K02') die();
      engine.release('buy', point === 'K03' ? die : undefined);
      if (point === 'K05') engine.send({type: 'evidence', value: evidence(intent(), 'open', 2, 1)}, die);
      throw new Error('Crash point not reached');
    `], { encoding: 'utf8' });
    assert.equal(child.status, 71, child.stderr);
    assert.equal(child.stdout, point === 'K04' ? 'broker accepted' : '');
    // The reopened engine receives the old session's monotonic clock domain.
    const db = reopened = new Ledger(file, config);
    const broker = new ScriptedBroker();
    const engine = new Engine(db, broker, () => 600_001);
    const state = db.read();
    assert.equal(state.session, 'Stopping');
    assert.equal(state.orders[0]?.state, { K01: undefined, K02: 'Cancelled', K03: 'Unknown', K04: 'Unknown', K05: 'Pending' }[point]);
    assert.equal(exposure(state).owned, 0n);
    assert.equal(engine.release(buy.id), false);
    if (point === 'K03' || point === 'K04') assert.equal(engine.send(snapshot()), 'snapshot-inconclusive');
    if (point === 'K04' || point === 'K05') {
      const partial = evidence(buy, 'open', 2, 1);
      assert.equal(engine.send(snapshot(1, partial)), 'reconciled');
      assert.equal(engine.send({ type: 'evidence', value: partial }), 'ignored');
      assert.equal(exposure(db.read()).owned, 1n);
      assert.equal(exposure(db.read()).buyReserved, 205n);
    }
    assert.deepEqual(broker.placements, []);
  });
}

test('O04 O06 O09 O11 G05 S12 S13 K06 K08 lost ACK, offline partial, cancel race, verified closure', t => {
  const sell = intent('sell', 'sell', 2);
  const broker = new ScriptedBroker(o => o.side === 'buy' ? undefined : evidence(o, 'filled', 1, o.quantity),
    () => evidence(buy, 'cancelled', 3, 2));
  const f = fixture(t, broker); f.boot();
  f.engine.send({ type: 'intent', value: buy });
  f.engine.release(buy.id);
  assert.equal(f.db.read().orders[0]?.state, 'Unknown');
  const partial = evidence(buy, 'open', 1, 1);
  const late = evidence(buy, 'open', 2, 1);
  assert.equal(f.engine.send({ type: 'evidence', value: late }), 'applied');
  assert.equal(f.engine.send(snapshot(1, partial)), 'reconciled');
  f.engine.send({ type: 'disconnect' });
  assert.equal(f.db.read().orders[0]?.state, 'PartiallyFilled');
  assert.equal(f.engine.send(snapshot(1, late)), 'reconnect-required');
  f.engine.send({ type: 'reconnect' });
  assert.equal(f.engine.send(snapshot(1, late)), 'reconciled');
  f.engine.send({ type: 'stop', reason: 'operator' });
  assert.equal(exposure(f.db.read()).owned, 1n);
  assert.equal(f.engine.releaseCancel(buy.id), true);
  assert.equal(exposure(f.db.read()).owned, 2n);
  assert.equal(exposure(f.db.read()).buyReserved, 0n);
  f.context(); f.engine.send({ type: 'intent', value: sell }); f.engine.release(sell.id);
  assert.equal(exposure(f.db.read()).owned, 0n);
  assert.equal(f.db.read().session, 'Stopping');
  f.restart();
  assert.equal(f.engine.release(sell.id), false);
  assert.equal(f.engine.send(snapshot(0, late, evidence(sell, 'filled', 1, 2))), 'reconciled');
  assert.equal(f.db.read().session, 'Stopping');
  assert.equal(f.engine.send(snapshot(0, evidence(buy, 'cancelled', 3, 2), evidence(sell, 'filled', 1, 2))), 'flat-verified');
  assert.equal(net(f.db.read()), 0n);
  assert.deepEqual(broker.placements, [buy.id, sell.id]);
  assert.deepEqual(broker.cancellations, ['broker-buy']);
});

test('G05 O07 full fill racing cancellation leaves no cancel flag or entry remainder', t => {
  const broker = new ScriptedBroker(o => evidence(o, 'open', 1, 1), () => evidence(buy, 'filled', 2, 3));
  const f = fixture(t, broker); f.boot();
  f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
  f.engine.send({ type: 'stop', reason: 'operator' }); f.engine.releaseCancel(buy.id);
  const state = f.db.read();
  assert.equal(state.orders[0]?.state, 'Filled');
  assert.equal(state.orders[0]?.cancel, 'none');
  assert.equal(exposure(state).owned, 3n);
  assert.equal(exposure(state).buyReserved, 0n);
  assert.equal(f.engine.releaseCancel(buy.id), false);
  assert.deepEqual(broker.cancellations, ['broker-buy']);
});

test('G07 failed transaction inhibits later effects on the faulted writer', t => {
  const f = fixture(t); f.boot();
  f.engine.send({ type: 'intent', value: buy });
  assert.throws(() => f.engine.send({ type: 'tick' }, () => { throw new Error('simulated write failure'); }));
  assert.throws(() => f.engine.release(buy.id), /reopen and reconcile/);
  assert.deepEqual(f.broker.placements, []);
});

test('G10 scripted fixture produces the same accepted journal twice with no live adapter', t => {
  const run = () => {
    const f = fixture(t, new ScriptedBroker(o => evidence(o, 'filled', 1, o.quantity))); f.boot();
    f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
    return f.db.audit();
  };
  assert.deepEqual(run(), run());
});