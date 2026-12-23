import bolt from '@slack/bolt';
import { checkTokens } from './check-tokens.ts';
import { checkTagSecret, config } from './config.ts';
import { openDb } from './db.ts';
import { Devices } from './devices.ts';
import { PresenceLog } from './presence.ts';
import { Reports } from './reports.ts';
import { registerSlack, slackFileFetcher } from './slack.ts';
import { createSummarizer } from './summarize.ts';
import { createWeb } from './web.ts';
import { WorkLogs } from './worklogs.ts';

if (config.publicUrl) checkTagSecret();
const problems = await checkTokens(config.botToken, config.appToken);
if (problems.length) {
  console.error(['Slackにつなげませんでした。.env を直して、もう一度 npm start を実行してください。', ...problems.map((p) => `・${p}`)].join('\n'));
  process.exit(1);
}

const db = openDb(config.dbPath);
const app = new bolt.App({ token: config.botToken, appToken: config.appToken, socketMode: true });
const presence = new PresenceLog(db);
const devices = new Devices(db);
const reports = new Reports(db, app.client, config.channel, slackFileFetcher(app, config.botToken));
const logs = new WorkLogs(db, reports, config.anthropicKey ? createSummarizer(config.anthropicKey, config.model) : null);
const { publishHome } = registerSlack(app, { reports, presence, devices });

await app.start();
await reports.recover();
console.log('Slackにつながりました。');

const loop = async () => {
  try { await logs.run(); } catch (e) { console.error('要約の処理に失敗しました', e); }
  try { await reports.runDue(); } catch (e) { console.error('自動投稿の処理に失敗しました', e); }
  setTimeout(loop, 15_000);
};
void loop();

createWeb({
  tagSecret: config.publicUrl ? config.tagSecret : '', secure: config.publicUrl.startsWith('https://'), presence, devices,
  api: { db, devices, logs, reportMinutes: config.reportMinutes },
  onChange: (user) => void publishHome(user).catch((e) => console.error('ホーム画面を更新できませんでした', e)),
}).on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `ポート ${config.port} は使用中です。別に動いているサーバーを止めてください。` : e);
  process.exit(1);
  // 公開URLがないうちは、このPCの中からだけつなげるようにする
}).listen(config.port, config.publicUrl ? undefined : '127.0.0.1', () => {
  console.log(`PCアプリからの受け付けを始めました（${config.reportMinutes}分ごと、AI要約は${config.anthropicKey ? `オン: ${config.model}` : 'オフ: ANTHROPIC_API_KEY が空です'}）。`);
  if (config.publicUrl) console.log(`NFCタグに書き込むURL: ${config.publicUrl}/t/${config.tagSecret}`);
});
