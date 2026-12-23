// Stock Keeper: the "medium" practice tool.
// Requirements SK-01..SK-18. Hidden bugs M1..M14 are switched by flags (trainer page).
import crypto from 'node:crypto';
import { q, one } from '../lib/db.js';
import {
  uid, nowIso, esc, istDate, istMinute, istSecond, istToIso, hashPassword, checkPassword,
  parseCookies, readBody, send, redirect, cookie, log, getFlags, setFlag, BASE_CSS, NO_BFCACHE_JS,
} from '../lib/common.js';

export const TOOL = 'sk';
export const TOOL_NAME = 'Stock Keeper';
export const VERSION = 'v1.0';
const BASE = '/stock-keeper';
const COOKIE = 'sk_session';

// ---------- flags ----------
const internDefault = (ws) => ws !== 'trainer';
export const FLAG_DEFS = [
  { key: 'M1', type: 'bug', req: 'SK-01', label: 'Account locks on the 4th wrong password, not the 3rd', defaultFor: internDefault },
  { key: 'M2', type: 'bug', req: 'SK-02', label: 'Email uniqueness is case-sensitive: "Ravi@lab.test" and "ravi@lab.test" can both be created', defaultFor: internDefault },
  { key: 'M3', type: 'bug', req: 'SK-03', label: 'New password can be the same as the temporary password', defaultFor: internDefault },
  { key: 'M4', type: 'bug', req: 'SK-04', label: 'Admin can deactivate their own account', defaultFor: internDefault },
  { key: 'M5', type: 'bug', req: 'SK-05', label: 'Technician can open Adjust stock by its address and save a change', defaultFor: internDefault },
  { key: 'M6', type: 'bug', req: 'SK-06', label: 'Item code with 5 digits (LAB-12345) is accepted', defaultFor: internDefault },
  { key: 'M7', type: 'bug', req: 'SK-07', label: "Expiry date of today is accepted", defaultFor: internDefault },
  { key: 'M8', type: 'bug', req: 'SK-08', label: 'Technician can issue 11', defaultFor: internDefault },
  { key: 'M9', type: 'bug', req: 'SK-08', label: 'Stock is taken from the newest lot, not the one expiring first', defaultFor: internDefault },
  { key: 'M10', type: 'bug', req: 'SK-10', label: 'Removing more than the lot quantity makes the quantity negative', defaultFor: internDefault },
  { key: 'M11', type: 'bug', req: 'SK-11', label: 'No "Low stock" when quantity equals the reorder level exactly', defaultFor: internDefault },
  { key: 'M12', type: 'bug', req: 'SK-13', label: 'Adjustments record the same number in History "before" and "after"', defaultFor: internDefault },
  { key: 'M13', type: 'bug', req: 'SK-14', label: 'Stock summary CSV leaves out items with quantity 0', defaultFor: internDefault },
  { key: 'M14', type: 'bug', req: 'SK-18', label: 'Help page says a Technician can receive stock', defaultFor: internDefault },
  { key: 'F_REPORTS', type: 'feature', req: 'SK-14', label: 'Reports page and Stock summary CSV', defaultFor: () => true },
  { key: 'F_ADJUST', type: 'feature', req: 'SK-10', label: 'Adjust stock page', defaultFor: () => true },
  { key: 'F_MAINTENANCE', type: 'feature', req: '-', label: 'Maintenance mode: tool shows "under maintenance" and nobody can sign in', defaultFor: () => false },
];
export const flagsFor = (ws) => getFlags(TOOL, ws, FLAG_DEFS);
export { setFlag };

const ROLES = ['Admin', 'Store Keeper', 'Technician'];
const UNITS = ['Box', 'Pack', 'Piece', 'Bottle'];
const STORAGE = ['Room temperature', '2 to 8 °C', 'minus 20 °C'];
const REASONS = ['Damaged', 'Count correction', 'Other'];

// Which role may open which page (SK-05, Roles table)
const ACCESS = {
  users: ['Admin'],
  items: ['Admin', 'Store Keeper', 'Technician'],
  additem: ['Admin', 'Store Keeper'],
  receive: ['Admin', 'Store Keeper'],
  issue: ['Admin', 'Store Keeper', 'Technician'],
  adjust: ['Admin', 'Store Keeper'],
  history: ['Admin', 'Store Keeper'],
  reports: ['Admin', 'Store Keeper'],
  help: ['Admin', 'Store Keeper', 'Technician'],
};

// ---------- schema ----------
let schemaReady = null;
function ensureTables() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const stmts = [
        `CREATE TABLE IF NOT EXISTS sk_users (id TEXT PRIMARY KEY, ws TEXT NOT NULL, full_name TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL, password_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT)`,
        `CREATE TABLE IF NOT EXISTS sk_items (id TEXT PRIMARY KEY, ws TEXT NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL, reorder INTEGER NOT NULL, storage TEXT NOT NULL, created_at TEXT NOT NULL, created_by TEXT)`,
        `CREATE TABLE IF NOT EXISTS sk_lots (id TEXT PRIMARY KEY, ws TEXT NOT NULL, item_id TEXT NOT NULL, lot_no TEXT NOT NULL, expiry TEXT NOT NULL, qty INTEGER NOT NULL, received_at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS sk_history (id TEXT PRIMARY KEY, ws TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, item TEXT, qty_before TEXT, qty_after TEXT, details TEXT)`,
        `CREATE INDEX IF NOT EXISTS sk_history_ws_idx ON sk_history (ws, at)`,
      ];
      for (const s of stmts) await q(s);
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

