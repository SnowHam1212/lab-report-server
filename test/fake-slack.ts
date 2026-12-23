import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import bolt from '@slack/bolt';
import { openDb } from '../src/db.ts';
import { Devices } from '../src/devices.ts';
import { PresenceLog } from '../src/presence.ts';
import { Reports } from '../src/reports.ts';
import { registerSlack } from '../src/slack.ts';

export const CHANNEL = 'C0PROGRESS';

/** Slack APIの代わりに呼び出しを記録するサーバー。BoltとWebClientは本物を通す */
export async function setup() {
  const calls: { method: string; args: any }[] = [];
  const fail = new Map<string, string>();
  const clock = { now: Date.parse('2026-12-23T16:00:00+09:00') };
  let n = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const method = req.url!.split('/').pop()!.split('?')[0]!;
    const raw = Buffer.concat(chunks).toString();
    let args: any = {};
    if (method === 'upload') args = { bytes: chunks.reduce((s, c) => s + c.length, 0) };
    else for (const [k, v] of new URLSearchParams(raw)) { try { args[k] = /^[[{]/.test(v) ? JSON.parse(v) : v; } catch { args[k] = v; } }
    calls.push({ method, args });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const reply: Record<string, () => any> = {
      'users.info': () => ({ user: { profile: { display_name: `名前${args.user}` } } }),
      'conversations.open': () => ({ channel: { id: `D${args.users}` } }),
      'chat.postMessage': () => ({ ts: `${1000 + ++n}.000100`, channel: args.channel }),
      'files.getUploadURLExternal': () => ({ upload_url: `${base}/upload`, file_id: `F${++n}` }),
      'files.completeUploadExternal': () => ({ files: args.files }),
    };
    const error = fail.get(method);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(error ? { ok: false, error } : { ok: true, ...reply[method]?.() }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const slackApiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;

  const app = new bolt.App({
    authorize: async () => ({ botToken: 'xoxb-test', botId: 'B1', botUserId: 'UBOT' }),
    receiver: { init() {}, start: async () => {}, stop: async () => {} } as any,
    clientOptions: { slackApiUrl, retryConfig: { retries: 0 } },
  });
  const db = openDb(':memory:');
  const now = () => clock.now;
  const reports = new Reports(db, app.client, CHANNEL, async (id) => ({ name: `${id}.jpg`, data: Buffer.from('image') }), now);
  const presence = new PresenceLog(db);
  const devices = new Devices(db);
  registerSlack(app, { reports, presence, devices, now });

  const send = async (body: any) => {
    const acks: any[] = [];
    await app.processEvent({ body: { team_id: 'T1', ...body }, ack: async (r?: any) => { acks.push(r); } } as any);
    return acks;
  };
  let ts = 0;
  return {
    calls, fail, clock, db, reports, presence, devices,
    close: () => server.close(),
    of: (method: string) => calls.filter((c) => c.method === method).map((c) => c.args),
    channelPosts: () => calls.filter((c) => c.method === 'chat.postMessage' && c.args.channel === CHANNEL).map((c) => c.args),
    dm: (user: string, text: string, extra: any = {}) => send({
      type: 'event_callback',
      event: { type: 'message', channel_type: 'im', channel: `D${user}`, user, text, ts: `${clock.now / 1000 + ++ts / 1000}`, ...extra },
    }),
    event: (event: any) => send({ type: 'event_callback', event }),
    press: (user: string, action_id: string, value: string | number) => send({
      type: 'block_actions', user: { id: user }, team: { id: 'T1' }, trigger_id: 'TR1',
      actions: [{ type: 'button', action_id, block_id: 'b', value: String(value) }],
    }),
    submit: (user: string, id: number, text: string | null) => send({
      type: 'view_submission', user: { id: user }, team: { id: 'T1' },
      view: { type: 'modal', callback_id: 'report_edit_submit', private_metadata: String(id), state: { values: { body: { text: { type: 'plain_text_input', value: text } } } } },
    }),
  };
}
