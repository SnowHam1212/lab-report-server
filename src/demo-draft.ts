// PC版ができるまでの確認用。PCから届いた想定の下書きを1件、指定した人のDMに送る。
import { webApi } from '@slack/bolt';
import { config } from './config.ts';
import { openDb } from './db.ts';
import { Reports } from './reports.ts';
import { MINUTE } from './time.ts';

const user = process.argv[2];
if (!user) { console.error('使い方: npm run demo-draft -- <SlackのメンバーID>'); process.exit(1); }
const reports = new Reports(openDb(config.dbPath), new webApi.WebClient(config.botToken, { retryConfig: { retries: 1 } }), config.channel, async () => { throw new Error('添付なし'); });
await reports.create({
  user, source: 'pc', start: Date.now() - 20 * MINUTE, end: Date.now(),
  text: '[テスト] センサーデータの前処理スクリプトを修正中（VS Code / Python）',
  evidence: 'Code.exe: preprocess.py - sensor-project（14分）\nchrome.exe: pandas.DataFrame.resample（4分）',
});
console.log('下書きを送りました。SlackのDMを確認してください。');
