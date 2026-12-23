import type { WorkLog } from './recorder.ts';

/** https か、このPCの中のサーバーだけを許す。ログを暗号化なしで外に流さないため */
export function checkServerUrl(input: string): string | null {
  try {
    const u = new URL(input.trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : null;
  } catch { return null; }
}

export class Unregistered extends Error {}
/** 送り直しても通らないログ */
export class Rejected extends Error {}

export class Client {
  constructor(private url: string, private token: string | null) {}

  private async call(path: string, body?: unknown) {
    const res = await fetch(this.url + path, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
      headers: { ...(this.token && { authorization: `Bearer ${this.token}` }), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) throw new Unregistered();
    if (res.status === 400 || res.status === 413) throw new Rejected(`HTTP ${res.status}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json() as Promise<any>;
  }

  register = (): Promise<{ token: string; code: string }> => this.call('/api/register', {});
  me = (): Promise<{ name: string; reportMinutes: number }> => this.call('/api/me');
  send = (log: WorkLog) => this.call('/api/logs', log);
}
