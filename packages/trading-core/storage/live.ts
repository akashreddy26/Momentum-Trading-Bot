import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
export async function lockAccount(account: string) {
  const key = 'tommy-' + createHash('sha256').update(account).digest('hex').slice(0, 32);
  const server = createServer(socket => socket.destroy());
  // The kernel releases this account-wide lock on process death, including SIGKILL.
  const name = process.platform === 'win32' ? '\\\\.\\pipe\\' + key : '\0' + key;
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(name, resolve); });
  return () => server.close();
}
export class SessionJournal<T> {
  private db: DatabaseSync;
  constructor(dir: string, account: string) {
    if (!/^[A-Za-z0-9]+$/.test(account))
      throw Error('Invalid account identity');
    this.db = new DatabaseSync(join(dir, 'live-' + account + '.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
   CREATE TABLE IF NOT EXISTS records(seq INTEGER PRIMARY KEY, at INTEGER, session TEXT, reason TEXT, state TEXT) STRICT;`);
  }
  last(): T | null {
    const row = this.db.prepare('SELECT state FROM records ORDER BY seq DESC LIMIT 1').get();
    return row ? JSON.parse(String(row.state)) as T : null;
  }
  save(session: string, reason: string, state: T, detail?: unknown) {
    this.db.prepare('INSERT INTO records(at,session,reason,state) VALUES(?,?,?,?)').run(Date.now(), session, detail === undefined ? reason : JSON.stringify({ reason, detail }), JSON.stringify(state));
  }
  close() { this.db.close(); }
}
