import crypto from 'node:crypto';
import { q, one } from './db.js';

// ---------- small helpers ----------
export const uid = () => crypto.randomUUID();
export const nowIso = () => new Date().toISOString();

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// IST helpers (Asia/Kolkata, UTC+05:30, no daylight saving)
const IST_MS = 330 * 60 * 1000;
export function istParts(iso) {
  const d = new Date(new Date(iso).getTime() + IST_MS);
  const p = (n) => String(n).padStart(2, '0');
  return {
    y: d.getUTCFullYear(),
    m: p(d.getUTCMonth() + 1),
    d: p(d.getUTCDate()),
    hh: p(d.getUTCHours()),
    mi: p(d.getUTCMinutes()),
    ss: p(d.getUTCSeconds()),
    mon: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()],
  };
}
export const istDate = (iso = nowIso()) => { const p = istParts(iso); return `${p.y}-${p.m}-${p.d}`; };
export const istCompact = (iso = nowIso()) => { const p = istParts(iso); return `${p.y}${p.m}${p.d}`; };
export const istMinute = (iso) => { if (!iso) return ''; const p = istParts(iso); return `${p.d} ${p.mon} ${p.y}, ${p.hh}:${p.mi}`; };
export const istSecond = (iso) => { if (!iso) return ''; const p = istParts(iso); return `${p.y}-${p.m}-${p.d} ${p.hh}:${p.mi}:${p.ss}`; };
// "2026-12-23" + "14:05" (IST) -> ISO UTC
export function istToIso(date, time) {
  const t = Date.parse(`${date}T${time || '00:00'}:00Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t - IST_MS).toISOString();
}

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return `${salt}:${h}`;
}
export function checkPassword(pw, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, h] = stored.split(':');
  const h2 = crypto.scryptSync(String(pw), salt, 32).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(h2, 'hex'));
}

// ---------- request / response ----------
export function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach((c) => {
    const i = c.indexOf('=');
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}

export async function readBody(req) {
  if (req.method !== 'POST') return {};
  let raw;
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return flatten(req.body);
    raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  } else {
    raw = await new Promise((resolve, reject) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}
function flatten(o) {
  const out = {};
  for (const [k, v] of Object.entries(o)) out[k] = Array.isArray(v) ? v[v.length - 1] : v;
  return out;
}

export function send(res, status, html, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(html);
}
export function redirect(res, location, headers = {}) {
  res.statusCode = 303;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end();
}
export function cookie(name, value, maxAgeSec) {
  const secure = process.env.LOCAL_SQLITE ? '' : '; Secure';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${secure}; Max-Age=${maxAgeSec}`;
}

export function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
}

