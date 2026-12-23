import { mask } from './mask.ts';

export interface ActiveWindow { app: string; title: string }
export interface Rules { excludedApps: string[]; excludedWords: string[] }
export interface Entry extends ActiveWindow { seconds: number }
export interface WorkLog { period: { start: string; end: string }; windows: Entry[]; idleSeconds: number }

/** 仕様書の仮の値。未決事項が決まったら変える */
export const IDLE_AFTER = 5 * 60;
/** 操作していた時間がこれより短い区間は送らない */
const MIN_ACTIVE = 60;
/** 記録の間隔が空いたとき（スリープなど）は、空いた時間を作業に数えない */
const MAX_GAP = 30_000;

const name = (app: string) => app.trim().toLowerCase().replace(/\.exe$/, '');

export function isExcluded({ app, title }: ActiveWindow, rules: Rules): boolean {
  const lower = title.toLowerCase();
  // ストアアプリは実行ファイル名がどれも同じなので、ウィンドウ名で見分ける
  const store = name(app) === 'applicationframehost';
  return rules.excludedApps.some((a) => name(a) !== '' && (name(a) === name(app) || (store && lower.includes(name(a)))))
    || rules.excludedWords.some((w) => w.trim() !== '' && lower.includes(w.trim().toLowerCase()));
}

/** 使っていたウィンドウを区間ごとにまとめる。除外したものは、最初から残さない */
export class Recorder {
  private bucket: { start: number; end: number; idle: number; windows: Map<string, Entry> } | null = null;
  private last: number | null = null;

  constructor(private minutes: number) {}

  setMinutes(minutes: number) { this.minutes = minutes; }

  /** 数十秒おきに呼ぶ。区間が終わっていれば、その分のログを返す */
  sample(now: number, win: ActiveWindow | null, idleSeconds: number, rules: Rules): WorkLog | null {
    const done = this.flushDue(now);
    const size = this.minutes * 60_000;
    this.bucket ??= { start: now, end: (Math.floor(now / size) + 1) * size, idle: 0, windows: new Map() };
    const seconds = this.last !== null && now > this.last && now - this.last <= MAX_GAP ? (now - this.last) / 1000 : 0;
    this.last = now;
    if (!seconds) return done;
    if (idleSeconds >= IDLE_AFTER) this.bucket.idle += seconds;
    else if (win && !isExcluded(win, rules)) {
      const app = win.app, title = mask(win.title).slice(0, 300);
      const key = `${app}\n${title}`;
      const entry = this.bucket.windows.get(key) ?? { app, title, seconds: 0 };
      entry.seconds += seconds;
      this.bucket.windows.set(key, entry);
    }
    return done;
  }

  /** 区間が終わっていれば締める。一時停止中も、止める前の分を送るために呼ぶ */
  flushDue(now: number): WorkLog | null {
    return this.bucket && now >= this.bucket.end ? this.finish(this.bucket.end) : null;
  }

  /** 一時停止のとき。止めている時間を作業に数えない */
  pause() { this.last = null; }

  /** いまの区間を締める。終了時にも使う */
  finish(now: number): WorkLog | null {
    const b = this.bucket;
    const end = Math.min(now, b?.end ?? now);
    this.bucket = null;
    if (!b) return null;
    const windows = [...b.windows.values()].sort((x, y) => y.seconds - x.seconds).slice(0, 200).map((w) => ({ ...w, seconds: Math.max(1, Math.round(w.seconds)) }));
    if (windows.reduce((s, w) => s + w.seconds, 0) < MIN_ACTIVE) return null;
    return { period: { start: new Date(b.start).toISOString(), end: new Date(end).toISOString() }, windows, idleSeconds: Math.round(b.idle) };
  }

  /** 除外を増やしたら、まだ送っていない分からも消す */
  applyRules(rules: Rules) {
    for (const [key, w] of this.bucket?.windows ?? []) if (isExcluded(w, rules)) this.bucket!.windows.delete(key);
  }

  current() {
    return {
      nextAt: this.bucket?.end ?? null,
      windows: [...(this.bucket?.windows.values() ?? [])].sort((a, b) => b.seconds - a.seconds).slice(0, 30).map((w) => ({ ...w, seconds: Math.round(w.seconds) })),
    };
  }
}
