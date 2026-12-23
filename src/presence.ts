import type { Db } from './db.ts';
import { MINUTE } from './time.ts';

/** これより前の入室は「退室の記録忘れ」とみなす */
export const FORGOTTEN_AFTER = 14 * 60 * MINUTE;
/** 続けて2回読み取ったときに、入室と退室が連続で付くのを防ぐ */
const DOUBLE_TAP = MINUTE;
const UNDO_WINDOW = 5 * MINUTE;

export interface Visit { id: number; user_id: string; entered_at: number; left_at: number | null; unknown_exit: number }
export interface Presence { inside: boolean; at: number | null; canUndo: boolean }

export class PresenceLog {
  constructor(private db: Db) {}

  closeForgotten(now: number) {
    this.db.prepare('UPDATE visits SET unknown_exit = 1 WHERE left_at IS NULL AND unknown_exit = 0 AND entered_at < ?')
      .run(now - FORGOTTEN_AFTER);
  }

  private last(user: string) {
    return this.db.prepare('SELECT * FROM visits WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user) as unknown as Visit | undefined;
  }

  status(user: string, now: number): Presence {
    this.closeForgotten(now);
    const v = this.last(user);
    if (!v || v.unknown_exit) return { inside: false, at: null, canUndo: false };
    const at = v.left_at ?? v.entered_at;
    return { inside: v.left_at === null, at, canUndo: now - at < UNDO_WINDOW };
  }

  enter(user: string, now: number): Presence {
    if (!this.status(user, now).inside) this.db.prepare('INSERT INTO visits (user_id, entered_at) VALUES (?, ?)').run(user, now);
    return this.status(user, now);
  }

  leave(user: string, now: number): Presence {
    this.closeForgotten(now);
    this.db.prepare('UPDATE visits SET left_at = ? WHERE user_id = ? AND left_at IS NULL AND unknown_exit = 0').run(now, user);
    return this.status(user, now);
  }

  /** タグをかざしたとき。外にいれば入室、中にいれば退室 */
  tap(user: string, now: number): Presence {
    const s = this.status(user, now);
    if (s.at !== null && now - s.at < DOUBLE_TAP) return s;
    return s.inside ? this.leave(user, now) : this.enter(user, now);
  }

  /** 直前の入室または退室をなかったことにする */
  undo(user: string, now: number): Presence {
    const s = this.status(user, now);
    const v = this.last(user);
    if (v && s.canUndo) {
      if (s.inside) this.db.prepare('DELETE FROM visits WHERE id = ?').run(v.id);
      else this.db.prepare('UPDATE visits SET left_at = NULL WHERE id = ?').run(v.id);
    }
    return this.status(user, now);
  }

  inside(now: number) {
    this.closeForgotten(now);
    return this.db.prepare(`SELECT m.name, v.entered_at FROM visits v JOIN members m USING (user_id)
      WHERE v.left_at IS NULL AND v.unknown_exit = 0 ORDER BY v.entered_at`).all() as unknown as { name: string; entered_at: number }[];
  }

  recent(user: string, limit = 5) {
    return this.db.prepare('SELECT * FROM visits WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(user, limit) as unknown as Visit[];
  }
}