// ---------- schema ----------
let schemaReady = null;
export function ensureSchema() {
  if (!schemaReady) schemaReady = createSchema().catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export const INTERNS = [
  { id: 'harsh', name: 'Harsh Kumar' },
  { id: 'spandana', name: 'T. Sai Spandana' },
  { id: 'krupa', name: 'Krupa U B' },
  { id: 'prem', name: 'Premkumar Ingale' },
  { id: 'trainer', name: 'Trainer (Faizal)' },
];

async function createSchema() {
  const stmts = [
    `CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, tool TEXT NOT NULL, ws TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS flags (tool TEXT NOT NULL, ws TEXT NOT NULL, key TEXT NOT NULL, enabled INTEGER NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (tool, ws, key))`,
    `CREATE TABLE IF NOT EXISTS logs (id TEXT PRIMARY KEY, at TEXT NOT NULL, tool TEXT NOT NULL, ws TEXT NOT NULL, actor TEXT, role TEXT, kind TEXT NOT NULL, action TEXT NOT NULL, page TEXT, details TEXT, outcome TEXT, ip TEXT, ua TEXT)`,
    `CREATE INDEX IF NOT EXISTS logs_at_idx ON logs (at)`,
    `CREATE INDEX IF NOT EXISTS logs_ws_idx ON logs (ws, at)`,
    `CREATE TABLE IF NOT EXISTS vp_users (id TEXT PRIMARY KEY, ws TEXT NOT NULL, full_name TEXT NOT NULL, username TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT)`,
    `CREATE TABLE IF NOT EXISTS vp_hosts (id TEXT PRIMARY KEY, ws TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS vp_visitors (id TEXT PRIMARY KEY, ws TEXT NOT NULL, pass_no TEXT NOT NULL, name TEXT NOT NULL, mobile TEXT NOT NULL, company TEXT, host_id TEXT, host_name TEXT, purpose TEXT NOT NULL, purpose_details TEXT, accompany INTEGER NOT NULL, status TEXT NOT NULL, checkin_at TEXT NOT NULL, checkin_date TEXT NOT NULL, checkout_at TEXT, created_by TEXT, deleted INTEGER NOT NULL DEFAULT 0)`,
    `CREATE INDEX IF NOT EXISTS vp_visitors_ws_idx ON vp_visitors (ws, checkin_date)`,
  ];
  for (const s of stmts) await q(s);
  for (const w of INTERNS) {
    const existing = await one(`SELECT id FROM workspaces WHERE id = $1`, [w.id]);
    if (!existing) {
      const slug = `${w.id}-${crypto.randomBytes(3).toString('hex')}`;
      await q(`INSERT INTO workspaces (id, name, slug, created_at) VALUES ($1, $2, $3, $4)`, [w.id, w.name, slug, nowIso()]);
    }
  }
}

export async function workspaceBySlug(slug) {
  return one(`SELECT * FROM workspaces WHERE slug = $1`, [slug]);
}
export async function allWorkspaces() {
  const rows = await q(`SELECT * FROM workspaces`);
  const order = INTERNS.map((w) => w.id);
  return rows.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

// ---------- activity log ----------
// Every page view, action, sign-in attempt and trainer change goes through here.
// Logs are append-only: nothing in the tools edits or deletes them.
export async function log(req, entry) {
  const masked = { ...(entry.details || {}) };
  for (const k of Object.keys(masked)) if (/password/i.test(k)) masked[k] = masked[k] ? '(hidden)' : '';
  try {
    await q(
      `INSERT INTO logs (id, at, tool, ws, actor, role, kind, action, page, details, outcome, ip, ua) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        uid(), nowIso(), entry.tool, entry.ws, entry.actor || '', entry.role || '', entry.kind, entry.action,
        entry.page || '', JSON.stringify(masked), entry.outcome || '', req ? clientIp(req) : '',
        req ? String(req.headers['user-agent'] || '').slice(0, 200) : '',
      ]
    );
  } catch (e) {
    console.error('log failed', e);
  }
}

// ---------- flags ----------
export async function getFlags(tool, ws, defs) {
  const rows = await q(`SELECT key, enabled FROM flags WHERE tool = $1 AND ws = $2`, [tool, ws]);
  const map = {};
  for (const d of defs) map[d.key] = d.defaultFor(ws);
  for (const r of rows) map[r.key] = Number(r.enabled) === 1;
  return map;
}
export async function setFlag(tool, ws, key, enabled) {
  await q(
    `INSERT INTO flags (tool, ws, key, enabled, updated_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tool, ws, key) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
    [tool, ws, key, enabled ? 1 : 0, nowIso()]
  );
}

// ---------- shared look ----------
export const BASE_CSS = `
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2933;background:#f5f7fa;font-size:15px}
a{color:#1c5fb8}header.bar{background:#17324d;color:#fff;padding:0 24px;display:flex;align-items:center;gap:24px;height:56px}
header.bar .brand{font-weight:700;font-size:17px}header.bar nav{display:flex;gap:16px;flex:1}header.bar nav a{color:#dce7f3;text-decoration:none;padding:6px 2px}
header.bar nav a.on{color:#fff;border-bottom:2px solid #fff}header.bar .who{font-size:13px;color:#dce7f3;display:flex;gap:12px;align-items:center}
main{max-width:1080px;margin:24px auto;padding:0 24px}h1{font-size:22px;margin:0 0 16px}h2{font-size:18px;margin:24px 0 12px}
.card{background:#fff;border:1px solid #dde3ea;border-radius:8px;padding:20px;margin-bottom:16px}
table{border-collapse:collapse;width:100%;background:#fff}th,td{border-bottom:1px solid #e4e9ef;padding:8px 10px;text-align:left;vertical-align:top;font-size:14px}
th{background:#eef2f6;font-weight:600}label{display:block;font-weight:600;margin:12px 0 4px}
input[type=text],input[type=password],input[type=number],input[type=date],input[type=time],select,textarea{width:100%;max-width:420px;padding:8px 10px;border:1px solid #b8c4d0;border-radius:6px;font-size:15px}
button,.btn{background:#1c5fb8;color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:14px;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary,.btn.secondary{background:#e4e9ef;color:#1f2933}button.danger{background:#b42318}button.small{padding:4px 10px;font-size:13px}
.err{color:#b42318;font-size:13px;margin-top:4px}.msg{padding:10px 14px;border-radius:6px;margin-bottom:16px}
.msg.ok{background:#e7f6ec;color:#14532d;border:1px solid #a6dcb7}.msg.bad{background:#fdecea;color:#7a1c13;border:1px solid #f3b4ad}
.hint{color:#5b6b7b;font-size:13px}footer{text-align:center;color:#5b6b7b;font-size:13px;padding:24px}
.row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.pill{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:#eef2f6}
.pill.in{background:#e7f6ec;color:#14532d}.pill.out{background:#eef2f6;color:#3e4c59}
dialog{border:1px solid #b8c4d0;border-radius:8px;padding:20px}dialog::backdrop{background:rgba(0,0,0,.35)}
`;

// Reload a page that the browser restores from its back/forward cache, so signed-out users never see data.
export const NO_BFCACHE_JS = `<script>window.addEventListener('pageshow',function(e){if(e.persisted){location.reload();}});</script>`;
