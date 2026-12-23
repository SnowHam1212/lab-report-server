import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkServerUrl } from '../src/client.ts';
import { mask } from '../src/mask.ts';
import { isExcluded, Recorder } from '../src/recorder.ts';

const rules = { excludedApps: ['LINE'], excludedWords: ['シークレット'] };
const T = Date.parse('2026-12-24T14:20:00+09:00');
const code = { app: 'Code.exe', title: 'main.py - robot' };

test('20分ごとに区切り、アプリと題名ごとの時間をまとめる', () => {
  const r = new Recorder(20); let log = null;
  for (let t = 0; t <= 1200; t += 10) log = r.sample(T + t * 1000, t <= 900 ? code : { app: 'chrome.exe', title: 'docs' }, 0, rules) ?? log;
  assert.deepEqual(log!.period, { start: new Date(T).toISOString(), end: new Date(T + 1200_000).toISOString() });
  assert.deepEqual(log!.windows.map((w) => [w.app, w.seconds]), [['Code.exe', 900], ['chrome.exe', 290]]);
});

test('離席、スリープ、一時停止の時間は作業に数えない', () => {
  const r = new Recorder(20);
  for (let t = 0; t <= 100; t += 10) r.sample(T + t * 1000, code, 0, rules);
  for (let t = 110; t <= 200; t += 10) r.sample(T + t * 1000, code, 400, rules);
  r.sample(T + 600_000, code, 0, rules);
  r.pause();
  r.sample(T + 610_000, code, 0, rules);
  const log = r.finish(T + 620_000)!;
  assert.equal(log.windows[0]!.seconds, 100); assert.equal(log.idleSeconds, 100);
});

test('作業が1分に満たない区間は送らない', () => {
  const r = new Recorder(20);
  for (let t = 0; t <= 50; t += 10) r.sample(T + t * 1000, code, 0, rules);
  assert.equal(r.finish(T + 60_000), null);
});

test('除外したアプリと単語は残らない。後から足した除外も、送る前の分に効く', () => {
  assert.ok(isExcluded({ app: 'line.EXE', title: '' }, rules));
  assert.ok(isExcluded({ app: 'ApplicationFrameHost.exe', title: 'LINE' }, rules));
  assert.ok(!isExcluded({ app: 'Code.exe', title: 'line.py' }, rules));
  assert.ok(!isExcluded(code, { excludedApps: [''], excludedWords: [' '] }));
  const r = new Recorder(20);
  for (let t = 0; t <= 100; t += 10) r.sample(T + t * 1000, { app: 'chrome.exe', title: 'シークレット' }, 0, rules);
  for (let t = 110; t <= 200; t += 10) r.sample(T + t * 1000, code, 0, rules);
  assert.equal(r.current().windows.length, 1);
  r.applyRules({ excludedApps: ['Code'], excludedWords: [] });
  assert.equal(r.current().windows.length, 0);
});

test('個人情報と鍵を伏せ字にし、普通の題名は変えない', () => {
  assert.equal(mask('受信トレイ - taro.yamada@example.ac.jp - Gmail'), '受信トレイ - ***@*** - Gmail');
  assert.equal(mask('電話 090-1234-5678 まで'), '電話 *** まで');
  assert.equal(mask('https://example.com/a?token=abc#x 参照'), 'https://example.com/a 参照');
  assert.doesNotMatch(mask('xoxb-123456789012-abcdefghij'), /abcdef/);
  for (const s of ['preprocess.py - sensor-project - Visual Studio Code', '2026-12-24 実験ログ.xlsx', 'Go2 SDK v2.1.0']) assert.equal(mask(s), s);
});

test('サーバーは https か、このPCの中だけ', () => {
  assert.equal(checkServerUrl(' https://a.example/x '), 'https://a.example');
  assert.equal(checkServerUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(checkServerUrl('http://a.example'), null); assert.equal(checkServerUrl('abc'), null);
});
