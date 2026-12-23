import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('手前のウィンドウのアプリ名と日本語の題名を読める', { skip: process.platform !== 'win32' }, async () => {
  const { createActiveWindow } = await import('../src/active-window.ts');
  const read = createActiveWindow();
  const script = fileURLToPath(new URL('./form.ps1', import.meta.url));
  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { stdio: 'inherit' });
  try {
    let seen = null;
    for (let i = 0; i < 60; i++) { seen = read(); if (seen?.title === '実験ログ テスト') break; await wait(500); }
    assert.equal(seen?.title, '実験ログ テスト'); assert.match(seen!.app, /^powershell\.exe$/i); assert.equal(seen!.pid, child.pid);
  } finally { child.kill(); }
});
