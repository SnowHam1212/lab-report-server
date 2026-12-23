import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { createSummarizer } from '../src/summarize.ts';
import { MINUTE } from '../src/time.ts';
import { createWeb } from '../src/web.ts';
import { WorkLogs, type Summarize, type SummaryInput } from '../src/worklogs.ts';
import { setup } from './fake-slack.ts';

let s: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof createWeb>, base: string, logs: WorkLogs;
let ai: Summarize; let asked: SummaryInput[];
beforeEach(async () => {
  s = await setup(); asked = [];
  ai = async (i) => { asked.push(i); return '[sensor] 前処理を修正 <!channel>'; };
  logs = new WorkLogs(s.db, s.reports, (i) => ai(i), () => s.clock.now);
  const now = () => s.clock.now;
  web = createWeb({ tagSecret: '', secure: false, presence: s.presence, devices: s.devices, now, api: { db: s.db, devices: s.devices, logs, reportMinutes: 20, now } });
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
});
afterEach(() => { s.close(); web.close(); });

const api = (path: string, token = '', body?: unknown) => fetch(base + path, {
  method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined,
});
async function register(user = 'U1') {
  const { token, code } = (await (await api('/api/register', '', {})).json()) as any;
  assert.equal((await api('/api/me', token)).status, 401);
  await s.dm(user, code);
  return token as string;
}
const log = (extra: any = {}) => ({
  period: { start: new Date(s.clock.now - 20 * MINUTE).toISOString(), end: new Date(s.clock.now).toISOString() },
  windows: [{ app: 'chrome.exe', title: 'pandas resample', seconds: 240 }, { app: 'Code.exe', title: 'preprocess.py - sensor', seconds: 840 }], idleSeconds: 100, ...extra,
});

test('PCのログが要約されて下書きになり、放っておくと自動で投稿される', async () => {
  const token = await register();
  assert.deepEqual(await (await api('/api/me', token)).json(), { name: '名前U1', reportMinutes: 20 });
  assert.equal((await api('/api/logs', token, log())).status, 202);
  assert.equal((await api('/api/logs', token, log())).status, 202);
  await logs.run(); await logs.run();
  const r = s.reports.get(1)!;
  assert.equal(r.status, 'draft'); assert.equal(s.reports.get(2), undefined);
  assert.match(r.evidence!, /^Code: preprocess.py - sensor（14分）/);
  s.clock.now += 10 * MINUTE; await s.reports.runDue();
  assert.match(s.channelPosts()[1].text, /^15:40〜16:00\n\[sensor\] 前処理を修正 &lt;!channel&gt;$/);
});

test('直前の報告と修正例をAIに渡す', async () => {
  const token = await register();
  await api('/api/logs', token, log()); await logs.run();
  await s.submit('U1', 1, '直した文');
  s.clock.now += 20 * MINUTE;
  await api('/api/logs', token, log()); await logs.run();
  assert.deepEqual(asked[1]!.recent, ['直した文']);
  assert.equal(asked[1]!.corrections[0]!.after, '直した文');
});

test('報告する作業がなければ、下書きを作らない', async () => {
  const token = await register(); ai = async () => null;
  await api('/api/logs', token, log()); await logs.run();
  assert.equal(s.reports.get(1), undefined);
});

test('AIが3回失敗したら、アプリの一覧だけを下書きにする', async () => {
  const token = await register(); ai = async () => { throw new Error('テスト用の失敗'); };
  await api('/api/logs', token, log());
  await logs.run(); assert.equal(s.reports.get(1), undefined);
  s.clock.now += MINUTE; await logs.run(); s.clock.now += 2 * MINUTE; await logs.run();
  assert.equal(s.reports.get(1)!.text, 'PC作業：Code（14分）、chrome（4分）');
});

test('日付をまたいだ下書きは、作業した日のスレッドに載る', async () => {
  const token = await register();
  s.clock.now = Date.parse('2026-12-24T00:00:00+09:00');
  await api('/api/logs', token, log()); await logs.run();
  s.clock.now += 10 * MINUTE; await s.reports.runDue();
  assert.match(s.channelPosts()[0].text, /12\/23/);
});

test('登録していないPCと、おかしなログは受け付けない', async () => {
  assert.equal((await api('/api/logs', 'nope', log())).status, 401);
  const token = await register();
  for (const bad of [{ windows: [] }, { windows: 'x' }, { period: {} }, { windows: [{ app: 1, title: '', seconds: 5 }] }, { period: { start: '2030-01-01', end: '2030-01-02' } }]) {
    assert.equal((await api('/api/logs', token, log(bad))).status, 400);
  }
});

test('生のログと根拠は7日で消える', async () => {
  const token = await register();
  await api('/api/logs', token, log()); await logs.run();
  s.clock.now += 8 * 24 * 60 * MINUTE; await logs.run();
  assert.equal(s.db.prepare('SELECT count(*) c FROM logs').get()!.c, 0);
  assert.equal(s.reports.get(1)!.evidence, null);
});

test('AIへの依頼の形と、途中で終わった返事の扱い', async () => {
  let sent: any, reply: any;
  const server = createServer(async (req, res) => {
    const c: Buffer[] = []; for await (const x of req) c.push(x as Buffer);
    sent = JSON.parse(Buffer.concat(c).toString());
    res.setHeader('content-type', 'application/json').end(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'x', usage: {}, ...reply }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const run = createSummarizer('k', 'claude-haiku-5-5', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const input = { log: { start: 0, end: 1, idleSeconds: 0, windows: [] }, recent: [], corrections: [] };
  reply = { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '', signature: '' }, { type: 'text', text: '{"has_work":true,"report":" 作業 "}' }] };
  assert.equal(await run(input), '作業');
  assert.equal(sent.model, 'claude-haiku-5-5'); assert.equal(sent.output_config.format.type, 'json_schema');
  reply = { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"has_work":false,"report":""}' }] };
  assert.equal(await run(input), null);
  reply = { stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"has' }] };
  await assert.rejects(run(input), /max_tokens/);
  server.close();
});