// ---------- dates ----------
const DAY = 86400000;
const addDays = (dateStr, n) => new Date(Date.parse(`${dateStr}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const fmtDate = (d) => {
  if (!d) return '';
  const [y, m, dd] = d.split('-');
  return `${dd} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(m) - 1]} ${y}`;
};
const isExpired = (lot, today) => lot.expiry <= today; // a lot is expired on and after its expiry date
const expiresSoon = (lot, today) => lot.expiry > today && lot.expiry <= addDays(today, 30);

// ---------- seed data ----------
const SEED_USERS = [
  { full_name: 'Asha Menon', email: 'admin@lab.test', password: 'Admin2026Lab', role: 'Admin', status: 'Active' },
  { full_name: 'Ravi Shetty', email: 'store@lab.test', password: 'Store2026Lab', role: 'Store Keeper', status: 'Active' },
  { full_name: "Meera D'Souza", email: 'tech1@lab.test', password: 'Tech2026Lab1', role: 'Technician', status: 'Active' },
  { full_name: 'Arjun Das', email: 'tech2@lab.test', password: 'Tech2026Lab2', role: 'Technician', status: 'Active' },
  { full_name: 'Kiran Patil', email: 'kiran.old@lab.test', password: 'Tech2026Lab3', role: 'Technician', status: 'Inactive' },
];
export const SEED_LOGINS = SEED_USERS.filter((u) => u.status === 'Active').map((u) => `${u.role}: ${u.email} / ${u.password}`);

// lots: [lot_no, expiry offset in days from today, qty, received offset in days (negative = past)]
const SEED_ITEMS = [
  { code: 'LAB-0001', name: 'Nitrile gloves, size M', unit: 'Box', reorder: 10, storage: 'Room temperature', lots: [['GLV2411', 400, 25, -30]] },
  { code: 'LAB-0002', name: 'Pipette tips 200 ul', unit: 'Pack', reorder: 20, storage: 'Room temperature', lots: [['TIP0925', 300, 18, -20]] },
  { code: 'LAB-0003', name: 'Ethanol 70 percent', unit: 'Bottle', reorder: 5, storage: 'Room temperature', lots: [['ETH2401', 60, 5, -20], ['ETH2412', 200, 7, -2]] },
  { code: 'LAB-0004', name: 'Microcentrifuge tubes 1.5 ml', unit: 'Pack', reorder: 15, storage: 'Room temperature', lots: [] },
  { code: 'LAB-0005', name: 'Saliva collection kit', unit: 'Piece', reorder: 50, storage: 'Room temperature', lots: [['SCK1102', 500, 120, -15]] },
  { code: 'LAB-0006', name: 'Reagent buffer A', unit: 'Bottle', reorder: 4, storage: '2 to 8 °C', lots: [['BUFA01', -10, 3, -100], ['BUFA02', 90, 6, -5]] },
  { code: 'LAB-0007', name: 'Control serum', unit: 'Bottle', reorder: 2, storage: 'minus 20 °C', lots: [['CSR0712', 20, 4, -40]] },
  { code: 'LAB-0008', name: 'Test strips', unit: 'Box', reorder: 30, storage: 'Room temperature', lots: [['STR3301', 250, 30, -10]] },
  { code: 'LAB-0009', name: 'Lens tissue', unit: 'Pack', reorder: 5, storage: 'Room temperature', lots: [['LNS0101', 700, 40, -60]] },
  { code: 'LAB-0010', name: 'Calibration solution', unit: 'Bottle', reorder: 3, storage: '2 to 8 °C', lots: [['CAL5501', 120, 8, -12]] },
  { code: 'LAB-0011', name: 'Cryo vials 2 ml', unit: 'Box', reorder: 10, storage: 'minus 20 °C', lots: [['CRY0402', 365, 15, -25]] },
  { code: 'LAB-0012', name: 'Sample labels', unit: 'Pack', reorder: 0, storage: 'Room temperature', lots: [['LBL7788', 900, 50, -8]] },
];

export async function resetWorkspace(ws) {
  await ensureTables();
  for (const t of ['sk_users', 'sk_items', 'sk_lots', 'sk_history']) await q(`DELETE FROM ${t} WHERE ws = $1`, [ws]);
  await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2`, [TOOL, ws]);
  await q(`DELETE FROM flags WHERE tool = $1 AND ws = $2`, [TOOL, ws]);
  const created = new Date(Date.now() - 120 * DAY).toISOString();
  for (const u of SEED_USERS) {
    await q(`INSERT INTO sk_users (id, ws, full_name, email, role, status, password_hash, must_change, failed, locked, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,0,$8,'seed')`,
      [uid(), ws, u.full_name, u.email, u.role, u.status, hashPassword(u.password), created]);
  }
  const today = istDate();
  for (const it of SEED_ITEMS) {
    const id = uid();
    await q(`INSERT INTO sk_items (id, ws, code, name, unit, reorder, storage, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'seed')`,
      [id, ws, it.code, it.name, it.unit, it.reorder, it.storage, created]);
    let running = 0;
    for (const [lot, exp, qty, rec] of it.lots) {
      const at = new Date(Date.now() + rec * DAY).toISOString();
      await q(`INSERT INTO sk_lots (id, ws, item_id, lot_no, expiry, qty, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [uid(), ws, id, lot, addDays(today, exp), qty, at]);
      await q(`INSERT INTO sk_history (id, ws, at, actor, action, item, qty_before, qty_after, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [uid(), ws, at, 'store@lab.test', 'Received', `${it.code} ${it.name}`, String(running), String(running + qty), `Lot ${lot}, expiry ${fmtDate(addDays(today, exp))}, quantity ${qty}`]);
      running += qty;
    }
  }
}

export async function ensureSeeded(ws) {
  await ensureTables();
  const r = await one(`SELECT COUNT(*) AS n FROM sk_users WHERE ws = $1`, [ws]);
  if (Number(r.n) === 0) await resetWorkspace(ws);
}

export async function counts(ws) {
  await ensureTables();
  const u = await one(`SELECT COUNT(*) AS n FROM sk_users WHERE ws = $1`, [ws]);
  const i = await one(`SELECT COUNT(*) AS n FROM sk_items WHERE ws = $1`, [ws]);
  return { users: Number(u.n), records: Number(i.n) };
}

