import bolt from '@slack/bolt';
import { checkTokens } from './check-tokens.ts';
import { checkTagSecret, config } from './config.ts';
import { openDb } from './db.ts';
import { Devices } from './devices.ts';
import { PresenceLog } from './presence.ts';
import { Reports } from './reports.ts';
import { registerSlack, slackFileFetcher } from './slack.ts';
import { createWeb } from './web.ts';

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
const { publishHome } = registerSlack(app, { reports, presence, devices });

await app.start();
await reports.recover();
console.log('Slackにつながりました。');

const loop = async () => {
  try { await reports.runDue(); } catch (e) { console.error('自動投稿の処理に失敗しました', e); }
  setTimeout(loop, 15_000);
};
void loop();

if (config.publicUrl) {
  createWeb({
    tagSecret: config.tagSecret, secure: config.publicUrl.startsWith('https://'), presence, devices,
    onChange: (user) => void publishHome(user).catch((e) => console.error('ホーム画面を更新できませんでした', e)),
  }).listen(config.port, () => {
    console.log(`NFCタグに書き込むURL: ${config.publicUrl}/t/${config.tagSecret}`);
  });
} else console.log('PUBLIC_URL が空なので、NFCタグ用のページは止めています。入退室はSlackのボタンで記録できます。');
