import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const need = (key: string) => {
  const v = process.env[key]?.trim();
  if (!v) { console.error(`.env の ${key} が空です。README.md の手順を見て設定してください。`); process.exit(1); }
  return v;
};

export const config = {
  botToken: need('SLACK_BOT_TOKEN'),
  appToken: process.env.SLACK_APP_TOKEN?.trim() ?? '',
  channel: need('PROGRESS_CHANNEL'),
  publicUrl: (process.env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
  tagSecret: process.env.TAG_SECRET ?? '',
  port: Number(process.env.PORT || 3000),
  dbPath: process.env.DB_PATH || 'data/lab-report.db',
};

export function checkTagSecret() {
  if (/^[\w-]{16,}$/.test(config.tagSecret)) return;
  console.error(`.env の TAG_SECRET に16文字以上の英数字を入れてください。例: ${randomBytes(18).toString('base64url')}`);
  process.exit(1);
}