// ---------- stock helpers ----------
async function itemsWithQty(ws) {
  const items = await q(`SELECT * FROM sk_items WHERE ws = $1`, [ws]);
  const lots = await q(`SELECT * FROM sk_lots WHERE ws = $1`, [ws]);
  const today = istDate();
  return items.map((it) => {
    const mine = lots.filter((l) => l.item_id === it.id);
    const qty = mine.reduce((s, l) => s + Number(l.qty), 0);
    const usable = mine.filter((l) => !isExpired(l, today)).reduce((s, l) => s + Number(l.qty), 0);
    return { ...it, reorder: Number(it.reorder), qty, usable, lots: mine };
  });
}
function stockStatus(item, flags) {
  if (item.qty <= 0) return 'Out of stock';
  if (flags.M11 ? item.qty < item.reorder : item.qty <= item.reorder) return 'Low stock';
  return 'In stock';
}
async function itemQty(ws, itemId) {
  const r = await one(`SELECT COALESCE(SUM(qty),0) AS n FROM sk_lots WHERE ws = $1 AND item_id = $2`, [ws, itemId]);
  return Number(r.n);
}
async function history(ws, actor, action, item, before, after, details) {
  await q(`INSERT INTO sk_history (id, ws, at, actor, action, item, qty_before, qty_after, details) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [uid(), ws, nowIso(), actor, action, item || '', before === null || before === undefined ? '' : String(before), after === null || after === undefined ? '' : String(after), details || '']);
}

// ---------- validation ----------
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;
function checkNewPassword(pw) {
  const v = String(pw ?? '');
  if (!v) return 'New password is required.';
  if (v.length < 10 || v.length > 20) return 'Password must be 10 to 20 characters.';
  if (!/[A-Z]/.test(v) || !/[a-z]/.test(v) || !/[0-9]/.test(v)) return 'Password must contain at least 1 capital letter, 1 small letter and 1 digit.';
  return null;
}
const wholeNumber = (raw) => /^[0-9]+$/.test(String(raw ?? '').trim());
function tempPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyz';
  const pick = (s) => s[crypto.randomInt(s.length)];
  return `Tmp${pick('ABCDEFGHJKLMNPQRSTUVWXYZ')}${pick(letters)}${pick(letters)}${crypto.randomInt(1000, 9999)}`;
}

// ---------- page shell ----------
const EXTRA_CSS = `.pill.low{background:#fff4e5;color:#8a4b00}.pill.outs{background:#fdecea;color:#7a1c13}.pill.ok{background:#e7f6ec;color:#14532d}
tr.expired td{color:#b42318}.pill.exp{background:#b42318;color:#fff}.pill.soon{background:#fff4e5;color:#8a4b00}`;
function shell({ ws, user, flags, title, body, nav }) {
  const can = (p) => user && ACCESS[p].includes(user.role);
  const links = user && !Number(user.must_change)
    ? [
        ['items', 'Items', `${BASE}/${ws.slug}/items`],
        ...(can('receive') ? [['receive', 'Receive', `${BASE}/${ws.slug}/receive`]] : []),
        ['issue', 'Issue', `${BASE}/${ws.slug}/issue`],
        ...(can('adjust') && flags.F_ADJUST ? [['adjust', 'Adjust', `${BASE}/${ws.slug}/adjust`]] : []),
        ...(can('history') ? [['history', 'History', `${BASE}/${ws.slug}/history`]] : []),
        ...(can('reports') && flags.F_REPORTS ? [['reports', 'Reports', `${BASE}/${ws.slug}/reports`]] : []),
        ...(can('users') ? [['users', 'Users', `${BASE}/${ws.slug}/users`]] : []),
        ['help', 'Help', `${BASE}/${ws.slug}/help`],
      ]
    : [];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - Stock Keeper</title><style>${BASE_CSS}${EXTRA_CSS}</style>${NO_BFCACHE_JS}</head><body>
<header class="bar"><div class="brand">Stock Keeper</div><nav>${links.map(([k, t, h]) => `<a href="${h}" class="${k === nav ? 'on' : ''}">${t}</a>`).join('')}</nav>
${user ? `<div class="who"><span>${esc(user.full_name)} (${esc(user.role)})</span><form method="post" action="${BASE}/${ws.slug}/signout" style="margin:0"><button class="small secondary" type="submit">Sign out</button></form></div>` : ''}
</header><main>${body}</main><footer>Stock Keeper ${VERSION} TRAINING</footer></body></html>`;
}

const FLASH = {
  signedout: ['ok', 'You have signed out.'],
  pwchanged: ['ok', 'Password changed.'],
  itemadded: ['ok', 'Item added'],
  deactivated: ['ok', 'User deactivated'],
  unlocked: ['ok', 'User unlocked'],
};
function flash(url) {
  const m = url.searchParams.get('m');
  const f = FLASH[m];
  if (f) return `<div class="msg ${f[0]}">${esc(f[1])}</div>`;
  const t = url.searchParams.get('ok');
  return t ? `<div class="msg ok">${esc(t)}</div>` : '';
}
const errBox = (errors, k) => (errors[k] ? `<div class="err">${esc(errors[k])}</div>` : '');
const opts = (list, val, placeholder) => `${placeholder ? `<option value="">${esc(placeholder)}</option>` : ''}${list.map((o) => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}`;

// ---------- main handler ----------
export async function handle(req, res, ws, rest, url) {
  await ensureSeeded(ws.id);
  const body = await readBody(req);
  const flags = await flagsFor(ws.id);
  const page = '/' + rest.join('/');
  let user = null;
  const sid = parseCookies(req)[COOKIE];
  if (sid) {
    const s = await one(`SELECT * FROM sessions WHERE id = $1 AND tool = $2 AND ws = $3`, [sid, TOOL, ws.id]);
    if (s) user = await one(`SELECT * FROM sk_users WHERE id = $1 AND ws = $2`, [s.user_id, ws.id]);
    if (user && user.status !== 'Active') user = null;
  }
  const ctx = { req, res, ws, flags, body, url, user, page };
  ctx.L = (kind, action, details, outcome) =>
    log(req, { tool: TOOL, ws: ws.id, actor: user ? user.email : '(not signed in)', role: user ? user.role : '', kind, action, page, details, outcome });

  if (flags.F_MAINTENANCE) {
    await ctx.L(req.method === 'POST' ? 'action' : 'page', 'Maintenance page shown', {}, 'blocked');
    return send(res, 503, shell({ ws, user: null, flags, title: 'Maintenance', body: `<div class="card"><h1>Stock Keeper is under maintenance</h1><p>Please try again later.</p></div>` }));
  }

  const [a, b, c] = rest;
  if (!a || a === 'signin') return a === 'signin' && req.method === 'POST' ? signinPost(ctx) : signinGet(ctx);
  if (a === 'signout' && req.method === 'POST') return signout(ctx);
  if (!user) {
    await ctx.L('page', 'Redirected to Sign in (not signed in)', {}, 'redirect');
    return redirect(res, `${BASE}/${ws.slug}/signin`);
  }
  if (Number(user.must_change)) {
    if (a === 'change-password') return req.method === 'POST' ? changePasswordPost(ctx) : changePasswordGet(ctx, {});
    await ctx.L('page', 'Sent to Change password (temporary password still in use)', {}, 'redirect');
    return redirect(res, `${BASE}/${ws.slug}/change-password`);
  }
  if (a === 'change-password') return redirect(res, `${BASE}/${ws.slug}/items`);

  const gate = async (p, extraOk = false) => {
    if (ACCESS[p].includes(user.role) || extraOk) return true;
    await denied(ctx, `Opened ${p} page`);
    return false;
  };

  if (a === 'items' && !b) return (await gate('items')) && itemsList(ctx);
  if (a === 'items' && b === 'new') return (await gate('additem')) && (req.method === 'POST' ? itemCreate(ctx) : itemForm(ctx, {}, {}));
  if (a === 'items' && b) return (await gate('items')) && itemView(ctx, b);
  if (a === 'receive') return (await gate('receive')) && (req.method === 'POST' ? receivePost(ctx) : receiveForm(ctx, {}, {}));
  if (a === 'issue') return (await gate('issue')) && (req.method === 'POST' ? issuePost(ctx) : issueForm(ctx, {}, {}));
  if (a === 'adjust') {
    if (!flags.F_ADJUST) return notFound(ctx);
    const techBypass = flags.M5 && user.role === 'Technician';
    return (await gate('adjust', techBypass)) && (req.method === 'POST' ? adjustPost(ctx) : adjustForm(ctx, {}, {}));
  }
  if (a === 'history') return (await gate('history')) && historyPage(ctx);
  if (a === 'reports') {
    if (!flags.F_REPORTS) return notFound(ctx);
    if (!(await gate('reports'))) return;
    return b === 'stock-summary.csv' ? stockCsv(ctx) : reportsPage(ctx);
  }
  if (a === 'users' && !b) return (await gate('users')) && usersList(ctx);
  if (a === 'users' && b === 'new') return (await gate('users')) && (req.method === 'POST' ? userCreate(ctx) : userForm(ctx, {}, {}));
  if (a === 'users' && b && c === 'deactivate' && req.method === 'POST') return (await gate('users')) && userDeactivate(ctx, b);
  if (a === 'users' && b && c === 'unlock' && req.method === 'POST') return (await gate('users')) && userUnlock(ctx, b);
  if (a === 'help') return helpPage(ctx);
  return notFound(ctx);
}

async function notFound(ctx) {
  await ctx.L('page', 'Page not found', {}, 'not found');
  return send(ctx.res, 404, shell({ ...ctx, title: 'Not found', body: `<div class="card"><h1>Page not found</h1></div>` }));
}
async function denied(ctx, what) {
  const { res, req } = ctx;
  await ctx.L(req.method === 'POST' ? 'action' : 'page', what, req.method === 'POST' ? ctx.body : {}, 'access denied');
  send(res, 403, shell({ ...ctx, title: 'Access denied', body: `<div class="card"><h1>Access denied</h1></div>` }));
  return false;
}

// ---------- sign in / out (SK-01, SK-03, SK-04) ----------
async function signinGet(ctx, error, email) {
  const { res, ws, user, url } = ctx;
  if (user && !error) return redirect(res, `${BASE}/${ws.slug}/items`);
  if (!error) await ctx.L('page', 'Viewed Sign in page', {}, 'ok');
  const body = `<div class="card" style="max-width:460px;margin:40px auto"><h1>Sign in</h1>${flash(url)}${error ? `<div class="msg bad">${esc(error)}</div>` : ''}
<form method="post" action="${BASE}/${ws.slug}/signin" autocomplete="off">
<label for="email">Email</label><input type="text" id="email" name="email" value="${esc(email || '')}">
<label for="password">Password</label><input type="password" id="password" name="password">
<div style="margin-top:16px"><button type="submit">Sign in</button></div></form></div>`;
  return send(res, error ? 401 : 200, shell({ ...ctx, user: null, title: 'Sign in', body }));
}

async function signinPost(ctx) {
  const { body, ws, res, req, flags } = ctx;
  const email = String(body.email || '').trim();
  const u = email ? await one(`SELECT * FROM sk_users WHERE ws = $1 AND LOWER(email) = LOWER($2)`, [ws.id, email]) : null;
  const L = (action, outcome, role = '') => log(req, { tool: TOOL, ws: ws.id, actor: email || '(blank)', role, kind: 'auth', action, page: ctx.page, details: { email, password: body.password }, outcome });
  if (u && u.status !== 'Active') {
    await L('Sign in refused: inactive account', 'Your account is inactive. Contact your admin.', u.role);
    return signinGet({ ...ctx, user: null }, 'Your account is inactive. Contact your admin.', email);
  }
  if (u && Number(u.locked)) {
    await L('Sign in refused: account locked', 'Account locked. Contact your admin.', u.role);
    return signinGet({ ...ctx, user: null }, 'Account locked. Contact your admin.', email);
  }
  if (!u || !checkPassword(body.password || '', u.password_hash)) {
    if (u) {
      const failed = Number(u.failed) + 1;
      const limit = flags.M1 ? 4 : 3;
      const lock = failed >= limit ? 1 : 0;
      await q(`UPDATE sk_users SET failed = $1, locked = $2 WHERE id = $3`, [failed, lock, u.id]);
      if (lock) {
        await L(`Sign in failed (${failed} in a row): account locked`, 'Account locked. Contact your admin.', u.role);
        return signinGet({ ...ctx, user: null }, 'Account locked. Contact your admin.', email);
      }
      await L(`Sign in failed (${failed} in a row)`, 'Invalid email or password', u.role);
    } else {
      await L('Sign in failed (unknown email)', 'Invalid email or password');
    }
    return signinGet({ ...ctx, user: null }, 'Invalid email or password', email);
  }
  await q(`UPDATE sk_users SET failed = 0 WHERE id = $1`, [u.id]);
  const sid = uid();
  await q(`INSERT INTO sessions (id, tool, ws, user_id, created_at) VALUES ($1,$2,$3,$4,$5)`, [sid, TOOL, ws.id, u.id, nowIso()]);
  await log(req, { tool: TOOL, ws: ws.id, actor: u.email, role: u.role, kind: 'auth', action: Number(u.must_change) ? 'Signed in with temporary password' : 'Signed in', page: ctx.page, details: { email }, outcome: 'ok' });
  const next = Number(u.must_change) ? 'change-password' : 'items';
  return redirect(res, `${BASE}/${ws.slug}/${next}`, { 'Set-Cookie': cookie(COOKIE, sid, 60 * 60 * 12) });
}

async function signout(ctx) {
  const sid = parseCookies(ctx.req)[COOKIE];
  if (sid) await q(`DELETE FROM sessions WHERE id = $1`, [sid]);
  await ctx.L('auth', 'Signed out', {}, 'ok');
  return redirect(ctx.res, `${BASE}/${ctx.ws.slug}/signin?m=signedout`, { 'Set-Cookie': cookie(COOKIE, '', 0) });
}

async function changePasswordGet(ctx, errors) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed Change password page', {}, 'ok');
  const body = `<div class="card" style="max-width:520px;margin:40px auto"><h1>Set a new password</h1>
<p class="hint">You signed in with a temporary password. Set your own password to continue. It must be 10 to 20 characters with at least 1 capital letter, 1 small letter and 1 digit.</p>
<form method="post" action="${BASE}/${ctx.ws.slug}/change-password" autocomplete="off">
<label for="new_password">New password</label><input type="password" id="new_password" name="new_password">${errBox(errors, 'new_password')}
<div style="margin-top:16px"><button type="submit">Save password</button></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Set a new password', body }));
}

async function changePasswordPost(ctx) {
  const { body, user, flags } = ctx;
  const pw = String(body.new_password || '');
  let err = checkNewPassword(pw);
  if (!err && !flags.M3 && checkPassword(pw, user.password_hash)) err = 'New password cannot be the same as the temporary password.';
  if (err) {
    await ctx.L('action', 'Change password: rejected', { new_password: pw }, err);
    return changePasswordGet(ctx, { new_password: err });
  }
  await q(`UPDATE sk_users SET password_hash = $1, must_change = 0 WHERE id = $2`, [hashPassword(pw), user.id]);
  await ctx.L('action', 'Changed password (first sign-in)', { new_password: pw }, 'Password changed.');
  return redirect(ctx.res, `${BASE}/${ctx.ws.slug}/items?m=pwchanged`);
}

// ---------- items (SK-06, SK-09, SK-11, SK-12, SK-15) ----------
async function itemsList(ctx) {
  const { res, ws, flags, user, url } = ctx;
  const search = String(url.searchParams.get('q') || '').trim();
  const storage = String(url.searchParams.get('storage') || '');
  const sort = String(url.searchParams.get('sort') || 'code');
  const dir = url.searchParams.get('dir') === 'desc' ? 'desc' : 'asc';
  let items = await itemsWithQty(ws.id);
  if (search) items = items.filter((i) => i.code.toLowerCase().includes(search.toLowerCase()) || i.name.toLowerCase().includes(search.toLowerCase()));
  if (storage) items = items.filter((i) => i.storage === storage);
  const cmp = {
    name: (x, y) => x.name.localeCompare(y.name, 'en', { sensitivity: 'base' }),
    qty: (x, y) => x.qty - y.qty,
    code: (x, y) => x.code.localeCompare(y.code),
  }[sort] || ((x, y) => x.code.localeCompare(y.code));
  items.sort((x, y) => (dir === 'desc' ? -cmp(x, y) : cmp(x, y)));
  await ctx.L('page', search || storage || sort !== 'code' ? 'Viewed Items (search/filter/sort)' : 'Viewed Items', { search, storage, sort, dir, shown: items.length }, 'ok');
  const qs = (o) => { const p = new URLSearchParams(); if (search) p.set('q', search); if (storage) p.set('storage', storage); for (const [k, v] of Object.entries(o)) p.set(k, v); return p.toString(); };
  const sortLink = (key, label) => {
    const next = sort === key && dir === 'asc' ? 'desc' : 'asc';
    const arrow = sort === key ? (dir === 'asc' ? ' ▲' : ' ▼') : '';
    return `<a href="${BASE}/${ws.slug}/items?${qs({ sort: key, dir: next })}">${label}${arrow}</a>`;
  };
  const pill = (s) => `<span class="pill ${s === 'Low stock' ? 'low' : s === 'Out of stock' ? 'outs' : 'ok'}">${esc(s)}</span>`;
  const table = items.length
    ? `<table><thead><tr><th>Item code</th><th>${sortLink('name', 'Name')}</th><th>Unit</th><th>Storage</th><th>${sortLink('qty', 'Quantity')}</th><th>Reorder level</th><th>Status</th></tr></thead><tbody>
${items.map((i) => `<tr><td><a href="${BASE}/${ws.slug}/items/${esc(i.id)}">${esc(i.code)}</a></td><td>${esc(i.name)}</td><td>${esc(i.unit)}</td><td>${esc(i.storage)}</td><td>${i.qty}</td><td>${i.reorder}</td><td>${pill(stockStatus(i, flags))}</td></tr>`).join('')}</tbody></table>`
    : `<div class="card">No items found</div>`;
  const body = `<div class="row" style="justify-content:space-between"><h1>Items</h1>${ACCESS.additem.includes(user.role) ? `<a class="btn" href="${BASE}/${ws.slug}/items/new">Add item</a>` : ''}</div>${flash(url)}
<form method="get" action="${BASE}/${ws.slug}/items" class="row" style="margin-bottom:16px"><input type="text" name="q" value="${esc(search)}" placeholder="Search by item code or name" style="max-width:300px">
<select name="storage" style="max-width:220px">${opts(STORAGE, storage, 'All storage')}</select><input type="hidden" name="sort" value="${esc(sort)}"><input type="hidden" name="dir" value="${esc(dir)}"><button type="submit">Apply</button>${search || storage ? `<a class="btn secondary" href="${BASE}/${ws.slug}/items">Clear</a>` : ''}</form>${table}`;
  return send(res, 200, shell({ ...ctx, title: 'Items', body, nav: 'items' }));
}

async function itemView(ctx, id) {
  const { res, ws, flags } = ctx;
  const item = (await itemsWithQty(ws.id)).find((i) => i.id === id);
  if (!item) return notFound(ctx);
  await ctx.L('page', `Viewed item ${item.code}`, { code: item.code }, 'ok');
  const today = istDate();
  const lots = [...item.lots].sort((x, y) => x.expiry.localeCompare(y.expiry));
  const body = `<h1>${esc(item.code)} ${esc(item.name)}</h1>${flash(ctx.url)}<div class="card"><table>
<tr><th style="width:200px">Item code</th><td>${esc(item.code)}</td></tr><tr><th>Name</th><td>${esc(item.name)}</td></tr><tr><th>Unit</th><td>${esc(item.unit)}</td></tr>
<tr><th>Storage</th><td>${esc(item.storage)}</td></tr><tr><th>Reorder level</th><td>${item.reorder}</td></tr><tr><th>Quantity</th><td>${item.qty}</td></tr><tr><th>Usable (not expired)</th><td>${item.usable}</td></tr><tr><th>Status</th><td>${esc(stockStatus(item, flags))}</td></tr></table></div>
<h2>Lots</h2>${lots.length ? `<table><thead><tr><th>Lot number</th><th>Expiry date</th><th>Quantity</th><th>Received</th><th></th></tr></thead><tbody>
${lots.map((l) => `<tr class="${isExpired(l, today) ? 'expired' : ''}"><td>${esc(l.lot_no)}</td><td>${esc(fmtDate(l.expiry))}</td><td>${Number(l.qty)}</td><td>${esc(istMinute(l.received_at))}</td><td>${isExpired(l, today) ? '<span class="pill exp">Expired</span>' : expiresSoon(l, today) ? '<span class="pill soon">Expires soon</span>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="card">No lots yet.</div>'}
<p style="margin-top:16px"><a class="btn secondary" href="${BASE}/${ws.slug}/items">Back to Items</a></p>`;
  return send(res, 200, shell({ ...ctx, title: item.code, body, nav: 'items' }));
}

async function itemForm(ctx, v, errors) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed Add item form', {}, 'ok');
  const body = `<h1>Add item</h1><div class="card"><form method="post" action="${BASE}/${ctx.ws.slug}/items/new" autocomplete="off" novalidate>
<label for="code">Item code</label><input type="text" id="code" name="code" value="${esc(v.code || '')}" placeholder="LAB-0000">${errBox(errors, 'code')}
<label for="name">Name</label><input type="text" id="name" name="name" value="${esc(v.name || '')}">${errBox(errors, 'name')}
<label for="unit">Unit</label><select id="unit" name="unit">${opts(UNITS, v.unit, 'Select unit')}</select>${errBox(errors, 'unit')}
<label for="reorder">Reorder level</label><input type="number" id="reorder" name="reorder" value="${esc(v.reorder ?? '')}" style="max-width:140px">${errBox(errors, 'reorder')}
<label for="storage">Storage</label><select id="storage" name="storage">${opts(STORAGE, v.storage, 'Select storage')}</select>${errBox(errors, 'storage')}
<p class="hint">New items start with quantity 0. Use Receive to add stock.</p>
<div class="row" style="margin-top:12px"><button type="submit">Save item</button><a class="btn secondary" href="${BASE}/${ctx.ws.slug}/items">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Add item', body, nav: 'items' }));
}

async function itemCreate(ctx) {
  const { body, ws, flags, user } = ctx;
  const errors = {};
  const code = String(body.code ?? '').trim();
  const codeRe = flags.M6 ? /^LAB-[0-9]{4,5}$/ : /^LAB-[0-9]{4}$/;
  if (!code) errors.code = 'Item code is required.';
  else if (!codeRe.test(code)) errors.code = 'Item code must be LAB- followed by exactly 4 digits, for example LAB-0042.';
  else if (await one(`SELECT id FROM sk_items WHERE ws = $1 AND code = $2`, [ws.id, code])) errors.code = 'Item code already exists.';
  const name = String(body.name ?? '').trim();
  if (!name) errors.name = 'Name is required.';
  else if (name.length < 3 || name.length > 60) errors.name = 'Name must be 3 to 60 characters.';
  if (!UNITS.includes(body.unit)) errors.unit = 'Please select a unit.';
  const reorderRaw = String(body.reorder ?? '').trim();
  if (!wholeNumber(reorderRaw) || Number(reorderRaw) > 999) errors.reorder = 'Reorder level must be a whole number from 0 to 999.';
  if (!STORAGE.includes(body.storage)) errors.storage = 'Please select a storage condition.';
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Add item: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return itemForm(ctx, body, errors);
  }
  const id = uid();
  await q(`INSERT INTO sk_items (id, ws, code, name, unit, reorder, storage, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, ws.id, code, name, body.unit, Number(reorderRaw), body.storage, nowIso(), user.email]);
  await ctx.L('action', `Added item ${code}`, body, 'Item added');
  return redirect(ctx.res, `${BASE}/${ws.slug}/items/${id}?m=itemadded`);
}

// ---------- receive (SK-07) ----------
async function itemOptions(ws, selected) {
  const items = (await q(`SELECT * FROM sk_items WHERE ws = $1`, [ws])).sort((x, y) => x.code.localeCompare(y.code));
  return `<option value="">Select item</option>${items.map((i) => `<option value="${esc(i.id)}" ${i.id === selected ? 'selected' : ''}>${esc(i.code)} ${esc(i.name)}</option>`).join('')}`;
}

async function receiveForm(ctx, v, errors, okMsg) {
  if (!Object.keys(errors).length && !okMsg) await ctx.L('page', 'Viewed Receive stock form', {}, 'ok');
  const body = `<h1>Receive stock</h1>${okMsg ? `<div class="msg ok">${esc(okMsg)}</div>` : ''}<div class="card"><form method="post" action="${BASE}/${ctx.ws.slug}/receive" autocomplete="off" novalidate>
<label for="item">Item</label><select id="item" name="item">${await itemOptions(ctx.ws.id, v.item)}</select>${errBox(errors, 'item')}
<label for="qty">Quantity</label><input type="number" id="qty" name="qty" value="${esc(v.qty ?? '')}" style="max-width:140px">${errBox(errors, 'qty')}
<label for="lot">Lot number</label><input type="text" id="lot" name="lot" value="${esc(v.lot || '')}">${errBox(errors, 'lot')}
<label for="expiry">Expiry date</label><input type="date" id="expiry" name="expiry" value="${esc(v.expiry || '')}" style="max-width:200px">${errBox(errors, 'expiry')}
<div class="row" style="margin-top:16px"><button type="submit">Receive</button><a class="btn secondary" href="${BASE}/${ctx.ws.slug}/items">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Receive stock', body, nav: 'receive' }));
}

async function receivePost(ctx) {
  const { body, ws, flags, user } = ctx;
  const errors = {};
  const item = body.item ? await one(`SELECT * FROM sk_items WHERE ws = $1 AND id = $2`, [ws.id, body.item]) : null;
  if (!item) errors.item = 'Please select an item.';
  const qtyRaw = String(body.qty ?? '').trim();
  if (!wholeNumber(qtyRaw) || Number(qtyRaw) < 1 || Number(qtyRaw) > 500) errors.qty = 'Quantity must be a whole number from 1 to 500.';
  const lot = String(body.lot ?? '').trim();
  if (!lot) errors.lot = 'Lot number is required.';
  else if (!/^[A-Za-z0-9]{4,12}$/.test(lot)) errors.lot = 'Lot number must be 4 to 12 letters or digits.';
  const expiry = String(body.expiry ?? '').trim();
  const today = istDate();
  if (!expiry) errors.expiry = 'Expiry date is required.';
  else if (!/^\d{4}-\d{2}-\d{2}$/.test(expiry)) errors.expiry = 'Expiry date is not a valid date.';
  else if (flags.M7 ? expiry < today : expiry <= today) errors.expiry = 'Expiry date must be later than today.';
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Receive: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return receiveForm(ctx, body, errors);
  }
  const n = Number(qtyRaw);
  const before = await itemQty(ws.id, item.id);
  await q(`INSERT INTO sk_lots (id, ws, item_id, lot_no, expiry, qty, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [uid(), ws.id, item.id, lot, expiry, n, nowIso()]);
  const after = await itemQty(ws.id, item.id);
  await history(ws.id, user.email, 'Received', `${item.code} ${item.name}`, before, after, `Lot ${lot}, expiry ${fmtDate(expiry)}, quantity ${n}`);
  const okMsg = `Stock received: ${n} added to ${item.code}. New quantity: ${after}.`;
  await ctx.L('action', `Received ${n} of ${item.code}`, body, okMsg);
  return receiveForm(ctx, {}, {}, okMsg);
}

// ---------- issue (SK-08, SK-09, SK-16) ----------
async function issueForm(ctx, v, errors, okMsg) {
  if (!Object.keys(errors).length && !okMsg) await ctx.L('page', 'Viewed Issue stock form', {}, 'ok');
  const body = `<h1>Issue stock</h1>${okMsg ? `<div class="msg ok">${esc(okMsg)}</div>` : ''}<div class="card"><form method="post" action="${BASE}/${ctx.ws.slug}/issue" autocomplete="off" novalidate>
<input type="hidden" name="step" value="check">
<label for="item">Item</label><select id="item" name="item">${await itemOptions(ctx.ws.id, v.item)}</select>${errBox(errors, 'item')}
<label for="qty">Quantity</label><input type="number" id="qty" name="qty" value="${esc(v.qty ?? '')}" style="max-width:140px">${errBox(errors, 'qty')}
${ctx.user.role === 'Technician' ? '<p class="hint">Technicians can issue at most 10 per issue.</p>' : ''}
<div class="row" style="margin-top:16px"><button type="submit">Next</button><a class="btn secondary" href="${BASE}/${ctx.ws.slug}/items">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Issue stock', body, nav: 'issue' }));
}

// Lots to take from: expiring first (correct) or newest received first (bug M9). Expired lots are never used.
function pickLots(lots, n, flags) {
  const today = istDate();
  const usable = lots.filter((l) => !isExpired(l, today) && Number(l.qty) > 0);
  usable.sort(flags.M9 ? (x, y) => y.received_at.localeCompare(x.received_at) : (x, y) => x.expiry.localeCompare(y.expiry) || x.received_at.localeCompare(y.received_at));
  const out = [];
  let left = n;
  for (const l of usable) {
    if (left <= 0) break;
    const take = Math.min(left, Number(l.qty));
    out.push({ lot: l, take });
    left -= take;
  }
  return out;
}

async function issuePost(ctx) {
  const { body, ws, flags, user } = ctx;
  const errors = {};
  const item = body.item ? (await itemsWithQty(ws.id)).find((i) => i.id === body.item) : null;
  if (!item) errors.item = 'Please select an item.';
  const qtyRaw = String(body.qty ?? '').trim();
  const n = Number(qtyRaw);
  if (!wholeNumber(qtyRaw) || n < 1) errors.qty = 'Quantity must be a whole number of at least 1.';
  else if (user.role === 'Technician' && n > (flags.M8 ? 11 : 10)) errors.qty = 'Technicians can issue at most 10 per issue.';
  else if (item && n > item.usable) errors.qty = `Only ${item.usable} usable (not expired) in stock.`;
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Issue: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return issueForm(ctx, body, errors);
  }
  const plan = pickLots(item.lots, n, flags);
  const lotText = plan.map((p) => `${p.lot.lot_no} (${p.take})`).join(', ');
  if (body.step !== 'confirm') {
    await ctx.L('page', `Issue: confirm page for ${n} of ${item.code}`, body, 'shown');
    const page = `<h1>Confirm issue</h1><div class="card"><p>Please check before you confirm.</p><table>
<tr><th style="width:200px">Item</th><td>${esc(item.code)} ${esc(item.name)}</td></tr><tr><th>Quantity</th><td>${n}</td></tr><tr><th>Taken from lot(s)</th><td>${esc(lotText)}</td></tr><tr><th>Quantity after issue</th><td>${item.qty - n}</td></tr></table>
<form method="post" action="${BASE}/${ws.slug}/issue" class="row" style="margin-top:16px"><input type="hidden" name="step" value="confirm"><input type="hidden" name="item" value="${esc(item.id)}"><input type="hidden" name="qty" value="${n}">
<button type="submit">Confirm issue</button><a class="btn secondary" href="${BASE}/${ws.slug}/issue">Back</a></form></div>`;
    return send(ctx.res, 200, shell({ ...ctx, title: 'Confirm issue', body: page, nav: 'issue' }));
  }
  const before = item.qty;
  for (const p of plan) await q(`UPDATE sk_lots SET qty = qty - $1 WHERE id = $2`, [p.take, p.lot.id]);
  const after = await itemQty(ws.id, item.id);
  await history(ws.id, user.email, 'Issued', `${item.code} ${item.name}`, before, after, `Quantity ${n}; lot(s) ${lotText}`);
  const okMsg = `Issued ${n} of ${item.code}. Taken from lot(s): ${lotText}. New quantity: ${after}.`;
  await ctx.L('action', `Issued ${n} of ${item.code}`, body, okMsg);
  return issueForm(ctx, {}, {}, okMsg);
}

// ---------- adjust (SK-10) ----------
async function adjustForm(ctx, v, errors, okMsg) {
  if (!Object.keys(errors).length && !okMsg) await ctx.L('page', 'Viewed Adjust stock form', {}, ctx.user.role === 'Technician' ? 'ok (Technician opened Adjust)' : 'ok');
  const lots = await q(`SELECT l.*, i.code AS code FROM sk_lots l JOIN sk_items i ON i.id = l.item_id WHERE l.ws = $1`, [ctx.ws.id]);
  lots.sort((x, y) => x.code.localeCompare(y.code) || x.expiry.localeCompare(y.expiry));
  const body = `<h1>Adjust stock</h1>${okMsg ? `<div class="msg ok">${esc(okMsg)}</div>` : ''}<div class="card"><form method="post" action="${BASE}/${ctx.ws.slug}/adjust" autocomplete="off" novalidate>
<label for="lot">Item and lot</label><select id="lot" name="lot"><option value="">Select item and lot</option>${lots.map((l) => `<option value="${esc(l.id)}" ${l.id === v.lot ? 'selected' : ''}>${esc(l.code)}, lot ${esc(l.lot_no)} (quantity ${Number(l.qty)})</option>`).join('')}</select>${errBox(errors, 'lot')}
<label for="direction">Add or remove</label><select id="direction" name="direction">${opts(['Add', 'Remove'], v.direction, 'Select')}</select>${errBox(errors, 'direction')}
<label for="qty">Quantity</label><input type="number" id="qty" name="qty" value="${esc(v.qty ?? '')}" style="max-width:140px">${errBox(errors, 'qty')}
<label for="reason">Reason</label><select id="reason" name="reason" onchange="document.getElementById('detailsbox').style.display=this.value==='Other'?'block':'none'">${opts(REASONS, v.reason, 'Select reason')}</select>${errBox(errors, 'reason')}
<div id="detailsbox" style="display:${v.reason === 'Other' ? 'block' : 'none'}"><label for="details">Details</label><input type="text" id="details" name="details" value="${esc(v.details || '')}">${errBox(errors, 'details')}</div>
<div class="row" style="margin-top:16px"><button type="submit">Save adjustment</button><a class="btn secondary" href="${BASE}/${ctx.ws.slug}/items">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Adjust stock', body, nav: 'adjust' }));
}

async function adjustPost(ctx) {
  const { body, ws, flags, user } = ctx;
  const errors = {};
  const lot = body.lot ? await one(`SELECT * FROM sk_lots WHERE ws = $1 AND id = $2`, [ws.id, body.lot]) : null;
  if (!lot) errors.lot = 'Please select an item and lot.';
  if (!['Add', 'Remove'].includes(body.direction)) errors.direction = 'Please choose Add or Remove.';
  const qtyRaw = String(body.qty ?? '').trim();
  const n = Number(qtyRaw);
  if (!wholeNumber(qtyRaw) || n < 1) errors.qty = 'Quantity must be a whole number of at least 1.';
  else if (lot && body.direction === 'Remove' && n > Number(lot.qty) && !flags.M10) errors.qty = `Quantity cannot go below 0. This lot has ${Number(lot.qty)}.`;
  if (!REASONS.includes(body.reason)) errors.reason = 'Please select a reason.';
  const details = String(body.details ?? '').trim();
  if (body.reason === 'Other' && !details) errors.details = 'Details are required when the reason is Other.';
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Adjust: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return adjustForm(ctx, body, errors);
  }
  const item = await one(`SELECT * FROM sk_items WHERE ws = $1 AND id = $2`, [ws.id, lot.item_id]);
  const before = await itemQty(ws.id, item.id);
  await q(`UPDATE sk_lots SET qty = qty + $1 WHERE id = $2`, [body.direction === 'Add' ? n : -n, lot.id]);
  const after = await itemQty(ws.id, item.id);
  const reason = body.reason === 'Other' ? `Other: ${details}` : body.reason;
  await history(ws.id, user.email, 'Adjusted', `${item.code} ${item.name}`, before, flags.M12 ? before : after, `${body.direction} ${n}, lot ${lot.lot_no}, reason ${reason}`);
  const okMsg = `Adjustment saved: ${body.direction === 'Add' ? 'added' : 'removed'} ${n} ${body.direction === 'Add' ? 'to' : 'from'} ${item.code} lot ${lot.lot_no}. New quantity: ${after}.`;
  await ctx.L('action', `Adjusted ${item.code}: ${body.direction} ${n}`, body, okMsg);
  return adjustForm(ctx, {}, {}, okMsg);
}

// ---------- history (SK-13) ----------
async function historyPage(ctx) {
  const rows = await q(`SELECT * FROM sk_history WHERE ws = $1 ORDER BY at DESC LIMIT 500`, [ctx.ws.id]);
  await ctx.L('page', 'Viewed History', { shown: rows.length }, 'ok');
  const body = `<h1>History</h1><p class="hint">Every receive, issue, adjustment, user creation and deactivation. History cannot be changed.</p>
<table><thead><tr><th>Date and time (IST)</th><th>User</th><th>Action</th><th>Item</th><th>Quantity before</th><th>Quantity after</th><th>Details</th></tr></thead><tbody>
${rows.map((r) => `<tr><td style="white-space:nowrap">${esc(istSecond(r.at))}</td><td>${esc(r.actor)}</td><td>${esc(r.action)}</td><td>${esc(r.item)}</td><td>${esc(r.qty_before)}</td><td>${esc(r.qty_after)}</td><td>${esc(r.details)}</td></tr>`).join('')}</tbody></table>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'History', body, nav: 'history' }));
}

// ---------- reports (SK-14, SK-17) ----------
async function reportsPage(ctx) {
  await ctx.L('page', 'Viewed Reports', {}, 'ok');
  const body = `<h1>Reports</h1><div class="card"><h2 style="margin-top:0">Stock summary</h2><p>Item code, Name, Quantity, Reorder level and Status for every item, as a CSV file you can open in a spreadsheet.</p>
<a class="btn" href="${BASE}/${ctx.ws.slug}/reports/stock-summary.csv">Download Stock summary (CSV)</a></div>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Reports', body, nav: 'reports' }));
}

async function stockCsv(ctx) {
  const { ws, flags, res } = ctx;
  let items = (await itemsWithQty(ws.id)).sort((x, y) => x.code.localeCompare(y.code));
  if (flags.M13) items = items.filter((i) => i.qty !== 0);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Item code', 'Name', 'Quantity', 'Reorder level', 'Status'].map(cell).join(',')];
  for (const i of items) lines.push([i.code, i.name, i.qty, i.reorder, stockStatus(i, flags)].map(cell).join(','));
  await ctx.L('action', 'Downloaded Stock summary CSV', {}, `${items.length} items`);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="stock-summary-${istDate()}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end('\uFEFF' + lines.join('\r\n'));
}

// ---------- users (SK-02, SK-04) ----------
async function usersList(ctx, created) {
  const { res, ws, flags, user, url } = ctx;
  const users = (await q(`SELECT * FROM sk_users WHERE ws = $1`, [ws.id])).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.email.localeCompare(y.email));
  if (!created) await ctx.L('page', 'Viewed Users', { shown: users.length }, 'ok');
  const actions = (u) => {
    const out = [];
    if (u.status === 'Active' && (u.id !== user.id || flags.M4)) out.push(`<form method="post" action="${BASE}/${ws.slug}/users/${esc(u.id)}/deactivate" style="display:inline" onsubmit="return confirm('Deactivate ${esc(u.full_name)}?')"><button class="small danger" type="submit">Deactivate</button></form>`);
    if (Number(u.locked)) out.push(`<form method="post" action="${BASE}/${ws.slug}/users/${esc(u.id)}/unlock" style="display:inline"><button class="small" type="submit">Unlock</button></form>`);
    return out.join(' ');
  };
  const body = `<div class="row" style="justify-content:space-between"><h1>Users</h1><a class="btn" href="${BASE}/${ws.slug}/users/new">Create user</a></div>${flash(url)}${created || ''}
<table><thead><tr><th>Full name</th><th>Email</th><th>Role</th><th>Status</th><th>Locked</th><th></th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${esc(u.status)}</td><td>${Number(u.locked) ? 'Yes' : 'No'}</td><td style="white-space:nowrap">${actions(u)}</td></tr>`).join('')}</tbody></table>`;
  return send(res, 200, shell({ ...ctx, title: 'Users', body, nav: 'users' }));
}

async function userForm(ctx, v, errors) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed Create user form', {}, 'ok');
  const body = `<h1>Create user</h1><div class="card"><form method="post" action="${BASE}/${ctx.ws.slug}/users/new" autocomplete="off" novalidate>
<label for="full_name">Full name</label><input type="text" id="full_name" name="full_name" value="${esc(v.full_name || '')}">${errBox(errors, 'full_name')}
<label for="email">Email</label><input type="text" id="email" name="email" value="${esc(v.email || '')}">${errBox(errors, 'email')}
<label for="role">Role</label><select id="role" name="role">${opts(ROLES, v.role, 'Select role')}</select>${errBox(errors, 'role')}
<p class="hint">The tool creates a temporary password and shows it once.</p>
<div class="row" style="margin-top:12px"><button type="submit">Create user</button><a class="btn secondary" href="${BASE}/${ctx.ws.slug}/users">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Create user', body, nav: 'users' }));
}

async function userCreate(ctx) {
  const { body, ws, flags, user } = ctx;
  const errors = {};
  const fullName = String(body.full_name ?? '').trim();
  if (!fullName) errors.full_name = 'Full name is required.';
  else if (fullName.length > 60) errors.full_name = 'Full name can be up to 60 characters.';
  const email = String(body.email ?? '').trim();
  if (!email) errors.email = 'Email is required.';
  else if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address, for example name@lab.test.';
  else {
    const dup = flags.M2
      ? await one(`SELECT id FROM sk_users WHERE ws = $1 AND email = $2`, [ws.id, email])
      : await one(`SELECT id FROM sk_users WHERE ws = $1 AND LOWER(email) = LOWER($2)`, [ws.id, email]);
    if (dup) errors.email = 'A user with this email already exists.';
  }
  if (!ROLES.includes(body.role)) errors.role = 'Please select a role.';
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Create user: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return userForm(ctx, body, errors);
  }
  const temp = tempPassword();
  await q(`INSERT INTO sk_users (id, ws, full_name, email, role, status, password_hash, must_change, failed, locked, created_at, created_by) VALUES ($1,$2,$3,$4,$5,'Active',$6,1,0,0,$7,$8)`,
    [uid(), ws.id, fullName, email, body.role, hashPassword(temp), nowIso(), user.email]);
  await history(ws.id, user.email, 'User created', '', null, null, `${fullName} (${email}), role ${body.role}`);
  await ctx.L('action', `Created user ${email}`, { ...body, temporary_password_shown: temp }, 'User created');
  const box = `<div class="msg ok"><b>User created.</b> Temporary password for ${esc(email)}: <b style="font-family:ui-monospace,Menlo,monospace;font-size:16px">${esc(temp)}</b><br>Copy it now. It will not be shown again.</div>`;
  return usersList(ctx, box);
}

