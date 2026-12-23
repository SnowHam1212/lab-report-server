import type { App } from '@slack/bolt';
import type { Devices } from './devices.ts';
import type { PresenceLog } from './presence.ts';
import type { FetchFile, Reports, SlackFile } from './reports.ts';
import { fromInput, MAX_TEXT, neutralize } from './text.ts';
import { editModal, evidenceModal, homeView } from './views.ts';

const MAX_FILE_MB = 200;

export function registerSlack(app: App, deps: { reports: Reports; presence: PresenceLog; devices: Devices; now?: () => number }) {
  const { reports, presence, devices, now = Date.now } = deps;
  const publishHome = (user: string) => app.client.views.publish({ user_id: user, view: homeView(user, presence, now()) });

  app.event('app_home_opened', async ({ event }) => {
    if (event.tab !== 'home') return;
    await reports.ensureMember(event.user);
    await publishHome(event.user);
  });

  app.message(async ({ message, say }) => {
    const m = message as any;
    if (m.channel_type !== 'im' || m.bot_id || !m.user || (m.subtype && m.subtype !== 'file_share')) return;
    const text = neutralize((m.text ?? '').trim());
    const files: SlackFile[] = (m.files ?? []).map((f: any) => ({
      id: f.id, name: f.name ?? f.title ?? 'file', mimetype: f.mimetype ?? '', size: f.size ?? 0,
    }));

    const code = text.normalize('NFKC').replace(/[\s-]/g, '');
    if (!files.length && /^\d{6}$/.test(code)) {
      await reports.ensureMember(m.user);
      await say(devices.claim(code, m.user, now())
        ? '📱 スマホを登録しました。ブラウザの画面に戻ると、入退室が記録されます。身に覚えのない番号なら、管理者に知らせてください。'
        : 'この番号は使えません。タグをもう一度かざして、新しい番号を送ってください。');
      return;
    }
    if (!text && !files.length) return;
    if (text.length > MAX_TEXT) return void (await say(`長すぎるため受け取れませんでした。${MAX_TEXT}文字以内に分けて送ってください。`));
    const big = files.filter((f) => f.size > MAX_FILE_MB * 1024 * 1024);
    if (big.length) return void (await say(`${big.map((f) => f.name).join('、')} は${MAX_FILE_MB}MBを超えるため受け取れません。短く切って送ってください。`));

    await reports.create({ user: m.user, source: 'phone', text, files, start: Math.floor(Number(m.ts) * 1000), key: `${m.channel}/${m.ts}` });
  });

  /** ボタンの値から報告を探す。他人の報告は操作できない */
  const own = (body: any, value: string | undefined) => {
    const r = reports.get(Number(value));
    return r && r.user_id === body.user.id ? r : undefined;
  };
  const onReport = (id: string, run: (r: NonNullable<ReturnType<typeof own>>, trigger: string) => Promise<unknown>) =>
    app.action(id, async ({ ack, body, action }) => {
      await ack();
      const r = own(body, (action as any).value);
      if (r) await run(r, (body as any).trigger_id);
    });

  onReport('report_post', (r) => reports.post(r.id, 'posted'));
  onReport('report_skip', (r) => reports.skip(r.id));
  onReport('report_cancel', (r) => reports.cancel(r.id));
  onReport('report_evidence', (r, trigger_id) => app.client.views.open({ trigger_id, view: evidenceModal(r) }));
  onReport('report_edit', (r, trigger_id) =>
    r.status === 'draft' || reports.canUndo(r) ? app.client.views.open({ trigger_id, view: editModal(r) }) : reports.refreshCard(r.id));

  app.view('report_edit_submit', async ({ ack, body, view }) => {
    const r = own(body, view.private_metadata);
    const text = fromInput(view.state.values.body?.text?.value ?? '');
    if (r && !text && !r.files.length) return void (await ack({ response_action: 'errors', errors: { body: '内容を入力してください' } }));
    await ack();
    if (r) await reports.edit(r.id, text);
  });

  for (const [id, run] of [['presence_enter', 'enter'], ['presence_leave', 'leave']] as const) {
    app.action(id, async ({ ack, body }) => {
      await ack();
      await reports.ensureMember(body.user.id);
      presence[run](body.user.id, now());
      await publishHome(body.user.id);
    });
  }
  return { publishHome };
}

/** Slackに置かれた添付を取ってくる */
export const slackFileFetcher = (app: App, token: string): FetchFile => async (id) => {
  const { file } = await app.client.files.info({ file: id });
  const url = new URL(file?.url_private_download ?? file?.url_private ?? '');
  // トークンをSlack以外に送らない
  if (url.protocol !== 'https:' || url.hostname !== 'files.slack.com') throw new Error(`Slack以外の場所にあるファイルです: ${url.hostname}`);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  // 権限が足りないと、Slackは200でログイン画面のHTMLを返す
  if (!res.ok || (res.headers.get('content-type')?.startsWith('text/html') && file?.mimetype !== 'text/html')) {
    throw new Error(`ファイルを取得できません (${res.status})。files:read の権限を確認してください`);
  }
  return { name: file?.name ?? 'file', data: Buffer.from(await res.arrayBuffer()) };
};
