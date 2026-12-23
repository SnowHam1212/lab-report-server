import type { webApi } from '@slack/bolt';
import { getMember, type Db, type Member } from './db.ts';
import { reportCard } from './views.ts';
import { dayKey, hhmm, MINUTE, monthDay } from './time.ts';

export interface SlackFile { id: string; name: string; mimetype: string; size: number }
export type Status = 'draft' | 'posting' | 'posted' | 'auto_posted' | 'skipped' | 'discarded' | 'canceled';
export interface Report {
  id: number; user_id: string; source: 'phone' | 'pc'; period_start: number; period_end: number | null;
  text: string; evidence: string | null; files: SlackFile[]; status: Status; due_at: number | null;
  dm_channel: string | null; dm_ts: string | null; post_ts: string | null; posted_at: number | null;
  posted_files: string[]; note: string | null;
}
export interface NewReport {
  user: string; source: 'phone' | 'pc'; text: string; start: number; end?: number;
  files?: SlackFile[]; evidence?: string; key?: string;
}
export type FetchFile = (id: string) => Promise<{ name: string; data: Buffer }>;

export const isPosted = (r: Report) => r.status === 'posted' || r.status === 'auto_posted';
export const periodLabel = (r: Report) =>
  r.period_end ? `${hhmm(r.period_start)}〜${hhmm(r.period_end)}` : hhmm(r.period_start);

export class Reports {
  private threads = new Map<string, Promise<string>>();

  constructor(
    private db: Db,
    private slack: webApi.WebClient,
    private channel: string,
    private fetchFile: FetchFile,
    private now: () => number = Date.now,
  ) {}

  get(id: number): Report | undefined {
    const row = this.db.prepare('SELECT * FROM reports WHERE id = ?').get(id) as any;
    return row && { ...row, files: JSON.parse(row.files), posted_files: JSON.parse(row.posted_files) };
  }

  async ensureMember(user: string): Promise<Member> {
    const known = getMember(this.db, user);
    if (known) return known;
    const { user: u } = await this.slack.users.info({ user });
    const name = u?.profile?.display_name || u?.real_name || u?.name || user;
    this.db.prepare('INSERT OR IGNORE INTO members (user_id, name) VALUES (?, ?)').run(user, name);
    return getMember(this.db, user)!;
  }