async function userDeactivate(ctx, id) {
  const { ws, flags, user, res } = ctx;
  const u = await one(`SELECT * FROM sk_users WHERE ws = $1 AND id = $2`, [ws.id, id]);
  if (!u) return redirect(res, `${BASE}/${ws.slug}/users`);
  if (u.id === user.id && !flags.M4) {
    await ctx.L('action', 'Deactivate own account: refused', { email: u.email }, 'You cannot deactivate your own account.');
    return usersList(ctx, `<div class="msg bad">You cannot deactivate your own account.</div>`);
  }
  await q(`UPDATE sk_users SET status = 'Inactive' WHERE id = $1`, [u.id]);
  await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2 AND user_id = $3`, [TOOL, ws.id, u.id]);
  await history(ws.id, user.email, 'User deactivated', '', null, null, `${u.full_name} (${u.email})`);
  await ctx.L('action', `Deactivated user ${u.email}`, { email: u.email, own_account: u.id === user.id }, 'User deactivated');
  if (u.id === user.id) return redirect(res, `${BASE}/${ws.slug}/signin`, { 'Set-Cookie': cookie(COOKIE, '', 0) });
  return redirect(res, `${BASE}/${ws.slug}/users?m=deactivated`);
}

async function userUnlock(ctx, id) {
  const { ws, user, res } = ctx;
  const u = await one(`SELECT * FROM sk_users WHERE ws = $1 AND id = $2`, [ws.id, id]);
  if (u) {
    await q(`UPDATE sk_users SET locked = 0, failed = 0 WHERE id = $1`, [u.id]);
    await ctx.L('action', `Unlocked user ${u.email}`, { email: u.email }, 'User unlocked');
  }
  return redirect(res, `${BASE}/${ws.slug}/users?m=unlocked`);
}

// ---------- help (SK-18) ----------
async function helpPage(ctx) {
  await ctx.L('page', 'Viewed Help', {}, 'ok');
  const tech = ctx.flags.M14 ? 'View items, receive stock and issue up to 10 per issue.' : 'View items and issue up to 10 per issue.';
  const body = `<h1>Help</h1><div class="card"><h2 style="margin-top:0">What each role can do</h2><table><thead><tr><th>Role</th><th>Can do</th></tr></thead><tbody>
<tr><td>Admin</td><td>Manage users, add and view items, receive, issue and adjust stock, view History, download reports.</td></tr>
<tr><td>Store Keeper</td><td>Add and view items, receive, issue and adjust stock, view History, download reports.</td></tr>
<tr><td>Technician</td><td>${tech}</td></tr></tbody></table></div>
<div class="card"><h2 style="margin-top:0">Stock words</h2><p><b>Low stock</b>: quantity is at or below the reorder level. <b>Out of stock</b>: quantity is 0. <b>Expired</b>: the lot's expiry date has been reached; it cannot be issued. <b>Expires soon</b>: the lot expires within 30 days.</p></div>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Help', body, nav: 'help' }));
}

