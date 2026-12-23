const $ = (id) => document.getElementById(id);
const time = (ms) => new Date(ms).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' });
let paused = false, filled = false;

function render(s) {
  const running = s.phase === 'recording' || s.phase === 'paused';
  $('consent').hidden = s.phase !== 'consent';
  $('connecting').hidden = s.phase !== 'connecting';
  $('codebox').hidden = s.phase !== 'code';
  $('running').hidden = !running;
  $('settings').hidden = s.phase === 'consent';
  $('code').textContent = s.code ?? '';
  paused = s.phase === 'paused';
  $('title').textContent = paused ? '一時停止しています' : '記録しています';
  $('title').className = paused ? '' : 'on';
  $('detail').textContent = [s.member && `${s.member}さん`, !paused && s.nextAt && `次の区切り ${time(s.nextAt)}`, s.lastSent && `最後の送信 ${time(s.lastSent)}`].filter(Boolean).join('　');
  $('pause').textContent = paused ? '再開する' : '一時停止する';
  $('pause').className = paused ? 'main' : '';
  $('rows').replaceChildren(...(s.windows.length ? s.windows : [{ app: 'まだ記録がありません', title: '', seconds: null }]).map((w) => {
    const tr = document.createElement('tr'), a = tr.insertCell(), b = tr.insertCell(), sub = document.createElement('div');
    a.textContent = w.app.replace(/\.exe$/i, '');
    sub.className = 'sub'; sub.textContent = w.title; a.append(sub);
    b.textContent = w.seconds === null ? '' : w.seconds < 60 ? `${w.seconds}秒` : `${Math.round(w.seconds / 60)}分`;
    return tr;
  }));
  const warn = s.problem || (s.offline && `サーバーにつながりません。${s.queued ? `${s.queued}件の記録は、つながったら送ります。` : ''}`);
  $('warn').textContent = warn || ''; $('warn').hidden = !warn;
  if (!filled) {
    filled = true;
    $('apps').value = s.settings.excludedApps.join('\n'); $('words').value = s.settings.excludedWords.join('\n'); $('url').value = s.settings.serverUrl;
  }
}
$('agree').addEventListener('click', () => window.app.agree());
$('pause').addEventListener('click', () => window.app.setPaused(!paused));
$('save').addEventListener('click', async () => {
  $('saved').textContent = (await window.app.save({ excludedApps: $('apps').value, excludedWords: $('words').value, serverUrl: $('url').value })) ?? '保存しました';
});
window.app.onState(render);
window.app.state().then(render);
