import { ensureSchema, workspaceBySlug, send, esc, BASE_CSS } from './common.js';
import { handleTrainer } from './trainer.js';
import * as VP from '../visitor-pass/app.js';
import * as SK from '../stock-keeper/app.js';
import * as DC from '../doc-control/app.js';

export async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // On Vercel every path is rewritten to /api/index?__p=<original path>
  const path = url.searchParams.get('__p') ?? url.pathname;
  url.searchParams.delete('__p');
  const parts = path.split('/').filter(Boolean).map((p) => decodeURIComponent(p));

  if (parts[0] === 'favicon.ico' || parts[0] === 'robots.txt') {
    res.statusCode = parts[0] === 'robots.txt' ? 200 : 204;
    res.setHeader('Content-Type', 'text/plain');
    return res.end(parts[0] === 'robots.txt' ? 'User-agent: *\nDisallow: /\n' : '');
  }
  await ensureSchema();

  if (parts[0] === 'trainer') return handleTrainer(req, res, parts.slice(1), url);
  if (parts[0] === 'visitor-pass' && parts[1]) {
    const ws = await workspaceBySlug(parts[1]);
    if (ws) return VP.handle(req, res, ws, parts.slice(2), url);
  }
  if (parts[0] === 'stock-keeper' && parts[1]) {
    const ws = await workspaceBySlug(parts[1]);
    if (ws) return SK.handle(req, res, ws, parts.slice(2), url);
  }
  if (parts[0] === 'doc-control' && parts[1]) {
    const ws = await workspaceBySlug(parts[1]);
    if (ws) return DC.handle(req, res, ws, parts.slice(2), url);
  }
  return send(res, parts.length ? 404 : 200, `<!doctype html><html><head><meta charset="utf-8"><title>QA Training Tools</title><style>${BASE_CSS}</style></head><body><main><div class="card" style="max-width:520px;margin:60px auto"><h1>QA Training Tools (TRAINING)</h1><p>Please use the link your trainer gave you.</p></div></main></body></html>`);
}

export async function safeHandle(req, res) {
  try {
    await handle(req, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, `<!doctype html><html><body style="font-family:sans-serif;padding:40px"><h1>Something went wrong</h1><p>Please tell your trainer the time this happened.</p><pre style="color:#888">${esc(String(e && e.message || e))}</pre></body></html>`);
  }
}
