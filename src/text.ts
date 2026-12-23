/** Slackのモーダル入力欄に入る上限（3000）より小さくしておく */
export const MAX_TEXT = 2800;

/** 全員への通知（@channelなど）を、通知の飛ばないただの文字にする */
export const neutralize = (mrkdwn: string) =>
  mrkdwn.replace(/<!(channel|here|everyone)(\|[^>]*)?>/g, '@\u200b$1').replace(/<!subteam\^[^>|]*(?:\|@?([^>]*))?>/g, '@\u200b$1');

/** ただの文字 → mrkdwn。メンションもリンクも働かせない */
export const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** mrkdwn → 入力欄に出す文字 */
export const toInput = (mrkdwn: string) =>
  mrkdwn.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 入力欄の文字 → mrkdwn。メンションとリンクの書式だけは生かす */
export const fromInput = (input: string) =>
  neutralize(
    escapeText(input.trim())
      .replace(/&lt;([@#][A-Z0-9]+(?:\|[^&\n]*)?|https?:\/\/[^\s]+?)&gt;/g, '<$1>'),
  );
