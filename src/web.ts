import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { handleApi, type ApiDeps } from './api.ts';
import type { Devices } from './devices.ts';
import type { Presence, PresenceLog } from './presence.ts';
import { hhmm } from './time.ts';

const COOKIE = 'lab_device';
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * NFCタグのページ。タグには /t/<合言葉> を書き込む。
 * 記録したあとは /me に移る。スマホがタブを復元しても、もう一度記録されないようにするため。
 */
export function createWeb(opts: {
  /** 空ならタグのページは出さない */
  tagSecret: string; api?: ApiDeps; secure: boolean; presence: PresenceLog; devices: Devices;
  onChange?: (user: string) => void; now?: () => number;
}) {
  const { tagSecret, api, secure, presence, devices, onChange, now = Date.now } = opts;

  const json = (res: ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
  };
  const view = (p: Presence) => ({ inside: p.inside, time: p.at && hhmm(p.at), canUndo: p.canUndo });

  return createServer((req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('x-robots-tag', 'noindex');
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (api && path.startsWith('/api/')) return void handleApi(req, res, path, api);
    const token = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`))?.[1];
    const tag = path.match(/^\/t\/([\w-]+)(\/tap)?$/);
    const user = devices.owner(token);

    if (tag && (!tagSecret || !same(tag[1]!, tagSecret))) return void res.writeHead(404).end();
    if (req.method === 'GET' && ((tag && !tag[2]) || path === '/me')) {
      return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    }
    if (req.method === 'POST' && tag?.[2]) {
      if (!user) {
        const d = devices.begin(now());
        res.setHeader('set-cookie', `${COOKIE}=${d.token}; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
        return json(res, { code: d.code });
      }
      const p = presence.tap(user, now());
      onChange?.(user);
      return json(res, view(p));
    }
    if (path === '/me/status' && req.method === 'GET') return json(res, user ? view(presence.status(user, now())) : { unregistered: true });
    if (path === '/me/undo' && req.method === 'POST' && user) {
      const p = presence.undo(user, now());
      onChange?.(user);
      return json(res, view(p));
    }
    res.writeHead(404).end();
  });
}

const PAGE = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ラボの入退室</title>
<style>
:root{color-scheme:light dark;--bg:#f5f6f4;--fg:#1c2420;--sub:#5b6660;--in:#1f7a4d;--line:#c9d0cb}
@media(prefers-color-scheme:dark){:root{--bg:#151a17;--fg:#edf1ee;--sub:#a3aea7;--in:#5fc793;--line:#3a443e}}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:grid;place-content:center;justify-items:center;gap:12px;padding:24px 16px;
background:var(--bg);color:var(--fg);font:17px/1.7 system-ui,sans-serif;text-align:center}
h1{font-size:30px;line-height:1.3;margin:0}h1.in{color:var(--in)}
p{margin:0;color:var(--sub);max-width:22em}
.code{font:600 44px/1.2 ui-monospace,monospace;letter-spacing:.12em;color:var(--fg)}
button{min-height:48px;padding:0 24px;font:inherit;color:inherit;background:none;border:1px solid var(--line);border-radius:10px}
[hidden]{display:none}
</style></head><body>
<h1 id="t" role="status">確認しています…</h1><div class="code" id="c" hidden></div><p id="p"></p><button id="b" hidden></button>
<script>
const $=i=>document.getElementById(i),tag=location.pathname.startsWith('/t/')?location.pathname:null;
const call=async(u,m)=>{const r=await fetch(u,{method:m||'GET'});if(!r.ok)throw 0;return r.json()};
function show(t,p,cls){$('t').textContent=t;$('t').className=cls||'';$('p').textContent=p;$('c').hidden=true;$('b').hidden=true}
function btn(t,f){$('b').textContent=t;$('b').hidden=false;$('b').disabled=false;$('b').onclick=()=>{$('b').disabled=true;f()}}
const fail=f=>{show('通信できませんでした','電波を確認して、もう一度お試しください。');btn('もう一度',f)};
function render(s){
  if(s.unregistered)return show('このスマホは未登録です','ラボのタグをかざすと登録できます。');
  if(!s.time)return show('ラボの外です','入室するときは、タグをかざしてください。');
  show(s.inside?'入室しました':'退室しました',s.time+' に記録しました。このページは閉じて大丈夫です。',s.inside?'in':'');
  if(s.canUndo)btn('間違えたので取り消す',()=>call('/me/undo','POST').then(status).catch(()=>fail(status)));
}
function status(){return call('/me/status').then(render).catch(()=>fail(status))}
async function tap(){try{
  const s=await call(tag+'/tap','POST');
  if(!s.code){history.replaceState(null,'','/me');return render(s)}
  show('スマホを登録します','この番号を、Slackの「report」アプリにメッセージで送ってください。登録は最初の1回だけです。');
  $('c').textContent=s.code;$('c').hidden=false;
  const until=Date.now()+6e5;
  (async function wait(){
    if(Date.now()>until){show('番号の期限が切れました','');return btn('新しい番号を出す',tap)}
    try{if(!(await call('/me/status')).unregistered)return tap()}catch{}
    setTimeout(wait,2500)})();
}catch{fail(tap)}}
tag?tap():status();
</script></body></html>`;
