import type { types } from '@slack/bolt';
import type { PresenceLog } from './presence.ts';
import { attachmentLabel, isPosted, periodLabel, type Report } from './reports.ts';
import { MAX_TEXT, toInput } from './text.ts';
import { hhmm, monthDay } from './time.ts';

type Block = types.KnownBlock;
const md = (text: string): Block => ({ type: 'section', text: { type: 'mrkdwn', text } });
const small = (text: string): Block => ({ type: 'context', elements: [{ type: 'mrkdwn', text }] });
const button = (text: string, action_id: string, value: string, style?: 'primary' | 'danger'): types.Button =>
  ({ type: 'button', text: { type: 'plain_text', text, emoji: true }, action_id, value, ...(style && { style }) });

const STATE: Record<Report['status'], string> = {
  draft: '📝 下書き', posting: '⏳ 投稿しています', posted: '✅ 投稿しました', auto_posted: '✅ 自動で投稿しました',
  skipped: '🙈 スキップしました', discarded: '🗑️ 反応がなかったため破棄しました', canceled: '↩️ 投稿を取り消しました',
};

export function reportCard(r: Report, canUndo: boolean): { text: string; blocks: Block[] } {
  const title = `${STATE[r.status]}（${periodLabel(r)}）`;
  const files = attachmentLabel(r);
  const blocks: Block[] = [md(`*${title}*\n${r.text || files}`)];
  if (r.text && files) blocks.push(small(`📎 ${files}`));
  if (r.note) blocks.push(small(r.note));
  const id = String(r.id);
  const buttons: types.Button[] = [];
  if (r.status === 'draft') {
    buttons.push(button('✅ 投稿', 'report_post', id, 'primary'), button('✏️ 修正', 'report_edit', id), button('🙈 スキップ', 'report_skip', id));
    if (r.evidence) buttons.push(button('根拠を見る', 'report_evidence', id));
    if (r.due_at) blocks.push(small(`${hhmm(r.due_at)} までに操作がなければ、設定に従って処理します（初期設定は自動投稿）`));
  } else if (isPosted(r) && canUndo) {
    buttons.push(button('✏️ 修正', 'report_edit', id), button('↩️ 取り消す', 'report_cancel', id, 'danger'));
  }
  if (buttons.length) blocks.push({ type: 'actions', elements: buttons });
  return { text: title, blocks };
}

export const editModal = (r: Report): types.ModalView => ({
  type: 'modal', callback_id: 'report_edit_submit', private_metadata: String(r.id),
  title: { type: 'plain_text', text: '報告を修正' },
  submit: { type: 'plain_text', text: r.status === 'draft' ? '直して投稿' : '投稿を更新' },
  close: { type: 'plain_text', text: 'やめる' },
  blocks: [{
    type: 'input', block_id: 'body', optional: r.files.length > 0, label: { type: 'plain_text', text: '内容' },
    element: { type: 'plain_text_input', action_id: 'text', multiline: true, max_length: MAX_TEXT, initial_value: toInput(r.text) },
  }],
});

export const evidenceModal = (r: Report): types.ModalView => ({
  type: 'modal', title: { type: 'plain_text', text: '要約の根拠' }, close: { type: 'plain_text', text: '閉じる' },
  blocks: [{ type: 'section', text: { type: 'plain_text', text: (r.evidence || 'なし').slice(0, 2900) } }],
});

export function homeView(user: string, log: PresenceLog, now: number): types.HomeView {
  const me = log.status(user, now);
  const inside = log.inside(now);
  const recent = log.recent(user);
  const names = inside.map((v) => `• ${v.name.replace(/[&<>]/g, '')}（${hhmm(v.entered_at)}〜）`);
  const blocks: Block[] = [
    { type: 'header', text: { type: 'plain_text', text: `今ラボにいる人（${inside.length}人）` } },
    md(names.slice(0, 50).join('\n') || 'いまは誰もいません'),
    { type: 'actions', elements: [me.inside ? button('🚪 退室する', 'presence_leave', '-', 'danger') : button('🔑 入室する', 'presence_enter', '-', 'primary')] },
    small('入室中の人の名前と入室時刻は、このアプリを使うメンバー全員に見えます。'),
    { type: 'divider' },
    { type: 'header', text: { type: 'plain_text', text: '自分の入退室' } },
    md(recent.map((v) => `${monthDay(v.entered_at)}　${hhmm(v.entered_at)}〜${v.left_at ? hhmm(v.left_at) : v.unknown_exit ? '退室の記録なし' : '在室中'}`).join('\n') || 'まだ記録がありません'),
    { type: 'divider' },
    { type: 'header', text: { type: 'plain_text', text: 'スマホから報告する' } },
    md('「メッセージ」タブで、一言・写真・動画を送ってください。下書きが返ってくるので「投稿」を押すと、今日のスレッドに載ります。'),
  ];
  return { type: 'home', blocks };
}
