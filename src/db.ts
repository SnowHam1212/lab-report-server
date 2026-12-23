import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS members (
      user_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      confirm INTEGER NOT NULL DEFAULT 1,             -- 本人確認: 1=確認する 0=確認しない
      on_silence TEXT NOT NULL DEFAULT 'post',        -- 反応がないとき: post / discard / hold
      wait_minutes INTEGER NOT NULL DEFAULT 10,
      undo_minutes INTEGER NOT NULL DEFAULT 30
    );
    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES members(user_id),
      source TEXT NOT NULL,                           -- phone / pc
      source_key TEXT UNIQUE,                         -- 同じ報告を二重に受け付けないための鍵
      period_start INTEGER NOT NULL,
      period_end INTEGER,
      text TEXT NOT NULL,                             -- Slackのmrkdwn形式
      evidence TEXT,
      files TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'draft',           -- draft / posting / posted / auto_posted / skipped / discarded / canceled
      due_at INTEGER,                                 -- 反応がないときの処理をする時刻
      dm_channel TEXT, dm_ts TEXT,
      post_ts TEXT, posted_at INTEGER,
      posted_files TEXT NOT NULL DEFAULT '[]',
      note TEXT
    );
    CREATE TABLE IF NOT EXISTS logs (                 -- PCから届いた生の作業ログ。期限が来たら消す
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES members(user_id),
      start INTEGER NOT NULL, end INTEGER NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',         -- pending / done / skipped（報告する作業がなかった）
      attempts INTEGER NOT NULL DEFAULT 0,
      next_at INTEGER NOT NULL DEFAULT 0,
      UNIQUE (user_id, start)
    );
    CREATE TABLE IF NOT EXISTS edits (
      report_id INTEGER NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS day_threads (
      user_id TEXT NOT NULL, day TEXT NOT NULL, ts TEXT NOT NULL, PRIMARY KEY (user_id, day)
    );
    CREATE TABLE IF NOT EXISTS visits (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES members(user_id),
      entered_at INTEGER NOT NULL,
      left_at INTEGER,
      unknown_exit INTEGER NOT NULL DEFAULT 0         -- 1=退室の記録を忘れた
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_visit ON visits(user_id) WHERE left_at IS NULL AND unknown_exit = 0;
    CREATE TABLE IF NOT EXISTS devices (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT,                                   -- NULL=まだ持ち主が決まっていない
      code TEXT UNIQUE,
      code_expires INTEGER
    );
  `);
  return db;
}

export interface Member {
  user_id: string; name: string; confirm: number;
  on_silence: 'post' | 'discard' | 'hold'; wait_minutes: number; undo_minutes: number;
}

export const getMember = (db: Db, id: string) =>
  db.prepare('SELECT * FROM members WHERE user_id = ?').get(id) as unknown as Member | undefined;
