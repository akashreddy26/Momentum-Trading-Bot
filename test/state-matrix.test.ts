import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exposure, net, orderEdge, orderStates, sessionEdge } from '@tommy/trading-core/engine/machines';
import { ScriptedBroker } from '@tommy/trading-core/execution/dispatch';
import { config, evidence, fixture, intent, snapshot } from './fixture.ts';

for (const prior of orderStates) {
  for (const edge of ['claim', 'invalidate', 'unknown', 'open', 'partial', 'filled', 'rejected', 'cancelled'] as const) {
    const active = ['Submitting', 'Unknown', 'Pending', 'PartiallyFilled'].includes(prior);
    const targets = { open: 'Pending', partial: 'PartiallyFilled', filled: 'Filled', rejected: 'Rejected', cancelled: 'Cancelled' } as const;
    const expected = prior === 'Recorded' && edge === 'claim' ? 'Submitting' :
      prior === 'Recorded' && edge === 'invalidate' ? 'Cancelled' : prior === 'Submitting' && edge === 'unknown' ? 'Unknown' :
      active && edge in targets && !(prior === 'PartiallyFilled' && edge === 'open') ? targets[edge as keyof typeof targets] : prior;
    const id = ({ claim: 'O02', invalidate: 'O03', unknown: 'O04', open: 'O05', partial: 'O06',
      filled: 'O07', rejected: 'O08', cancelled: 'O09' })[edge];
    test(`${id}.${prior} ${edge} -> ${expected}`, () => assert.equal(orderEdge(prior, edge), expected));
  }
}

test('S01 S02 S04 S05 S06 S07 G01 cold boot, identity and exact warm-up boundary', t => {
  const f = fixture(t);
  assert.equal(f.db.read().session, 'Initializing');
  assert.equal(f.engine.send({ type: 'ready' }), 'preflight-blocked');
  assert.equal(f.engine.send({ type: 'snapshot', value: { ...snapshot().value, account: 'wrong' } }), 'snapshot-inconclusive');
  f.engine.send(snapshot()); f.engine.send({ type: 'ready' }); f.engine.send({ type: 'start' });
  assert.equal(f.engine.send({ type: 'start' }), 'start-blocked');
  f.at(600_000); f.context();
  assert.equal(f.db.read().session, 'Warming');
  f.at(600_001); f.engine.send({ type: 'tick' });
  assert.equal(f.db.read().session, 'Active');
  assert.deepEqual(f.broker.placements, []);
});

test('S06 S07 S08 C08 R04 missing/stale context gates dispatch', t => {
  const f = fixture(t); f.boot();
  f.context(100, 610_000);
  f.engine.send({ type: 'intent', value: intent() });
  f.at(610_000);
  assert.equal(f.engine.release('buy'), false);
  assert.equal(f.db.read().session, 'Warming');
  assert.equal(f.db.read().orders[0]?.state, 'Cancelled');
  assert.equal(f.context(), 'active');
});

test('S09 S10 O03 O11 cutoff cancels unsent entries, deadline requests stop', t => {
  const f = fixture(t); f.boot();
  f.engine.send({ type: 'intent', value: intent() });
  f.at(config.entryCutoffMs);
  assert.equal(f.engine.release('buy'), false);
  assert.equal(exposure(f.db.read()).buyReserved, 0n);
  f.at(config.flattenMs); f.engine.send({ type: 'tick' });
  assert.equal(f.db.read().stopReason, 'flatten-deadline');
});

test('S10 S11 S13 S15 Stop from pre-entry states and contradictory evidence after Ended', t => {
  for (const prior of ['Initializing', 'Ready', 'Warming', 'Active'] as const) {
    assert.equal(sessionEdge(prior, 'stop'), 'Stopping');
  }
  const f = fixture(t);
  f.engine.send({ type: 'stop', reason: 'operator-quit' });
  assert.equal(f.engine.send(snapshot()), 'flat-verified');
  f.engine.send({ type: 'evidence', value: evidence(intent(), 'filled', 1, 3) });
  assert.equal(f.db.read().session, 'Stopping');
  assert.equal(f.db.read().connection, 'Reconciling');
});

