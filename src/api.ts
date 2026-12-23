import type { IncomingMessage, ServerResponse } from 'node:http';
import { getMember, type Db } from './db.ts';
import type { Devices } from './devices.ts';
import { parseLog, type WorkLogs } from './worklogs.ts';

const MAX_BODY = 512 * 1024;
export interface ApiDeps { db: Db; devices: Devices; logs: WorkLogs; reportMinutes: number; now?: () => number }

/** PCアプリの受け口。登録で受け取ったトークンを Authorization: Bearer で送ってもらう */
export async function handleApi(req: IncomingMessage, res: ServerResponse, path: string, { db, devices, logs, reportMinutes, now = Date.now }: ApiDeps) {
  const reply = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
  };
  try {
    const route = `${req.method} ${path}`;
    if (route === 'POST /api/register') return reply(200, devices.begin(now()));
    const user = devices.owner(req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1]);
    if (!user) return reply(401, { error: 'unregistered' });
    if (route === 'GET /api/me') return reply(200, { name: getMember(db, user)?.name ?? user, reportMinutes });
    if (route === 'POST /api/logs') {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req) {
        if ((size += (c as Buffer).length) > MAX_BODY) return reply(413, { error: 'too_large' });
        chunks.push(c as Buffer);
      }
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return reply(400, { error: 'invalid_json' }); }
      const log = parseLog(body, now());
      if (!log) return reply(400, { error: 'invalid_log' });
      logs.add(user, log);
      return reply(202, { ok: true });
    }
    reply(404, { error: 'not_found' });
  } catch (e) {
    console.error('APIの処理に失敗しました', e);
    if (!res.headersSent) reply(500, { error: 'server_error' });
  }
}