  /** 報告を受け取る。「確認する」人には下書きをDMで送り、「確認しない」人の分はすぐ投稿する */
  async create(input: NewReport): Promise<Report | null> {
    const member = await this.ensureMember(input.user);
    const due = member.on_silence === 'hold' || !member.confirm ? null : this.now() + member.wait_minutes * MINUTE;
    const r = this.db.prepare(`INSERT OR IGNORE INTO reports (user_id, source, source_key, period_start, period_end, text, evidence, files, due_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(input.user, input.source, input.key ?? null, input.start, input.end ?? null,
      input.text, input.evidence ?? null, JSON.stringify(input.files ?? []), due);
    if (!r.changes) return null;
    const id = Number(r.lastInsertRowid);
    if (member.confirm) await this.refreshCard(id);
    else await this.post(id, 'auto_posted');
    return this.get(id)!;
  }

  /** 下書きを投稿する。ボタンと自動投稿が同時に来ても1回だけ動く */
  async post(id: number, as: 'posted' | 'auto_posted', text?: string): Promise<boolean> {
    if (!this.move(id, 'draft', 'posting')) return false;
    if (text !== undefined) this.recordEdit(id, text);
    const r = this.get(id)!;
    const posted: string[] = [];
    let note: string | null = null;
    try {
      const thread_ts = await this.dayThread(r.user_id, r.period_start);
      const res = await this.slack.chat.postMessage({
        channel: this.channel, thread_ts, text: postText(r), unfurl_links: false, unfurl_media: false,
      });
      this.db.prepare('UPDATE reports SET post_ts = ?, posted_at = ? WHERE id = ?').run(res.ts!, this.now(), id);
      const failed: string[] = [];
      for (const f of r.files) {
        try {
          const { name, data } = await this.fetchFile(f.id);
          const up = await this.slack.filesUploadV2({ channel_id: this.channel, thread_ts, file: data, filename: name, title: name }) as any;
          posted.push(...(up.files ?? []).flatMap((x: any) => x.files ?? []).map((x: any) => x.id as string));
        } catch (e) {
          console.error(`添付を投稿できませんでした (report ${id}, file ${f.id})`, e);
          failed.push(f.name);
        }
      }
      if (failed.length) note = `⚠️ 投稿できなかった添付があります：${failed.join('、')}`;
    } catch (e) {
      console.error(`投稿に失敗しました (report ${id})`, e);
      this.db.prepare(`UPDATE reports SET status = 'draft', due_at = NULL, note = ? WHERE id = ?`)
        .run('⚠️ 投稿に失敗しました。もう一度「投稿」を押してください。', id);
      await this.refreshCard(id);
      return false;
    }
    this.db.prepare('UPDATE reports SET status = ?, due_at = NULL, posted_files = ?, note = ? WHERE id = ?')
      .run(as, JSON.stringify(posted), note, id);
    await this.refreshCard(id);
    return true;
  }

  async skip(id: number) {
    if (this.move(id, 'draft', 'skipped')) await this.refreshCard(id);
  }

  canUndo(r: Report) {
    const m = getMember(this.db, r.user_id)!;
    return isPosted(r) && this.now() - r.posted_at! < m.undo_minutes * MINUTE;
  }

  /** 修正画面の送信。下書きなら直して投稿し、投稿済みなら投稿を書き換える */
  async edit(id: number, text: string) {
    const r = this.get(id)!;
    if (r.status === 'draft') return void (await this.post(id, 'posted', text));
    if (!this.canUndo(r)) return void (await this.refreshCard(id));
    await this.slack.chat.update({ channel: this.channel, ts: r.post_ts!, text: postText({ ...r, text }) });
    this.recordEdit(id, text);
    await this.refreshCard(id);
  }

  async cancel(id: number) {
    const r = this.get(id)!;
    if (this.canUndo(r) && this.move(id, r.status, 'canceled')) {
      const remove = async (what: string, run: () => Promise<unknown>) => {
        try { await run(); return true; } catch (e: any) {
          if (['message_not_found', 'file_not_found', 'file_deleted'].includes(e?.data?.error)) return true;
          console.error(`${what}を削除できませんでした (report ${id})`, e);
          return false;
        }
      };
      const results = [await remove('投稿', () => this.slack.chat.delete({ channel: this.channel, ts: r.post_ts! }))];
      for (const file of r.posted_files) results.push(await remove('添付', () => this.slack.files.delete({ file })));
      if (results.includes(false)) {
        this.db.prepare('UPDATE reports SET status = ?, note = ? WHERE id = ?')
          .run(r.status, '⚠️ 一部を取り消せませんでした。もう一度お試しください。', id);
      } else this.db.prepare('UPDATE reports SET note = NULL WHERE id = ?').run(id);
    }
    await this.refreshCard(id);
  }

  /** 定期処理：待ち時間を過ぎた下書きを、本人の設定どおりに処理する */
  async runDue() {
    const rows = this.db.prepare(`SELECT r.id, m.on_silence FROM reports r JOIN members m USING (user_id)
      WHERE r.status = 'draft' AND r.due_at <= ? ORDER BY r.due_at`).all(this.now()) as unknown as { id: number; on_silence: string }[];
    for (const { id, on_silence } of rows) {
      if (on_silence === 'post') await this.post(id, 'auto_posted');
      else if (on_silence === 'discard' && this.move(id, 'draft', 'discarded')) await this.refreshCard(id);
    }
  }

  /** 投稿の途中でサーバーが止まった分。二重投稿を避けるため、自動では送り直さず本人に確認する */
  async recover() {
    const rows = this.db.prepare(`SELECT id FROM reports WHERE status = 'posting'`).all() as unknown as { id: number }[];
    for (const { id } of rows) {
      this.db.prepare(`UPDATE reports SET status = 'draft', due_at = NULL, note = ? WHERE id = ?`)
        .run('⚠️ 投稿の途中で止まりました。スレッドに出ていなければ「投稿」を押してください。', id);
      await this.refreshCard(id);
    }
  }

  private move(id: number, from: Status, to: Status) {
    return Number(this.db.prepare('UPDATE reports SET status = ? WHERE id = ? AND status = ?').run(to, id, from).changes) === 1;
  }

  private recordEdit(id: number, text: string) {
    const before = this.get(id)!.text;
    if (before === text) return;
    this.db.prepare('INSERT INTO edits (report_id, before, after, at) VALUES (?, ?, ?, ?)').run(id, before, text, this.now());
    this.db.prepare('UPDATE reports SET text = ? WHERE id = ?').run(text, id);
  }

  /** 作業した日の親メッセージ。同時に2件来ても1つだけ作る */
  private dayThread(user: string, at: number): Promise<string> {
    const day = dayKey(at);
    const saved = this.db.prepare('SELECT ts FROM day_threads WHERE user_id = ? AND day = ?').get(user, day);
    if (saved) return Promise.resolve(saved.ts as string);
    const key = `${user}/${day}`;
    let pending = this.threads.get(key);
    if (!pending) {
      pending = (async () => {
        const name = getMember(this.db, user)!.name.replace(/[&<>]/g, '');
        const res = await this.slack.chat.postMessage({ channel: this.channel, text: `📋 ${name}さんの稼働報告（${monthDay(at)}）` });
        this.db.prepare('INSERT INTO day_threads (user_id, day, ts) VALUES (?, ?, ?)').run(user, day, res.ts!);
        return res.ts!;
      })().finally(() => this.threads.delete(key));
      this.threads.set(key, pending);
    }
    return pending;
  }

  /** 本人のDMにあるカードを、今の状態に合わせて作るか書き換える */
  async refreshCard(id: number) {
    const r = this.get(id)!;
    const card = reportCard(r, this.canUndo(r));
    try {
      if (r.dm_ts) return void (await this.slack.chat.update({ channel: r.dm_channel!, ts: r.dm_ts, ...card }));
      const dm = (await this.slack.conversations.open({ users: r.user_id })).channel!.id!;
      const res = await this.slack.chat.postMessage({ channel: dm, ...card });
      this.db.prepare('UPDATE reports SET dm_channel = ?, dm_ts = ? WHERE id = ?').run(dm, res.ts!, id);
    } catch (e) {
      console.error(`DMのカードを更新できませんでした (report ${id})`, e);
      // 本人に見えていない下書きを、勝手に投稿しない
      if (!r.dm_ts) this.db.prepare('UPDATE reports SET due_at = NULL WHERE id = ?').run(id);
    }
  }
}

const postText = (r: Report) => `${periodLabel(r)}${r.source === 'phone' ? ' 📱' : ''}\n${r.text || attachmentLabel(r)}`;
export const attachmentLabel = (r: Report) => {
  const videos = r.files.filter((f) => f.mimetype.startsWith('video/')).length;
  const images = r.files.filter((f) => f.mimetype.startsWith('image/')).length;
  const others = r.files.length - videos - images;
  return [images && `写真${images}枚`, videos && `動画${videos}本`, others && `ファイル${others}件`].filter(Boolean).join('・');
};
