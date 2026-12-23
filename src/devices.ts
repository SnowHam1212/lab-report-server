import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { Db } from './db.ts';
import { MINUTE } from './time.ts';

const CODE_LIFETIME = 10 * MINUTE;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** NFCタグのページを開いたスマホと、Slackのメンバーとの対応 */
export class Devices {
  constructor(private db: Db) {}

  owner(token: string | undefined): string | null {
    if (!token) return null;
    const row = this.db.prepare('SELECT user_id FROM devices WHERE token_hash = ?').get(hash(token));
    return (row?.user_id as string | null | undefined) ?? null;
  }

  /** 新しいスマホに登録番号を発行する */
  begin(now: number): { token: string; code: string } {
    this.db.prepare('DELETE FROM devices WHERE user_id IS NULL AND code_expires < ?').run(now);
    const token = randomBytes(32).toString('base64url');
    for (;;) {
      const code = String(randomInt(1_000_000)).padStart(6, '0');
      const r = this.db.prepare('INSERT OR IGNORE INTO devices (token_hash, code, code_expires) VALUES (?, ?, ?)')
        .run(hash(token), code, now + CODE_LIFETIME);
      if (r.changes) return { token, code };
    }
  }

  /** Slackで番号を送った人を、そのスマホの持ち主にする */
  claim(code: string, user: string, now: number): boolean {
    return Number(this.db.prepare('UPDATE devices SET user_id = ?, code = NULL WHERE code = ? AND user_id IS NULL AND code_expires >= ?')
      .run(user, code, now).changes) === 1;
  }
}
