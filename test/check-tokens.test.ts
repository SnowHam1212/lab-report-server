import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { checkTokens } from '../src/check-tokens.ts';

test('どちらのトークンが原因かを、値を出さずに知らせる', async () => {
  const server = createServer((req, res) => {
    const ok = req.url!.endsWith('auth.test');
    res.setHeader('content-type', 'application/json').end(JSON.stringify(ok ? { ok } : { ok, error: 'invalid_auth' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/`;
  const bot = 'xoxb-' + 'a'.repeat(40), app = 'xapp-' + 'b'.repeat(40);
  const rejected = await checkTokens(bot, app, url);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0]!, /^SLACK_APP_TOKEN がSlackに認められませんでした（invalid_auth）/);
  assert.doesNotMatch(rejected[0]!, /bbbb/);
  const swapped = await checkTokens(app, bot, url);
  assert.equal(swapped.length, 2);
  assert.match((await checkTokens('xoxb-...', app, url))[0]!, /短すぎる/);
  server.close();
});
