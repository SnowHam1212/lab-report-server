import type { Db } from './db.ts';
import type { Reports } from './reports.ts';
import { escapeText } from './text.ts';
import { MINUTE } from './time.ts';

const DAY = 24 * 60 * MINUTE;
/** 仕様書の仮の値。未決事項が決まったら変える */
export const RAW_LOG_DAYS = 7;
const MAX_ATTEMPTS = 3;

export interface WorkLog { start: number; end: number; windows: { app: string; title: string; seconds: number }[]; idleSeconds: number }
export interface SummaryInput { log: WorkLog; recent: string[]; corrections: { before: string; after: string }[] }
/** 報告する作業がなければ null */
export type Summarize = (input: SummaryInput) => Promise<string | null>;

/** PCアプリから届いた値を確かめる。おかしければ null */
export function parseLog(body: any, now: number): WorkLog | null {
  const start = Date.parse(body?.period?.start), end = Date.parse(body?.period?.end);
  if (!(start < end) || end > now + 5 * MINUTE || start < now - RAW_LOG_DAYS * DAY || end - start > DAY) return null;
  if (!Array.isArray(body.windows) || !body.windows.length || body.windows.length > 500) return null;
  const windows: WorkLog['windows'] = [];
  for (const w of body.windows) {
    if (typeof w?.app !== 'string' || typeof w.title !== 'string' || !(w.seconds > 0) || w.seconds > DAY / 1000) return null;
    windows.push({ app: w.app.slice(0, 100), title: w.title.slice(0, 300), seconds: Math.round(w.seconds) });
  }
  windows.sort((a, b) => b.seconds - a.seconds);
  return { start, end, windows, idleSeconds: Math.max(0, Number(body.idleSeconds) || 0) };
}

const duration = (seconds: number) => (seconds < 60 ? `${seconds}秒` : `${Math.round(seconds / 60)}分`);
const appName = (app: string) => app.replace(/\.exe$/i, '');

/** AIを使えないときの報告。ウィンドウ名は本人の確認なしに出さず、アプリ名だけにする */
export function appList(log: WorkLog): string {
  const total = new Map<string, number>();
  for (const w of log.windows) total.set(appName(w.app), (total.get(appName(w.app)) ?? 0) + w.seconds);
  const top = [...total].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return `PC作業：${top.map(([app, s]) => `${app}（${duration(s)}）`).join('、')}`;
}

const evidence = (log: WorkLog) => log.windows.slice(0, 25).map((w) => `${appName(w.app)}: ${w.title.slice(0, 90)}（${duration(w.seconds)}）`).join('\n');

export class WorkLogs {
  constructor(private db: Db, private reports: Reports, private summarize: Summarize | null, private now: () => number = Date.now) {}

  /** 同じ期間が2回届いても1件だけ残す */
  add(user: string, log: WorkLog) {
    this.db.prepare('INSERT OR IGNORE INTO logs (user_id, start, end, body) VALUES (?, ?, ?, ?)').run(user, log.start, log.end, JSON.stringify(log));
  }

  async run() {
    const rows = this.db.prepare(`SELECT * FROM logs WHERE status = 'pending' AND next_at <= ? ORDER BY start LIMIT 50`).all(this.now()) as unknown as
      { id: number; user_id: string; body: string; attempts: number }[];
    for (const row of rows) await this.process(row);
    this.purge();
  }

  private async process(row: { id: number; user_id: string; body: string; attempts: number }) {
    const log = JSON.parse(row.body) as WorkLog;
    let text: string | null;
    if (!this.summarize) text = appList(log);
    else {
      try {
        text = await this.summarize({
          log,
          recent: (this.db.prepare(`SELECT text FROM reports WHERE user_id = ? AND status IN ('posted', 'auto_posted') AND period_start >= ? ORDER BY period_start DESC LIMIT 3`)
            .all(row.user_id, log.start - DAY) as unknown as { text: string }[]).map((r) => r.text).reverse(),
          corrections: this.db.prepare(`SELECT e.before, e.after FROM edits e JOIN reports r ON r.id = e.report_id
            WHERE r.user_id = ? AND r.source = 'pc' ORDER BY e.at DESC LIMIT 5`).all(row.user_id) as unknown as SummaryInput['corrections'],
        });
      } catch (e: any) {
        console.error(`AIの要約に失敗しました (log ${row.id}): ${e?.message ?? e}`);
        if (row.attempts + 1 < MAX_ATTEMPTS) {
          this.db.prepare('UPDATE logs SET attempts = attempts + 1, next_at = ? WHERE id = ?').run(this.now() + (row.attempts + 1) * MINUTE, row.id);
          return;
        }
        text = appList(log);
      }
    }
    if (text) {
      await this.reports.create({
        user: row.user_id, source: 'pc', text: escapeText(text), start: log.start, end: log.end, evidence: evidence(log), key: `log/${row.id}`,
      });
    }
    this.db.prepare('UPDATE logs SET status = ? WHERE id = ?').run(text ? 'done' : 'skipped', row.id);
  }

  /** 期限を過ぎた生のログと、そこから作った「根拠」を消す */
  private purge() {
    const limit = this.now() - RAW_LOG_DAYS * DAY;
    this.db.prepare('DELETE FROM logs WHERE end < ?').run(limit);
    this.db.prepare('UPDATE reports SET evidence = NULL WHERE evidence IS NOT NULL AND period_end < ?').run(limit);
  }
}
