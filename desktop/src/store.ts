import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { WorkLog } from './recorder.ts';

export interface Saved {
  serverUrl: string;
  /** Windowsの仕組みで暗号化したトークン */
  token: string | null;
  /** 登録済みのメンバー名。サーバーにつながらない間も記録を続けるために残す */
  member: string | null;
  agreed: boolean; paused: boolean;
  excludedApps: string[]; excludedWords: string[];
  /** まだ送れていないログ（伏せ字済み） */
  queue: WorkLog[];
}

export const defaults: Saved = {
  serverUrl: 'http://localhost:3000', token: null, member: null, agreed: false, paused: false,
  excludedApps: ['LINE', '1Password', 'Bitwarden', 'KeePassXC'],
  excludedWords: ['InPrivate', 'シークレット', 'Incognito', 'プライベート ブラウジング'],
  queue: [],
};

export class Store {
  data: Saved;
  constructor(private path: string) {
    let saved = {};
    if (existsSync(path)) {
      try { saved = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { console.error('設定を読めないため、初期設定で始めます', e); }
    }
    this.data = { ...structuredClone(defaults), ...saved };
  }
  save(change: Partial<Saved> = {}) {
    Object.assign(this.data, change);
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(`${this.path}.tmp`, JSON.stringify(this.data, null, 2));
    renameSync(`${this.path}.tmp`, this.path);
  }
}
