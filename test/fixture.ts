import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { Config, Evidence, Intent } from '@tommy/trading-core/engine/machines';
import { Engine, ScriptedBroker } from '@tommy/trading-core/execution/dispatch';
import { Ledger } from '@tommy/trading-core/storage/ledger';

export const config: Config = { mode: 'dev', account: 'offline', instrument: 'CALL', lot: 1, maxQuantity: 4,
  capitalPaise: 1000, maxLossPaise: 40, entryCutoffMs: 900_000, flattenMs: 950_000 };
export function intent(id = 'buy', side: Intent['side'] = 'buy', quantity = 3): Intent {
  return { id, side, quantity, limitPaise: side === 'buy' ? 100 : 50, feeReservePaise: 5, expiresMs: 999_000 };
}
export function evidence(o: Intent, status: Evidence['status'], revision: number, filled: number, price = 100): Evidence {
  return { account: config.account, instrument: config.instrument, intentId: o.id, side: o.side,
    quantity: o.quantity, brokerId: `broker-${o.id}`, status, revision, filled, notionalPaise: filled * price, feePaise: 0 };
}
export function snapshot(position = 0, ...orders: Evidence[]) {
  return { type: 'snapshot', value: { account: config.account, instrument: config.instrument, complete: true,
    ownership: 'exclusive', position, orders } } as const;
}
export function fixture(t: TestContext, broker = new ScriptedBroker(), path?: string) {
  const dir = path ? undefined : mkdtempSync(join(tmpdir(), 'tommy-'));
  const file = path ?? join(dir!, 'journal.sqlite');
  let now = 1;
  let db = new Ledger(file, config);
  let engine = new Engine(db, broker, () => now);
  t.after(() => { db.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });
  const f = { file, get db() { return db; }, get engine() { return engine; }, broker,
    at(n: number) { now = n; },
    context(bidPaise = 100, validUntilMs = 980_000) {
      return engine.send({ type: 'context', value: { bidPaise, validUntilMs, closeFeePaise: 0 } });
    },
    boot() {
      assert.equal(engine.send(snapshot()), 'reconciled');
      assert.equal(engine.send({ type: 'ready' }), 'ready');
      assert.equal(engine.send({ type: 'start' }), 'started');
      now = 600_001;
      assert.equal(f.context(), 'active');
    },
    restart() { db.close(); db = new Ledger(file, config); engine = new Engine(db, broker, () => now); },
  };
  return f;
}