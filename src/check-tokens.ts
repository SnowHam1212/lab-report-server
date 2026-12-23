import { webApi } from '@slack/bolt';

/** 2つのトークンを別々に確かめ、どちらが原因か分かる文にして返す。トークンそのものは表示しない */
export async function checkTokens(botToken: string, appToken: string, slackApiUrl?: string): Promise<string[]> {
  const check = async (key: string, token: string, prefix: string, where: string, method: string) => {
    if (!token) return `${key} が空です。${where} の値を入れてください。`;
    if (!token.startsWith(prefix)) return `${key} は ${prefix} で始まる値です。別の値が入っています。${where} の値を入れてください。`;
    if (!/^[\w-]{30,}$/.test(token)) return `${key} が短すぎるか、余分な文字が入っています。${where} の値をコピーし直してください。`;
    try {
      await new webApi.WebClient(token, { slackApiUrl, retryConfig: { retries: 1 }, logLevel: webApi.LogLevel.ERROR }).apiCall(method);
    } catch (e: any) {
      const code = e?.data?.error;
      if (!code) return `Slackと通信できません。ネットワークを確認してください（${e?.message ?? e}）。`;
      if (code === 'missing_scope') return `${key} に必要なスコープがありません。${where} で作り直してください（${code}）。`;
      return `${key} がSlackに認められませんでした（${code}）。${where} の値をコピーし直してください。`;
    }
  };
  const results = await Promise.all([
    check('SLACK_BOT_TOKEN', botToken, 'xoxb-', '「Install App」の Bot User OAuth Token', 'auth.test'),
    check('SLACK_APP_TOKEN', appToken, 'xapp-', '「Basic Information」→「App-Level Tokens」（スコープは connections:write）', 'apps.connections.open'),
  ]);
  return results.filter((r) => r !== undefined);
}
