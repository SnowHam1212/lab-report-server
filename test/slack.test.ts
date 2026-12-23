import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { MINUTE } from '../src/time.ts';
import { setup } from './fake-slack.ts';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(() => s.close());
const jpg = { id: 'FA', name: 'a.jpg', mimetype: 'image/jpeg', size: 10 };
const mov = { id: 'FB', name: 'b.mov', mimetype: 'video/quicktime', size: 10 };

test('DMの一言が下書きになり、「投稿」で今日のスレッドに載る', async () => {
  await s.dm('U1', 'タップ加工が終わった');
  assert.equal(s.channelPosts().length, 0);
  assert.equal(s.of('chat.postMessage')[0].channel, 'DU1');
  await s.press('U1', 'report_post', 1);
  const [parent, reply] = s.channelPosts();
  assert.equal(parent.text, '📋 名前U1さんの稼働報告（12/23）');
  assert.match(reply.text, /^16:00 📱\nタップ加工が終わった$/);
  assert.equal(reply.thread_ts, '1002.000100');
  assert.match(s.of('chat.update').at(-1).text, /投稿しました/);
});

test('写真と動画だけの報告も、同じスレッドに添付される', async () => {
  await s.dm('U1', '', { subtype: 'file_share', files: [jpg, mov] });
  await s.press('U1', 'report_post', 1);
  assert.match(s.channelPosts()[1].text, /写真1枚・動画1本/);
  const done = s.of('files.completeUploadExternal');
  assert.equal(done.length, 2);
  assert.equal(done[0].thread_ts, s.channelPosts()[1].thread_ts);
  assert.equal(s.reports.get(1)!.posted_files.length, 2);
  await s.press('U1', 'report_cancel', 1);
  assert.equal(s.of('files.delete').length, 2);
  assert.equal(s.of('chat.delete').length, 1);
  assert.equal(s.reports.get(1)!.status, 'canceled');
});

test('添付だけ失敗したら、本文は投稿したまま本人に知らせる', async () => {
  s.fail.set('files.getUploadURLExternal', 'boom');
  await s.dm('U1', '実験', { subtype: 'file_share', files: [jpg] });
  await s.press('U1', 'report_post', 1);
  assert.equal(s.reports.get(1)!.status, 'posted');
  assert.match(JSON.stringify(s.of('chat.update').at(-1).blocks), /投稿できなかった添付があります：a.jpg/);
});

test('投稿に失敗したら下書きに戻り、もう一度投稿できる', async () => {
  await s.dm('U1', '実験');
  s.fail.set('chat.postMessage', 'not_in_channel');
  await s.press('U1', 'report_post', 1);
  assert.equal(s.reports.get(1)!.status, 'draft');
  s.fail.clear();
  await s.press('U1', 'report_post', 1);
  assert.equal(s.reports.get(1)!.status, 'posted');
});

test('同時に2回押しても、スレッドも投稿も重複しない', async () => {
  await s.dm('U1', '一'); await s.dm('U1', '二');
  await Promise.all([s.press('U1', 'report_post', 1), s.press('U1', 'report_post', 1), s.press('U1', 'report_post', 2)]);
  assert.equal(s.channelPosts().filter((p) => !p.thread_ts).length, 1);
  assert.equal(s.channelPosts().filter((p) => p.thread_ts).length, 2);
});

test('Slackから同じメッセージが2回届いても、下書きは1件', async () => {
  await s.dm('U1', '一', { ts: '1.1' }); await s.dm('U1', '一', { ts: '1.1' });
  assert.equal(s.reports.get(2), undefined);
});

test('反応がなければ10分後に自動投稿。破棄とためておく設定にも従う', async () => {
  for (const u of ['U1', 'U2', 'U3']) await s.reports.ensureMember(u);
  s.db.exec(`UPDATE members SET on_silence='discard' WHERE user_id='U2'; UPDATE members SET on_silence='hold' WHERE user_id='U3'`);
  for (const u of ['U1', 'U2', 'U3']) await s.dm(u, '作業');
  s.clock.now += 9 * MINUTE; await s.reports.runDue();
  assert.equal(s.channelPosts().length, 0);
  s.clock.now += MINUTE; await s.reports.runDue();
  assert.deepEqual([1, 2, 3].map((i) => s.reports.get(i)!.status), ['auto_posted', 'discarded', 'draft']);
});