test('O01 O02 O03 G01 G02 intent ID and capacity guard; release counts its own reservation once', t => {
  const f = fixture(t, new ScriptedBroker(o => evidence(o, 'open', 1, 0))); f.boot();
  const buy = intent();
  assert.equal(f.engine.send({ type: 'intent', value: buy }), 'recorded');
  assert.equal(f.engine.send({ type: 'intent', value: buy }), 'intent-blocked');
  assert.equal(f.engine.send({ type: 'intent', value: intent('b2', 'buy', 2) }), 'intent-blocked');
  assert.equal(exposure(f.db.read()).buyReserved, 305n);
  assert.equal(f.engine.release(buy.id), true);
  assert.equal(f.engine.release(buy.id), false);
  assert.deepEqual(f.broker.placements, [buy.id]);
});

test('R02 R03 R04 R05 R06 loss equality latches Stop, survives stale P&L and restart', t => {
  const f = fixture(t, new ScriptedBroker(o => evidence(o, 'filled', 1, o.quantity))); f.boot();
  const buy = intent('buy', 'buy', 2);
  f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
  assert.equal(net(f.db.read()), 0n);
  f.context(80);
  assert.equal(f.db.read().halt?.netPaise, '-40');
  assert.equal(f.db.read().session, 'Stopping');
  f.restart();
  assert.equal(net(f.db.read()), null);
  assert.equal(f.db.read().halt?.netPaise, '-40');
  assert.equal(f.engine.send({ type: 'start' }), 'start-blocked');
});

test('O06 O07 O08 O14 O15 duplicate, older and impossible evidence does not rebook', t => {
  const f = fixture(t, new ScriptedBroker(o => evidence(o, 'open', 2, 1))); f.boot();
  const buy = intent();
  f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
  assert.equal(f.engine.send({ type: 'evidence', value: evidence(buy, 'open', 1, 0) }), 'ignored');
  assert.equal(f.engine.send({ type: 'evidence', value: evidence(buy, 'open', 2, 1) }), 'ignored');
  assert.equal(exposure(f.db.read()).owned, 1n);
  assert.equal(f.engine.send({ type: 'evidence', value: evidence(buy, 'rejected', 3, 1) }), 'applied');
  assert.equal(exposure(f.db.read()).buyReserved, 0n);
  assert.equal(f.engine.send({ type: 'evidence', value: evidence(buy, 'filled', 4, 3) }), 'conflict');
  assert.equal(f.db.read().connection, 'Reconciling');
  assert.equal(exposure(f.db.read()).owned, 1n);
});

test('G03 G06 rejects uncovered and overlapping sells; rejected close never verifies flat', t => {
  const f = fixture(t, new ScriptedBroker(o => evidence(o, o.side === 'buy' ? 'filled' : 'rejected', 1, o.side === 'buy' ? o.quantity : 0)));
  f.boot();
  const buy = intent(), sell = intent('sell', 'sell', 2);
  assert.equal(f.engine.send({ type: 'intent', value: sell }), 'intent-blocked');
  f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
  f.engine.send({ type: 'stop', reason: 'operator' });
  assert.equal(f.engine.send({ type: 'intent', value: sell }), 'recorded');
  assert.equal(f.engine.send({ type: 'intent', value: intent('sell2', 'sell', 2) }), 'intent-blocked');
  f.engine.release(sell.id);
  assert.equal(f.engine.send(snapshot(3, evidence(buy, 'filled', 1, 3), evidence(sell, 'rejected', 1, 0))), 'reconciled');
  assert.equal(f.db.read().session, 'Stopping');
  assert.equal(f.engine.send({ type: 'snapshot', value: { ...snapshot(3).value, ownership: 'ambiguous' } }), 'snapshot-inconclusive');
  assert.equal(f.engine.send({ type: 'intent', value: intent('sell3', 'sell', 1) }), 'intent-blocked');
});

test('O12 C07 ambiguous cancel is not retried on an open snapshot', t => {
  const buy = intent();
  const f = fixture(t, new ScriptedBroker(o => evidence(o, 'open', 1, 1))); f.boot();
  f.engine.send({ type: 'intent', value: buy }); f.engine.release(buy.id);
  f.engine.send({ type: 'stop', reason: 'operator' });
  assert.equal(f.engine.releaseCancel(buy.id), true);
  assert.equal(f.db.read().orders[0]?.cancel, 'ambiguous');
  f.engine.send(snapshot(1, evidence(buy, 'open', 1, 1)));
  assert.equal(f.engine.releaseCancel(buy.id), false);
  assert.deepEqual(f.broker.cancellations, ['broker-buy']);
  assert.equal(f.db.read().session, 'Stopping');
});