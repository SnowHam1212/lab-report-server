import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, test } from 'node:test';
import { FORGOTTEN_AFTER } from '../src/presence.ts';
import { MINUTE } from '../src/time.ts';
import { createWeb } from '../src/web.ts';
import { setup } from './fake-slack.ts';

const SECRET = 'test-secret-0123456789';
let s: Awaited<ReturnType<typeof setup>>, web: ReturnType<typeof createWeb>, base: string;
beforeEach(async () => {
  s = await setup();
  web = createWeb({ tagSecret: SECRET, secure: true, presence: s.presence, devices: s.devices, now: () => s.clock.now });
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
});
afterEach(() => { s.close(); web.close(); });

const tap = (cookie = '') => fetch(`${base}/t/${SECRET}/tap`, { method: 'POST', headers: { cookie } });
async function register(user: string) {
  const res = await tap();
  const cookie = res.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly; SameSite=Lax; Secure/);
  await s.dm(user, ((await res.json()) as any).code);
  return cookie.split(';')[0]!;
}

test('番号をSlackに送ると登録され、かざすたびに入室と退室が切り替わる', async () => {
  const cookie = await register('U1');
  assert.equal(s.reports.get(1), undefined, '番号は報告にならない');
  const at = async () => ((await (await tap(cookie)).json()) as any).inside;
  assert.equal(await at(), true);
  s.clock.now += 5000;
  assert.equal(await at(), true, '続けて2回読んでも退室にならない');
  s.clock.now += 60 * MINUTE;
  assert.equal(await at(), false);
});

test('ページを開いただけでは記録されない', async () => {
  const cookie = await register('U1');
  await fetch(`${base}/t/${SECRET}`, { headers: { cookie } });
  await fetch(`${base}/me`, { headers: { cookie } });
  assert.equal(s.presence.recent('U1').length, 0);
});

test('取り消しは5分以内だけ', async () => {
  const cookie = await register('U1');
  const undo = () => fetch(`${base}/me/undo`, { method: 'POST', headers: { cookie } });
  await tap(cookie); await undo();
  assert.equal(s.presence.recent('U1').length, 0);
  await tap(cookie); s.clock.now += 6 * MINUTE; await undo();
  assert.equal(s.presence.recent('U1').length, 1);
});

test('退室を忘れた翌日は、入室として記録される', async () => {
  const cookie = await register('U1');
  await tap(cookie);
  s.clock.now += FORGOTTEN_AFTER + MINUTE;
  assert.equal(((await (await tap(cookie)).json()) as any).inside, true);
  assert.deepEqual(s.presence.recent('U1').map((v) => v.unknown_exit), [0, 1]);
});

test('合言葉が違うURL、期限切れや使用済みの番号は使えない', async () => {
  assert.equal((await fetch(`${base}/t/wrong/tap`, { method: 'POST' })).status, 404);
  const { code } = (await (await tap()).json()) as any;
  s.clock.now += 11 * MINUTE;
  assert.equal(s.devices.claim(code, 'U1', s.clock.now), false);
  const second = ((await (await tap()).json()) as any).code;
  assert.equal(s.devices.claim(second, 'U1', s.clock.now), true);
  assert.equal(s.devices.claim(second, 'U2', s.clock.now), false);
});
