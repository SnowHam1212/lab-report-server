// Windowsで本物のアプリを動かし、記録 → サーバー → 下書き → 自動投稿 を通しで確かめる（5分ほどかかる）
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { setup } from '../../test/fake-slack.ts';
import { createWeb } from '../../src/web.ts';
import { WorkLogs } from '../../src/worklogs.ts';

const s = await setup();
s.clock.now = Date.now();
const now = Date.now;
const logs = new WorkLogs(s.db, s.reports, null, now);
const web = createWeb({ tagSecret: '', secure: false, presence: s.presence, devices: s.devices, now, api: { db: s.db, devices: s.devices, logs, reportMinutes: 2, now } });
await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
const serverUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
const dir = mkdtempSync(join(tmpdir(), 'lab-report-'));
writeFileSync(join(dir, 'lab-report.json'), JSON.stringify({ agreed: true, serverUrl }));

const app = spawn(electron as unknown as string, [fileURLToPath(new URL('..', import.meta.url)), `--user-data-dir=${dir}`], { stdio: 'inherit' });
const form = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./form.ps1', import.meta.url))], { stdio: 'inherit' });
let ok = false;
try {
  const until = Date.now() + 8 * 60_000;
  let claimed = false;
  while (Date.now() < until && !s.reports.get(1)) {
    const code = s.db.prepare('SELECT code FROM devices WHERE code IS NOT NULL').get()?.code as string | undefined;
    if (code && !claimed) { claimed = true; s.clock.now = Date.now(); await s.dm('U1', code); console.log('PCを登録しました'); }
    await logs.run();
    await wait(1000);
  }
  const r = s.reports.get(1);
  assert.ok(r, '下書きが届かない');
  console.log(r.text, '\n', r.evidence);
  assert.match(r.evidence!, /powershell: 実験ログ テスト/i);
  s.clock.now = Date.now() + 11 * 60_000;
  await s.reports.runDue();
  assert.equal(s.reports.get(1)!.status, 'auto_posted');
  assert.match(s.channelPosts()[1].text, /PC作業：.*powershell/i);
  console.log('通しの確認に成功しました');
  ok = true;
} finally { app.kill(); form.kill(); web.close(); s.close(); }
process.exit(ok ? 0 : 1);