test('「確認しない」設定の人は、すぐ投稿される', async () => {
  await s.reports.ensureMember('U1');
  s.db.exec('UPDATE members SET confirm = 0');
  await s.dm('U1', '作業');
  assert.equal(s.reports.get(1)!.status, 'auto_posted');
});

test('修正：下書きは直して投稿、投稿済みは30分以内だけ書き換え', async () => {
  await s.dm('U1', 'A &amp; B');
  await s.press('U1', 'report_edit', 1);
  assert.equal(s.of('views.open')[0].view.blocks[0].element.initial_value, 'A & B');
  await s.submit('U1', 1, 'A & C <x>');
  assert.match(s.channelPosts()[1].text, /A &amp; C &lt;x&gt;$/);
  await s.submit('U1', 1, 'D');
  assert.match(s.of('chat.update').find((a) => a.channel === 'C0PROGRESS').text, /\nD$/);
  s.clock.now += 31 * MINUTE;
  await s.submit('U1', 1, 'E');
  await s.press('U1', 'report_cancel', 1);
  assert.equal(s.reports.get(1)!.text, 'D');
  assert.equal(s.of('chat.delete').length, 0);
  assert.equal(s.db.prepare('SELECT count(*) c FROM edits').get()!.c, 2);
});

test('空の修正は送信できない', async () => {
  await s.dm('U1', '一');
  assert.equal((await s.submit('U1', 1, null))[0].response_action, 'errors');
});

test('他人の報告は操作できない', async () => {
  await s.dm('U1', '一');
  await s.press('U2', 'report_post', 1); await s.press('U2', 'report_skip', 1); await s.submit('U2', 1, 'x');
  assert.equal(s.reports.get(1)!.status, 'draft');
});

test('@channel を送っても全員に通知しない', async () => {
  await s.dm('U1', '<!channel> 完了 <@U2>');
  await s.press('U1', 'report_post', 1);
  assert.doesNotMatch(s.channelPosts()[1].text, /<!/);
  assert.match(s.channelPosts()[1].text, /<@U2>/);
  await s.submit('U1', 1, '<!here> <@U2> <https://example.com/a?b=1&c=2>');
  const t = s.of('chat.update').filter((a) => a.channel === 'C0PROGRESS').at(-1).text;
  assert.match(t, /&lt;!here&gt; <@U2> <https:\/\/example.com\/a\?b=1&amp;c=2>$/);
});

test('大きすぎる動画と長すぎる文は受け取らず、理由を返す', async () => {
  await s.dm('U1', '', { subtype: 'file_share', files: [{ ...mov, size: 300 * 1024 * 1024 }] });
  await s.dm('U1', 'あ'.repeat(3000));
  assert.equal(s.reports.get(1), undefined);
  assert.equal(s.of('chat.postMessage').length, 2);
});

test('途中で止まった投稿は、自動で送り直さず本人に確認する', async () => {
  await s.dm('U1', '一');
  s.db.exec(`UPDATE reports SET status = 'posting'`);
  await s.reports.recover();
  s.clock.now += 60 * MINUTE; await s.reports.runDue();
  assert.equal(s.channelPosts().length, 0);
  assert.equal(s.reports.get(1)!.status, 'draft');
});

test('ホーム画面のボタンで入退室し、在室者が表示される', async () => {
  await s.press('U1', 'presence_enter', '-');
  await s.event({ type: 'app_home_opened', user: 'U2', tab: 'home', channel: 'DU2' });
  const home = JSON.stringify(s.of('views.publish').at(-1).view);
  assert.match(home, /今ラボにいる人（1人）/); assert.match(home, /名前U1（16:00〜）/);
  await s.press('U1', 'presence_leave', '-');
  assert.equal(s.presence.inside(s.clock.now).length, 0);
});