// ---------- trainer: test data ----------
export async function dataPage(ws) {
  await ensureSeeded(ws.id);
  const users = (await q(`SELECT * FROM sk_users WHERE ws = $1`, [ws.id])).sort((x, y) => x.created_at.localeCompare(y.created_at));
  const items = (await itemsWithQty(ws.id)).sort((x, y) => x.code.localeCompare(y.code));
  const act = (action, fields, label, cls = 'small') => `<form method="post" style="display:inline"><input type="hidden" name="op" value="${action}">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}<button class="${cls}" type="submit">${label}</button></form>`;
  const today = istDate();
  return `
<div class="card"><h2 style="margin-top:0">Add a lot with any values</h2><p class="hint">No checks: use any quantity and any expiry date, for example a lot that expired yesterday, one expiring in exactly 30 or 31 days, or a lot to make quantity equal the reorder level. History is not written for trainer changes.</p>
<form method="post"><input type="hidden" name="op" value="add_lot"><div class="row">
<div><label>Item</label><select name="item">${items.map((i) => `<option value="${esc(i.id)}">${esc(i.code)} ${esc(i.name)}</option>`).join('')}</select></div>
<div><label>Lot number</label><input type="text" name="lot" value="TRN${Math.floor(Math.random() * 9000 + 1000)}"></div><div><label>Expiry date</label><input type="date" name="expiry" value="${addDays(today, 30)}"></div><div><label>Quantity</label><input type="number" name="qty" value="10"></div></div>
<div style="margin-top:12px"><button type="submit">Add lot</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Add an item with any values</h2><form method="post"><input type="hidden" name="op" value="add_item"><div class="row">
<div><label>Item code</label><input type="text" name="code"></div><div><label>Name</label><input type="text" name="name"></div><div><label>Unit</label><select name="unit">${opts(UNITS, 'Box')}</select></div>
<div><label>Reorder level</label><input type="number" name="reorder" value="5"></div><div><label>Storage</label><select name="storage">${opts(STORAGE, STORAGE[0])}</select></div></div>
<div style="margin-top:12px"><button type="submit">Add item</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Add a user with any values</h2><p class="hint">Tick "Must change password" to create a user who is sent to Set a new password at first sign-in.</p>
<form method="post"><input type="hidden" name="op" value="add_user"><div class="row"><div><label>Full name</label><input type="text" name="full_name"></div><div><label>Email</label><input type="text" name="email"></div><div><label>Password</label><input type="text" name="password"></div>
<div><label>Role</label><select name="role">${opts(ROLES, 'Technician')}</select></div><div><label>Status</label><select name="status"><option>Active</option><option>Inactive</option></select></div><div><label><input type="checkbox" name="must_change" value="1"> Must change password</label></div></div>
<div style="margin-top:12px"><button type="submit">Add user</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Users (${users.length})</h2><table><thead><tr><th>Full name</th><th>Email</th><th>Role</th><th>Status</th><th>Wrong tries</th><th>Locked</th><th></th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.email)}</td><td>${esc(u.role)}</td><td>${esc(u.status)}${Number(u.must_change) ? ' <span class="pill">temp password</span>' : ''}</td><td>${Number(u.failed)}</td><td>${Number(u.locked) ? 'Yes' : 'No'}</td>
<td style="text-align:right;white-space:nowrap"><form method="post" style="display:inline"><input type="hidden" name="op" value="reset_password"><input type="hidden" name="id" value="${esc(u.id)}"><input type="text" name="password" placeholder="New password" style="width:130px"><label style="display:inline;font-weight:400"><input type="checkbox" name="must_change" value="1"> temp</label><button class="small secondary" type="submit">Set</button></form>
${act('toggle_status', { id: u.id }, u.status === 'Active' ? 'Deactivate' : 'Activate', 'small secondary')} ${Number(u.locked) || Number(u.failed) ? act('unlock', { id: u.id }, 'Unlock', 'small secondary') : ''} ${act('remove_user', { id: u.id }, 'Remove', 'small danger')}</td></tr>`).join('')}
</tbody></table><div style="margin-top:12px">${act('signout_all', {}, 'Sign everyone out of this workspace', 'secondary')}</div></div>

