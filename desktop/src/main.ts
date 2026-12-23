import { join } from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, powerMonitor, safeStorage, Tray } from 'electron';
import { createActiveWindow } from './active-window.ts';
import { checkServerUrl, Client, Rejected, Unregistered } from './client.ts';
import { Recorder, type ActiveWindow } from './recorder.ts';
import { Store } from './store.ts';

const SAMPLE_EVERY = 10_000;
const ui = (file: string) => join(__dirname, '..', 'ui', file);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

function start() {
  const store = new Store(join(app.getPath('userData'), 'lab-report.json'));
  const recorder = new Recorder(20);
  let activeWindow: () => (ActiveWindow & { pid?: number }) | null;
  let problem: string | null = null;
  try { activeWindow = createActiveWindow(); } catch (e: any) { problem = e.message; activeWindow = () => null; }

  let code: string | null = null;
  let offline = false;
  let lastSent: number | null = null;
  let locked = false;
  let quitting = false;

  const token = () => {
    try { return store.data.token && safeStorage.decryptString(Buffer.from(store.data.token, 'base64')); } catch { return null; }
  };
  let member = token() ? store.data.member : null;
  const client = () => new Client(store.data.serverUrl, token());
  /** 記録してよいのは、同意と登録が済み、一時停止していないときだけ */
  const recording = () => store.data.agreed && member !== null && !store.data.paused && !locked;

  const state = () => ({
    phase: !store.data.agreed ? 'consent' : member ? (store.data.paused ? 'paused' : 'recording') : code ? 'code' : 'connecting',
    code, member, offline, lastSent, problem, queued: store.data.queue.length, ...recorder.current(),
    settings: { serverUrl: store.data.serverUrl, excludedApps: store.data.excludedApps, excludedWords: store.data.excludedWords },
  });

  // --- 画面 ---
  let win: BrowserWindow | null = null;
  const show = () => {
    if (win) return win.show();
    win = new BrowserWindow({
      width: 460, height: 700, title: '稼働報告', autoHideMenuBar: true, icon: ui('tray-on.png'),
      webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); win!.hide(); } });
    void win.loadFile(ui('index.html'));
  };
  const icons = { on: nativeImage.createFromPath(ui('tray-on.png')), off: nativeImage.createFromPath(ui('tray-off.png')) };
  const tray = new Tray(icons.off);
  tray.on('click', show);
  let trayKey = '';
  const refresh = () => {
    const s = state();
    win?.webContents.send('state', s);
    const label = s.phase === 'recording' ? '記録中' : s.phase === 'paused' ? '一時停止中' : '準備中';
    if (trayKey === label) return;
    trayKey = label;
    tray.setImage(s.phase === 'recording' ? icons.on : icons.off);
    tray.setToolTip(`稼働報告：${label}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label, enabled: false },
      { label: s.phase === 'paused' ? '再開' : '一時停止', enabled: ['recording', 'paused'].includes(s.phase), click: () => setPaused(!store.data.paused) },
      { label: '開く', click: show },
      { type: 'separator' },
      { label: '終了', click: () => app.quit() },
    ]));
  };

  // --- 記録と送信 ---
  const enqueue = (log: ReturnType<Recorder['finish']>) => { if (log) store.save({ queue: [...store.data.queue, log].slice(-500) }); };
  const setPaused = (paused: boolean) => { store.save({ paused }); recorder.pause(); refresh(); };

  setInterval(() => {
    if (!recording()) { recorder.pause(); enqueue(recorder.flushDue(Date.now())); }
    else {
      const w = activeWindow();
      const own = w?.pid !== undefined && w.pid === process.pid;
      enqueue(recorder.sample(Date.now(), own ? null : w, powerMonitor.getSystemIdleTime(), store.data));
    }
    refresh();
  }, SAMPLE_EVERY);
  powerMonitor.on('lock-screen', () => { locked = true; recorder.pause(); });
  powerMonitor.on('unlock-screen', () => { locked = false; });
  powerMonitor.on('suspend', () => recorder.pause());

  let syncing = false;
  let codeUntil = 0;
  const sync = async () => {
    if (syncing || !store.data.agreed) return;
    syncing = true;
    try {
      if (!token()) {
        const r = await client().register();
        if (!safeStorage.isEncryptionAvailable()) throw new Error('このPCではトークンを安全に保存できません');
        store.save({ token: safeStorage.encryptString(r.token).toString('base64') });
        code = r.code;
        codeUntil = Date.now() + 9.5 * 60_000;
      }
      const me = await client().me();
      member = me.name; code = null;
      if (store.data.member !== member) store.save({ member });
      recorder.setMinutes(me.reportMinutes);
      while (store.data.queue.length) {
        const [log, ...rest] = store.data.queue;
        try { await client().send(log!); lastSent = Date.now(); } catch (e) {
          if (!(e instanceof Rejected)) throw e;
          console.error('サーバーが受け取れないログを捨てました', e.message);
        }
        store.save({ queue: rest });
      }
      offline = false;
    } catch (e) {
      if (e instanceof Unregistered) {
        offline = false; member = null;
        // 番号がない（再起動した）か、期限が切れたら作り直す
        if (!code || Date.now() > codeUntil) { code = null; store.save({ token: null, member: null }); }
      } else { offline = true; console.error('サーバーにつながりません', e); }
    } finally { syncing = false; refresh(); }
  };
  const loop = async () => { await sync(); setTimeout(loop, member ? 30_000 : 3_000); };
  void loop();

  // --- 画面からの操作 ---
  ipcMain.handle('state', state);
  ipcMain.handle('agree', () => { store.save({ agreed: true }); void sync(); refresh(); });
  ipcMain.handle('paused', (_e, paused) => setPaused(paused === true));
  ipcMain.handle('save', (_e, s: any) => {
    const serverUrl = checkServerUrl(String(s?.serverUrl ?? ''));
    if (!serverUrl) return 'サーバーのURLは https:// で始まるものにしてください（このPCの中なら http://localhost:3000）。';
    const lines = (v: unknown) => [...new Set(String(v ?? '').split('\n').map((x) => x.trim()).filter(Boolean))];
    const moved = serverUrl !== store.data.serverUrl;
    store.save({ serverUrl, excludedApps: lines(s.excludedApps), excludedWords: lines(s.excludedWords), ...(moved && { token: null, member: null }) });
    if (moved) { member = null; code = null; }
    recorder.applyRules(store.data);
    void sync(); refresh();
    return null;
  });

  app.on('second-instance', show);
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => { quitting = true; enqueue(recorder.finish(Date.now())); });
  refresh();
  show();
}
