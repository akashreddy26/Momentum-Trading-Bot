import { DatabaseSync } from 'node:sqlite';
import { isAbsolute } from 'node:path';
import type { Config, State } from '../engine/machines.ts';
import { validateConfig } from '../engine/machines.ts';

export interface AuditEvent { at: number; event: string; input: unknown; }

// One offline session per file. An append-only journal is also the checkpoint.
// BEGIN IMMEDIATE serializes read/decide/write, including dispatch claims.
export class Ledger {
  readonly #db: DatabaseSync;

  constructor(path: string, config: Config) {
    if (!isAbsolute(path)) throw new Error('Use an absolute local path for the journal');
    validateConfig(config);
    this.#db = new DatabaseSync(path);
    try {
      this.#db.exec(`PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS journal (seq INTEGER PRIMARY KEY, event TEXT NOT NULL, state TEXT NOT NULL) STRICT;`);
      const initial: State = { config, session: 'Initializing', connection: 'Connecting', now: 0,
        startedMs: null, halt: null, stopReason: null, cutoff: false, context: null, orders: [] };
      this.#db.prepare('INSERT OR IGNORE INTO journal VALUES (1, ?, ?)').run('{"event":"initialize"}', JSON.stringify(initial));
      const saved = this.read().config;
      if (Object.keys(config).length !== Object.keys(saved).length ||
          (Object.keys(saved) as (keyof Config)[]).some(key => saved[key] !== config[key])) {
        throw new Error('Config differs from the durable session snapshot');
      }
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  read(): State {
    const row = this.#db.prepare('SELECT state FROM journal ORDER BY seq DESC LIMIT 1').get();
    if (typeof row?.state !== 'string') throw new Error('Missing durable checkpoint');
    return JSON.parse(row.state) as State;
  }

  record<T>(event: AuditEvent, update: (s: State) => T, beforeCommit?: () => void): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const state = this.read();
      const prior = state.session;
      const result = update(state);
      this.#db.prepare('INSERT INTO journal(event,state) VALUES (?,?)')
        .run(JSON.stringify({ ...event, prior, next: state.session, result }), JSON.stringify(state));
      beforeCommit?.();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  audit(): { seq: number; event: string; state: string }[] {
    return this.#db.prepare('SELECT seq,event,state FROM journal ORDER BY seq').all() as ReturnType<Ledger['audit']>;
  }

  close() { this.#db.close(); }

  recent() {
    return this.#db.prepare('SELECT seq,event FROM journal ORDER BY seq DESC LIMIT 10').all().reverse();
  }
}