<div class="card"><h2 style="margin-top:0">Items and lots</h2><table><thead><tr><th>Item</th><th>Reorder</th><th>Quantity</th><th>Lots (expiry, quantity)</th></tr></thead><tbody>
${items.map((i) => `<tr><td>${esc(i.code)} ${esc(i.name)}</td><td>${i.reorder}</td><td>${i.qty}</td><td>${i.lots.map((l) => `${esc(l.lot_no)} (${esc(fmtDate(l.expiry))}, ${Number(l.qty)}) ${act('remove_lot', { id: l.id }, 'x', 'small secondary')}`).join('<br>') || '-'}</td></tr>`).join('')}
</tbody></table></div>`;
}

export async function dataAction(ws, body) {
  await ensureTables();
  const op = body.op;
  if (op === 'add_lot') {
    const item = await one(`SELECT * FROM sk_items WHERE ws = $1 AND id = $2`, [ws.id, body.item]);
    if (!item) return 'Choose an item';
    await q(`INSERT INTO sk_lots (id, ws, item_id, lot_no, expiry, qty, received_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [uid(), ws.id, item.id, body.lot || 'TRN0001', body.expiry || addDays(istDate(), 30), parseInt(body.qty, 10) || 0, nowIso()]);
    return `Lot ${body.lot} added to ${item.code}`;
  }
  if (op === 'remove_lot') {
    await q(`DELETE FROM sk_lots WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'Lot removed';
  }
  if (op === 'add_item') {
    await q(`INSERT INTO sk_items (id, ws, code, name, unit, reorder, storage, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'TRAINER')`,
      [uid(), ws.id, body.code || '', body.name || '', body.unit || 'Box', parseInt(body.reorder, 10) || 0, body.storage || STORAGE[0], nowIso()]);
    return `Item ${body.code} added`;
  }
  if (op === 'add_user') {
    await q(`INSERT INTO sk_users (id, ws, full_name, email, role, status, password_hash, must_change, failed, locked, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,$9,'TRAINER')`,
      [uid(), ws.id, body.full_name || '', body.email || '', ROLES.includes(body.role) ? body.role : 'Technician', body.status === 'Inactive' ? 'Inactive' : 'Active', hashPassword(body.password || ''), body.must_change ? 1 : 0, nowIso()]);
    return `User ${body.email} added`;
  }
  if (op === 'reset_password') {
    if (!body.password) return 'Type a new password first';
    await q(`UPDATE sk_users SET password_hash = $1, must_change = $2 WHERE ws = $3 AND id = $4`, [hashPassword(body.password), body.must_change ? 1 : 0, ws.id, body.id]);
    return body.must_change ? 'Temporary password set' : 'Password changed';
  }
  if (op === 'toggle_status') {
    const u = await one(`SELECT * FROM sk_users WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    if (!u) return 'User not found';
    await q(`UPDATE sk_users SET status = $1 WHERE id = $2`, [u.status === 'Active' ? 'Inactive' : 'Active', u.id]);
    return `${u.email} is now ${u.status === 'Active' ? 'Inactive' : 'Active'}`;
  }
  if (op === 'unlock') {
    await q(`UPDATE sk_users SET locked = 0, failed = 0 WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'User unlocked and wrong-try count set to 0';
  }
  if (op === 'remove_user') {
    await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2 AND user_id = $3`, [TOOL, ws.id, body.id]);
    await q(`DELETE FROM sk_users WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'User removed';
  }
  if (op === 'signout_all') {
    await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2`, [TOOL, ws.id]);
    return 'Everyone signed out';
  }
  return null;
}
