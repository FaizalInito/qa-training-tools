// Visitor Pass: the "easy" practice tool.
// Requirements VP-01..VP-15. Hidden bugs E1..E9 are switched by flags (trainer page).
import { q, one } from '../lib/db.js';
import {
  uid, nowIso, esc, istDate, istCompact, istMinute, istToIso, hashPassword, checkPassword,
  parseCookies, readBody, send, redirect, cookie, log, getFlags, setFlag, BASE_CSS, NO_BFCACHE_JS,
} from '../lib/common.js';

export const TOOL = 'vp';
export const TOOL_NAME = 'Visitor Pass';
export const VERSION = 'v1.0';
const BASE = '/visitor-pass';
const COOKIE = 'vp_session';

// ---------- flags ----------
const internDefault = (ws) => ws !== 'trainer';
export const FLAG_DEFS = [
  { key: 'E1', type: 'bug', req: 'VP-03', label: 'Full name accepts digits (e.g. "Ravi2")', defaultFor: internDefault },
  { key: 'E2', type: 'bug', req: 'VP-03', label: 'Username accepts 16 characters', defaultFor: internDefault },
  { key: 'E3', type: 'bug', req: 'VP-03/04', label: 'Username accepts capital letters, so "RAVI01" can sit beside "ravi01"', defaultFor: internDefault },
  { key: 'E4', type: 'bug', req: 'VP-05', label: 'Receptionist who opens the Users page address sees the user list', defaultFor: internDefault },
  { key: 'E5', type: 'bug', req: 'VP-06', label: 'Mobile number starting with 5 is accepted', defaultFor: internDefault },
  { key: 'E6', type: 'bug', req: 'VP-06', label: 'Accompanying people accepts 6', defaultFor: internDefault },
  { key: 'E7', type: 'bug', req: 'VP-07', label: 'Purpose details can be left empty when Purpose is Other', defaultFor: internDefault },
  { key: 'E8', type: 'bug', req: 'VP-10', label: 'Check out button stays after check out; pressing it again changes the check-out time', defaultFor: internDefault },
  { key: 'E9', type: 'bug', req: 'VP-15', label: 'Footer shows "Visitor Pass v1.0" without TRAINING', defaultFor: internDefault },
  { key: 'F_SEARCH', type: 'feature', req: 'VP-11', label: 'Search box on the Visitor list', defaultFor: () => true },
  { key: 'F_CHECKOUT', type: 'feature', req: 'VP-10', label: 'Check out button', defaultFor: () => true },
  { key: 'F_DELETE', type: 'feature', req: 'VP-12', label: 'Delete visitor (Admin)', defaultFor: () => true },
  { key: 'F_OTHER', type: 'feature', req: 'VP-06/07', label: 'Purpose option "Other" with Purpose details', defaultFor: () => true },
  { key: 'F_ACCOMPANY', type: 'feature', req: 'VP-06', label: 'Accompanying people field', defaultFor: () => true },
  { key: 'F_MAINTENANCE', type: 'feature', req: '-', label: 'Maintenance mode: tool shows "under maintenance" and nobody can sign in', defaultFor: () => false },
];
export const flagsFor = (ws) => getFlags(TOOL, ws, FLAG_DEFS);

const PURPOSES = ['Meeting', 'Interview', 'Delivery', 'Other'];

// ---------- seed data ----------
const SEED_USERS = [
  { full_name: 'Asha Menon', username: 'admin01', password: 'Admin2026', role: 'Admin' },
  { full_name: 'Ravi Shetty', username: 'recep01', password: 'Recep2026', role: 'Receptionist' },
  { full_name: "Meera D'Souza", username: 'recep02', password: 'Recep2026', role: 'Receptionist' },
];
export const SEED_LOGINS = SEED_USERS.map((u) => `${u.role}: ${u.username} / ${u.password}`);
const SEED_HOSTS = ['Anil Rao', 'Priya Nair', 'Sanjay Gupta', 'Fatima Khan', 'Deepak Iyer', 'Kavya Reddy'];
const SEED_VISITORS = [
  { name: 'Rohit Verma', mobile: '9876543210', company: 'Brightline Labs', host: 0, purpose: 'Meeting', accompany: 1, out: true },
  { name: 'Sneha Pillai', mobile: '8123456789', company: '', host: 1, purpose: 'Interview', accompany: 0, out: true },
  { name: 'Arjun Das', mobile: '7012345678', company: 'QuickParcel', host: 2, purpose: 'Delivery', accompany: 0, out: true },
  { name: "Nisha O'Brien", mobile: '9988776655', company: 'Northwind Supplies', host: 3, purpose: 'Meeting', accompany: 2 },
  { name: 'Vikram Joshi', mobile: '6300123456', company: '', host: 4, purpose: 'Other', details: 'Air conditioner service', accompany: 1 },
  { name: 'Ananya Rao-Kulkarni', mobile: '9123456780', company: 'Greenfield Partners', host: 5, purpose: 'Meeting', accompany: 3 },
  { name: 'Mohammed Irfan', mobile: '8899001122', company: '', host: 0, purpose: 'Interview', accompany: 0 },
  { name: 'Lakshmi Narayanan', mobile: '7788990011', company: 'Sunrise Caterers', host: 1, purpose: 'Delivery', accompany: 1 },
  { name: 'Karan Mehta', mobile: '9000011111', company: 'Apex Audits', host: 2, purpose: 'Meeting', accompany: 0 },
  { name: 'Pooja Shah', mobile: '6000022222', company: '', host: 3, purpose: 'Other', details: 'Collect lost ID card', accompany: 0 },
];

export async function resetWorkspace(ws) {
  await q(`DELETE FROM vp_users WHERE ws = $1`, [ws]);
  await q(`DELETE FROM vp_hosts WHERE ws = $1`, [ws]);
  await q(`DELETE FROM vp_visitors WHERE ws = $1`, [ws]);
  await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2`, [TOOL, ws]);
  await q(`DELETE FROM flags WHERE tool = $1 AND ws = $2`, [TOOL, ws]);
  const created = nowIso();
  for (const u of SEED_USERS) {
    await q(`INSERT INTO vp_users (id, ws, full_name, username, password_hash, role, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [uid(), ws, u.full_name, u.username, hashPassword(u.password), u.role, created, 'seed']);
  }
  const hostIds = [];
  for (const h of SEED_HOSTS) {
    const id = uid();
    hostIds.push(id);
    await q(`INSERT INTO vp_hosts (id, ws, name, created_at) VALUES ($1,$2,$3,$4)`, [id, ws, h, created]);
  }
  const today = istDate();
  const midnight = Date.parse(istToIso(today, '00:00'));
  const now = Date.now();
  for (let i = 0; i < SEED_VISITORS.length; i++) {
    const v = SEED_VISITORS[i];
    let t = now - (SEED_VISITORS.length - i) * 18 * 60000;
    if (t < midnight) t = midnight + (i + 1) * 60000;
    const checkin = new Date(t).toISOString();
    const checkout = v.out ? new Date(Math.min(t + 40 * 60000, now)).toISOString() : null;
    await q(`INSERT INTO vp_visitors (id, ws, pass_no, name, mobile, company, host_id, host_name, purpose, purpose_details, accompany, status, checkin_at, checkin_date, checkout_at, created_by, deleted) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0)`,
      [uid(), ws, `VP-${istCompact(checkin)}-${String(i + 1).padStart(3, '0')}`, v.name, v.mobile, v.company, hostIds[v.host], SEED_HOSTS[v.host], v.purpose, v.details || '', v.accompany, v.out ? 'Checked out' : 'Checked in', checkin, today, checkout, 'seed']);
  }
}

export async function ensureSeeded(ws) {
  const r = await one(`SELECT COUNT(*) AS n FROM vp_users WHERE ws = $1`, [ws]);
  if (Number(r.n) === 0) await resetWorkspace(ws);
}

export async function counts(ws) {
  const u = await one(`SELECT COUNT(*) AS n FROM vp_users WHERE ws = $1`, [ws]);
  const v = await one(`SELECT COUNT(*) AS n FROM vp_visitors WHERE ws = $1 AND deleted = 0`, [ws]);
  return { users: Number(u.n), records: Number(v.n) };
}

export async function nextPassNo(ws, iso) {
  const prefix = `VP-${istCompact(iso)}-`;
  const rows = await q(`SELECT pass_no FROM vp_visitors WHERE ws = $1 AND pass_no LIKE $2`, [ws, `${prefix}%`]);
  let max = 0;
  for (const r of rows) {
    const n = parseInt(String(r.pass_no).slice(prefix.length), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(3, '0')}`;
}

// ---------- validation ----------
function checkPersonName(label, raw, allowDigits) {
  const v = String(raw ?? '').trim();
  if (!v) return `${label} is required.`;
  if (v.length < 2 || v.length > 40) return `${label} must be 2 to 40 characters.`;
  const re = allowDigits ? /^[A-Za-z0-9 '\-]+$/ : /^[A-Za-z '\-]+$/;
  if (!re.test(v)) return `${label} can contain only letters, spaces, hyphen (-) and apostrophe (').`;
  return null;
}
function checkUsername(raw, flags) {
  const v = String(raw ?? '');
  if (!v) return 'Username is required.';
  const max = flags.E2 ? 16 : 15;
  if (v.length < 5 || v.length > max) return 'Username must be 5 to 15 characters.';
  const re = flags.E3 ? /^[A-Za-z0-9]+$/ : /^[a-z0-9]+$/;
  if (!re.test(v)) return 'Username can contain only lowercase letters and digits.';
  return null;
}
function checkNewPassword(raw) {
  const v = String(raw ?? '');
  if (!v) return 'Password is required.';
  if (v.length < 8 || v.length > 20) return 'Password must be 8 to 20 characters.';
  if (!/[A-Za-z]/.test(v) || !/[0-9]/.test(v)) return 'Password must contain at least 1 letter and 1 digit.';
  return null;
}

// ---------- page shell ----------
function shell({ ws, user, flags, title, body, nav }) {
  const footer = flags.E9 ? `Visitor Pass ${VERSION}` : `Visitor Pass ${VERSION} TRAINING`;
  const links = user
    ? [
        ['visitors', 'Visitors', `${BASE}/${ws.slug}/visitors`],
        ['new', 'Add visitor', `${BASE}/${ws.slug}/visitors/new`],
        ...(user.role === 'Admin' ? [['users', 'Users', `${BASE}/${ws.slug}/users`]] : []),
      ]
    : [];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - Visitor Pass</title><style>${BASE_CSS}</style>${NO_BFCACHE_JS}</head><body>
<header class="bar"><div class="brand">Visitor Pass</div><nav>${links.map(([k, t, h]) => `<a href="${h}" class="${k === nav ? 'on' : ''}">${t}</a>`).join('')}</nav>
${user ? `<div class="who"><span>${esc(user.full_name)} (${esc(user.role)})</span><form method="post" action="${BASE}/${ws.slug}/signout" style="margin:0"><button class="small secondary" type="submit">Sign out</button></form></div>` : ''}
</header><main>${body}</main><footer>${esc(footer)}</footer></body></html>`;
}

const FLASH = {
  created: ['ok', 'User created'],
  saved: ['ok', 'Visitor saved'],
  checkedout: ['ok', 'Visitor checked out'],
  deleted: ['ok', 'Visitor entry deleted'],
  already: ['bad', 'This visitor is already checked out.'],
  signedout: ['ok', 'You have signed out.'],
};
function flash(url) {
  const f = FLASH[url.searchParams.get('m')];
  return f ? `<div class="msg ${f[0]}">${esc(f[1])}</div>` : '';
}

// ---------- main handler ----------
export async function handle(req, res, ws, rest, url) {
  await ensureSeeded(ws.id);
  const flags = await flagsFor(ws.id);
  const body = await readBody(req);
  const page = '/' + rest.join('/');
  const cookies = parseCookies(req);
  let user = null;
  const sid = cookies[COOKIE];
  if (sid) {
    const s = await one(`SELECT * FROM sessions WHERE id = $1 AND tool = $2 AND ws = $3`, [sid, TOOL, ws.id]);
    if (s) user = await one(`SELECT * FROM vp_users WHERE id = $1 AND ws = $2`, [s.user_id, ws.id]);
  }
  const ctx = { req, res, ws, flags, body, url, user, page };
  const L = (kind, action, details, outcome) =>
    log(req, { tool: TOOL, ws: ws.id, actor: user ? user.username : '(not signed in)', role: user ? user.role : '', kind, action, page, details, outcome });
  ctx.L = L;

  if (flags.F_MAINTENANCE) {
    await L(req.method === 'POST' ? 'action' : 'page', 'Maintenance page shown', {}, 'blocked');
    return send(res, 503, shell({ ws, user: null, flags, title: 'Maintenance', body: `<div class="card"><h1>Visitor Pass is under maintenance</h1><p>Please try again later.</p></div>` }));
  }

  const [a, b, c] = rest;
  if (!a || a === 'signin') return a === 'signin' && req.method === 'POST' ? signinPost(ctx) : signinGet(ctx);
  if (a === 'signout' && req.method === 'POST') return signout(ctx);
  if (!user) {
    await L('page', 'Redirected to Sign in (not signed in)', {}, 'redirect');
    return redirect(res, `${BASE}/${ws.slug}/signin`);
  }
  if (a === 'visitors' && !b) return visitorsList(ctx);
  if (a === 'visitors' && b === 'new') return req.method === 'POST' ? visitorCreate(ctx) : visitorForm(ctx, {}, {});
  if (a === 'visitors' && b && c === 'checkout' && req.method === 'POST') return visitorCheckout(ctx, b);
  if (a === 'visitors' && b && c === 'delete' && req.method === 'POST') return visitorDelete(ctx, b);
  if (a === 'visitors' && b && !c) return visitorView(ctx, b);
  if (a === 'users' && !b) return usersList(ctx);
  if (a === 'users' && b === 'new') return req.method === 'POST' ? userCreate(ctx) : userForm(ctx, {}, {});
  await L('page', 'Page not found', {}, 'not found');
  return send(res, 404, shell({ ws, user, flags, title: 'Not found', body: `<div class="card"><h1>Page not found</h1></div>` }));
}

async function denied(ctx, what) {
  const { res, ws, user, flags } = ctx;
  await ctx.L(ctx.req.method === 'POST' ? 'action' : 'page', what, ctx.req.method === 'POST' ? ctx.body : {}, 'access denied');
  return send(res, 403, shell({ ws, user, flags, title: 'No access', body: `<div class="card"><h1>You do not have access to this page</h1></div>` }));
}

// ---------- sign in / out (VP-01, VP-02) ----------
async function signinGet(ctx, error, username) {
  const { res, ws, flags, user, url } = ctx;
  if (user && !error) {
    await ctx.L('page', 'Sign in page opened while signed in; sent to Visitor list', {}, 'redirect');
    return redirect(res, `${BASE}/${ws.slug}/visitors`);
  }
  if (!error) await ctx.L('page', 'Viewed Sign in page', {}, 'ok');
  const body = `<div class="card" style="max-width:460px;margin:40px auto">
<h1>Sign in</h1>${flash(url)}${error ? `<div class="msg bad">${esc(error)}</div>` : ''}
<form method="post" action="${BASE}/${ws.slug}/signin" autocomplete="off">
<label for="username">Username</label><input type="text" id="username" name="username" value="${esc(username || '')}">
<label for="password">Password</label><input type="password" id="password" name="password">
<div style="margin-top:16px"><button type="submit">Sign in</button></div></form></div>`;
  return send(res, error ? 401 : 200, shell({ ws, user: null, flags, title: 'Sign in', body }));
}

async function signinPost(ctx) {
  const { body, ws, res } = ctx;
  const username = String(body.username || '');
  const u = username ? await one(`SELECT * FROM vp_users WHERE ws = $1 AND username = $2`, [ws.id, username]) : null;
  if (!u || !checkPassword(body.password || '', u.password_hash)) {
    await log(ctx.req, { tool: TOOL, ws: ws.id, actor: username || '(blank)', role: '', kind: 'auth', action: 'Sign in failed', page: ctx.page, details: { username, password: body.password }, outcome: 'Invalid username or password' });
    return signinGet({ ...ctx, user: null }, 'Invalid username or password', username);
  }
  const sid = uid();
  await q(`INSERT INTO sessions (id, tool, ws, user_id, created_at) VALUES ($1,$2,$3,$4,$5)`, [sid, TOOL, ws.id, u.id, nowIso()]);
  await log(ctx.req, { tool: TOOL, ws: ws.id, actor: u.username, role: u.role, kind: 'auth', action: 'Signed in', page: ctx.page, details: { username }, outcome: 'ok' });
  return redirect(res, `${BASE}/${ws.slug}/visitors`, { 'Set-Cookie': cookie(COOKIE, sid, 60 * 60 * 12) });
}

async function signout(ctx) {
  const { res, ws } = ctx;
  const sid = parseCookies(ctx.req)[COOKIE];
  if (sid) await q(`DELETE FROM sessions WHERE id = $1`, [sid]);
  await ctx.L('auth', 'Signed out', {}, 'ok');
  return redirect(res, `${BASE}/${ws.slug}/signin?m=signedout`, { 'Set-Cookie': cookie(COOKIE, '', 0) });
}

// ---------- visitors ----------
async function visitorsList(ctx) {
  const { res, ws, flags, user, url } = ctx;
  const search = flags.F_SEARCH ? String(url.searchParams.get('q') || '').trim() : '';
  let rows;
  if (search) {
    const like = `%${search.toLowerCase()}%`;
    rows = await q(`SELECT * FROM vp_visitors WHERE ws = $1 AND deleted = 0 AND (LOWER(name) LIKE $2 OR LOWER(mobile) LIKE $2) ORDER BY checkin_at DESC`, [ws.id, like]);
  } else {
    rows = await q(`SELECT * FROM vp_visitors WHERE ws = $1 AND deleted = 0 AND checkin_date = $2 ORDER BY checkin_at DESC`, [ws.id, istDate()]);
  }
  await ctx.L('page', search ? 'Searched visitors' : 'Viewed Visitor list', search ? { search, results: rows.length } : { shown: rows.length }, 'ok');
  const isAdmin = user.role === 'Admin';
  const actions = (v) => {
    const out = [];
    if (flags.F_CHECKOUT && (v.status === 'Checked in' || flags.E8)) {
      out.push(`<form method="post" action="${BASE}/${ws.slug}/visitors/${esc(v.id)}/checkout" style="display:inline"><button class="small" type="submit">Check out</button></form>`);
    }
    if (isAdmin && flags.F_DELETE) {
      out.push(`<button class="small danger" type="button" onclick="askDelete('${esc(v.id)}','${esc(v.pass_no)}')">Delete</button>`);
    }
    return out.join(' ');
  };
  const table = rows.length
    ? `<table><thead><tr><th>Pass number</th><th>Visitor name</th><th>Host</th><th>Check-in time</th><th>Status</th><th></th></tr></thead><tbody>
${rows.map((v) => `<tr><td>${esc(v.pass_no)}</td><td><a href="${BASE}/${ws.slug}/visitors/${esc(v.id)}">${esc(v.name)}</a></td><td>${esc(v.host_name)}</td><td>${esc(istMinute(v.checkin_at))}</td><td><span class="pill ${v.status === 'Checked in' ? 'in' : 'out'}">${esc(v.status)}</span></td><td>${actions(v)}</td></tr>`).join('')}
</tbody></table>`
    : `<div class="card">${search ? 'No visitors found' : 'No visitors yet today.'}</div>`;
  const searchBox = flags.F_SEARCH
    ? `<form method="get" action="${BASE}/${ws.slug}/visitors" class="row" style="margin-bottom:16px"><input type="text" name="q" value="${esc(search)}" placeholder="Search by name or mobile number" style="max-width:340px"><button type="submit">Search</button>${search ? `<a class="btn secondary" href="${BASE}/${ws.slug}/visitors">Clear</a>` : ''}</form>`
    : '';
  const dialog = isAdmin && flags.F_DELETE
    ? `<dialog id="del"><p style="font-weight:600">Delete this visitor entry?</p><p class="hint" id="delpass"></p><form method="post" id="delform" class="row"><button type="button" class="secondary" onclick="document.getElementById('del').close()">Cancel</button><button type="submit" class="danger">Delete</button></form></dialog>
<script>function askDelete(id,pass){var f=document.getElementById('delform');f.action='${BASE}/${ws.slug}/visitors/'+id+'/delete';document.getElementById('delpass').textContent=pass;document.getElementById('del').showModal();}</script>`
    : '';
  const body = `<div class="row" style="justify-content:space-between"><h1>${search ? 'Search results' : "Today's visitors"}</h1><a class="btn" href="${BASE}/${ws.slug}/visitors/new">Add visitor</a></div>${flash(url)}${searchBox}${table}${dialog}`;
  return send(res, 200, shell({ ws, user, flags, title: 'Visitors', body, nav: 'visitors' }));
}

async function visitorForm(ctx, values, errors, topError) {
  const { res, ws, flags, user } = ctx;
  if (!Object.keys(errors).length && !topError) await ctx.L('page', 'Viewed Add visitor form', {}, 'ok');
  const hosts = await q(`SELECT * FROM vp_hosts WHERE ws = $1 ORDER BY name`, [ws.id]);
  const purposes = PURPOSES.filter((p) => p !== 'Other' || flags.F_OTHER);
  const v = { accompany: '0', ...values };
  const e = (k) => (errors[k] ? `<div class="err">${esc(errors[k])}</div>` : '');
  const showDetails = v.purpose === 'Other' && flags.F_OTHER;
  const body = `<h1>Add visitor</h1>${topError ? `<div class="msg bad">${esc(topError)}</div>` : ''}
<div class="card"><form method="post" action="${BASE}/${ws.slug}/visitors/new" autocomplete="off" novalidate>
<label for="name">Visitor name</label><input type="text" id="name" name="name" value="${esc(v.name || '')}">${e('name')}
<label for="mobile">Mobile number</label><input type="text" id="mobile" name="mobile" value="${esc(v.mobile || '')}">${e('mobile')}
<label for="company">Company (optional)</label><input type="text" id="company" name="company" value="${esc(v.company || '')}">${e('company')}
<label for="host">Host</label><select id="host" name="host"><option value="">Select host</option>${hosts.map((h) => `<option value="${esc(h.id)}" ${v.host === h.id ? 'selected' : ''}>${esc(h.name)}</option>`).join('')}</select>${e('host')}
<label for="purpose">Purpose</label><select id="purpose" name="purpose" onchange="document.getElementById('detailsbox').style.display=this.value==='Other'?'block':'none'"><option value="">Select purpose</option>${purposes.map((p) => `<option ${v.purpose === p ? 'selected' : ''}>${p}</option>`).join('')}</select>${e('purpose')}
<div id="detailsbox" style="display:${showDetails ? 'block' : 'none'}"><label for="details">Purpose details</label><input type="text" id="details" name="details" value="${esc(v.details || '')}">${e('details')}</div>
${flags.F_ACCOMPANY ? `<label for="accompany">Accompanying people</label><input type="number" id="accompany" name="accompany" value="${esc(v.accompany)}" style="max-width:120px">${e('accompany')}` : ''}
<div class="row" style="margin-top:20px"><button type="submit">Save</button><a class="btn secondary" href="${BASE}/${ws.slug}/visitors">Cancel</a></div>
</form></div>`;
  return send(res, Object.keys(errors).length ? 422 : 200, shell({ ws, user, flags, title: 'Add visitor', body, nav: 'new' }));
}

async function visitorCreate(ctx) {
  const { body, ws, flags, user, res } = ctx;
  const errors = {};
  const n = checkPersonName('Visitor name', body.name, false);
  if (n) errors.name = n;
  const mobile = String(body.mobile ?? '').trim();
  const mobRe = flags.E5 ? /^[5-9]/ : /^[6-9]/;
  if (!mobile) errors.mobile = 'Mobile number is required.';
  else if (!/^[0-9]{10}$/.test(mobile)) errors.mobile = 'Mobile number must be exactly 10 digits.';
  else if (!mobRe.test(mobile)) errors.mobile = 'Mobile number must start with 6, 7, 8 or 9.';
  const company = String(body.company ?? '').trim();
  if (company.length > 50) errors.company = 'Company can be up to 50 characters.';
  const host = body.host ? await one(`SELECT * FROM vp_hosts WHERE ws = $1 AND id = $2`, [ws.id, body.host]) : null;
  if (!host) errors.host = 'Please select a host.';
  const allowed = PURPOSES.filter((p) => p !== 'Other' || flags.F_OTHER);
  if (!allowed.includes(body.purpose)) errors.purpose = 'Please select a purpose.';
  let details = '';
  if (body.purpose === 'Other' && flags.F_OTHER) {
    details = String(body.details ?? '').trim();
    if (!details && !flags.E7) errors.details = 'Purpose details is required when Purpose is Other.';
    else if (details && (details.length < 5 || details.length > 100)) errors.details = 'Purpose details must be 5 to 100 characters.';
  }
  let accompany = 0;
  if (flags.F_ACCOMPANY) {
    const raw = String(body.accompany ?? '').trim();
    const max = flags.E6 ? 6 : 5;
    if (!/^[0-9]+$/.test(raw) || Number(raw) > max) errors.accompany = 'Accompanying people must be a whole number from 0 to 5.';
    else accompany = Number(raw);
  }
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Add visitor: Save rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return visitorForm(ctx, body, errors);
  }
  const at = nowIso();
  const passNo = await nextPassNo(ws.id, at);
  const id = uid();
  await q(`INSERT INTO vp_visitors (id, ws, pass_no, name, mobile, company, host_id, host_name, purpose, purpose_details, accompany, status, checkin_at, checkin_date, checkout_at, created_by, deleted) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0)`,
    [id, ws.id, passNo, String(body.name).trim(), mobile, company, host.id, host.name, body.purpose, details, accompany, 'Checked in', at, istDate(at), null, user.username]);
  await ctx.L('action', 'Add visitor: saved', { ...body, pass_no: passNo }, `saved ${passNo}`);
  return redirect(res, `${BASE}/${ws.slug}/visitors/${id}?m=saved`);
}

async function visitorView(ctx, id) {
  const { res, ws, flags, user, url } = ctx;
  const v = await one(`SELECT * FROM vp_visitors WHERE ws = $1 AND id = $2 AND deleted = 0`, [ws.id, id]);
  if (!v) {
    await ctx.L('page', 'Viewed visitor details: not found', { id }, 'not found');
    return send(res, 404, shell({ ws, user, flags, title: 'Not found', body: `<div class="card"><h1>Visitor not found</h1></div>` }));
  }
  await ctx.L('page', `Viewed visitor details ${v.pass_no}`, { pass_no: v.pass_no }, 'ok');
  const rows = [
    ['Pass number', v.pass_no], ['Visitor name', v.name], ['Mobile number', v.mobile], ['Company', v.company || '-'],
    ['Host', v.host_name], ['Purpose', v.purpose], ...(v.purpose === 'Other' ? [['Purpose details', v.purpose_details || '-']] : []),
    ['Accompanying people', String(v.accompany)], ['Status', v.status], ['Check-in time', istMinute(v.checkin_at)], ['Check-out time', v.checkout_at ? istMinute(v.checkout_at) : '-'],
  ];
  const canOut = flags.F_CHECKOUT && (v.status === 'Checked in' || flags.E8);
  const body = `<h1>Visitor details</h1>${flash(url)}<div class="card"><table>${rows.map(([k, val]) => `<tr><th style="width:220px">${k}</th><td>${esc(val)}</td></tr>`).join('')}</table>
<div class="row" style="margin-top:16px">${canOut ? `<form method="post" action="${BASE}/${ws.slug}/visitors/${esc(v.id)}/checkout"><button type="submit">Check out</button></form>` : ''}<a class="btn secondary" href="${BASE}/${ws.slug}/visitors">Back to Visitors</a></div></div>`;
  return send(res, 200, shell({ ws, user, flags, title: 'Visitor details', body, nav: 'visitors' }));
}

async function visitorCheckout(ctx, id) {
  const { res, ws, flags } = ctx;
  const v = await one(`SELECT * FROM vp_visitors WHERE ws = $1 AND id = $2 AND deleted = 0`, [ws.id, id]);
  if (!v || !flags.F_CHECKOUT) {
    await ctx.L('action', 'Check out: refused', { id }, !v ? 'visitor not found' : 'check out switched off');
    return redirect(res, `${BASE}/${ws.slug}/visitors`);
  }
  if (v.status === 'Checked out' && !flags.E8) {
    await ctx.L('action', `Check out ${v.pass_no}: refused`, { pass_no: v.pass_no }, 'already checked out');
    return redirect(res, `${BASE}/${ws.slug}/visitors?m=already`);
  }
  const at = nowIso();
  await q(`UPDATE vp_visitors SET status = 'Checked out', checkout_at = $1 WHERE id = $2`, [at, id]);
  await ctx.L('action', `Check out ${v.pass_no}`, { pass_no: v.pass_no, previous_status: v.status, previous_checkout: v.checkout_at ? istMinute(v.checkout_at) : '' }, `checked out at ${istMinute(at)}`);
  const back = String(ctx.req.headers.referer || '').includes(`/visitors/${id}`) ? `${BASE}/${ws.slug}/visitors/${id}?m=checkedout` : `${BASE}/${ws.slug}/visitors?m=checkedout`;
  return redirect(res, back);
}

async function visitorDelete(ctx, id) {
  const { res, ws, flags, user } = ctx;
  if (user.role !== 'Admin' || !flags.F_DELETE) return denied(ctx, 'Delete visitor: not allowed');
  const v = await one(`SELECT * FROM vp_visitors WHERE ws = $1 AND id = $2 AND deleted = 0`, [ws.id, id]);
  if (!v) {
    await ctx.L('action', 'Delete visitor: not found', { id }, 'not found');
    return redirect(res, `${BASE}/${ws.slug}/visitors`);
  }
  await q(`UPDATE vp_visitors SET deleted = 1 WHERE id = $1`, [id]);
  await ctx.L('action', `Deleted visitor ${v.pass_no}`, { pass_no: v.pass_no, name: v.name }, 'deleted');
  return redirect(res, `${BASE}/${ws.slug}/visitors?m=deleted`);
}

// ---------- users (VP-03, VP-04, VP-05) ----------
async function usersList(ctx) {
  const { res, ws, flags, user, url } = ctx;
  if (user.role !== 'Admin' && !flags.E4) return denied(ctx, 'Opened Users page');
  const users = await q(`SELECT * FROM vp_users WHERE ws = $1 ORDER BY created_at, username`, [ws.id]);
  await ctx.L('page', 'Viewed Users list', { shown: users.length }, user.role === 'Admin' ? 'ok' : 'ok (non-admin saw Users list)');
  const body = `<div class="row" style="justify-content:space-between"><h1>Users</h1>${user.role === 'Admin' ? `<a class="btn" href="${BASE}/${ws.slug}/users/new">Create user</a>` : ''}</div>${flash(url)}
<table><thead><tr><th>Full name</th><th>Username</th><th>Role</th><th>Created</th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${esc(istMinute(u.created_at))}</td></tr>`).join('')}</tbody></table>`;
  return send(res, 200, shell({ ws, user, flags, title: 'Users', body, nav: 'users' }));
}

async function userForm(ctx, values, errors, topError) {
  const { res, ws, flags, user } = ctx;
  if (user.role !== 'Admin') return denied(ctx, 'Opened Create user page');
  if (!Object.keys(errors).length && !topError) await ctx.L('page', 'Viewed Create user form', {}, 'ok');
  const e = (k) => (errors[k] ? `<div class="err">${esc(errors[k])}</div>` : '');
  const body = `<h1>Create Receptionist user</h1>${topError ? `<div class="msg bad">${esc(topError)}</div>` : ''}
<div class="card"><form method="post" action="${BASE}/${ws.slug}/users/new" autocomplete="off" novalidate>
<label for="full_name">Full name</label><input type="text" id="full_name" name="full_name" value="${esc(values.full_name || '')}">${e('full_name')}
<label for="username">Username</label><input type="text" id="username" name="username" value="${esc(values.username || '')}">${e('username')}
<label for="password">Password</label><input type="password" id="password" name="password" autocomplete="new-password">${e('password')}
<p class="hint">The new user gets the Receptionist role.</p>
<div class="row" style="margin-top:12px"><button type="submit">Create user</button><a class="btn secondary" href="${BASE}/${ws.slug}/users">Cancel</a></div></form></div>`;
  return send(res, Object.keys(errors).length || topError ? 422 : 200, shell({ ws, user, flags, title: 'Create user', body, nav: 'users' }));
}

async function userCreate(ctx) {
  const { body, ws, flags, user, res } = ctx;
  if (user.role !== 'Admin') return denied(ctx, 'Create user: not allowed');
  const errors = {};
  const n = checkPersonName('Full name', body.full_name, flags.E1);
  if (n) errors.full_name = n;
  const un = checkUsername(body.username, flags);
  if (un) errors.username = un;
  const pw = checkNewPassword(body.password);
  if (pw) errors.password = pw;
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Create user: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return userForm(ctx, body, errors);
  }
  const username = String(body.username);
  const dup = flags.E3
    ? await one(`SELECT id FROM vp_users WHERE ws = $1 AND username = $2`, [ws.id, username])
    : await one(`SELECT id FROM vp_users WHERE ws = $1 AND LOWER(username) = LOWER($2)`, [ws.id, username]);
  if (dup) {
    await ctx.L('action', 'Create user: rejected', body, 'Username already exists');
    return userForm(ctx, body, {}, 'Username already exists');
  }
  await q(`INSERT INTO vp_users (id, ws, full_name, username, password_hash, role, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [uid(), ws.id, String(body.full_name).trim(), username, hashPassword(body.password), 'Receptionist', nowIso(), user.username]);
  await ctx.L('action', `Created user ${username}`, body, 'User created');
  return redirect(res, `${BASE}/${ws.slug}/users?m=created`);
}

// ---------- trainer: test data ----------
export async function dataPage(ws) {
  const users = await q(`SELECT * FROM vp_users WHERE ws = $1 ORDER BY created_at, username`, [ws.id]);
  const hosts = await q(`SELECT * FROM vp_hosts WHERE ws = $1 ORDER BY name`, [ws.id]);
  const visitors = await q(`SELECT * FROM vp_visitors WHERE ws = $1 ORDER BY checkin_at DESC LIMIT 300`, [ws.id]);
  const act = (action, fields, label, cls = 'small') => `<form method="post" style="display:inline"><input type="hidden" name="op" value="${action}">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}<button class="${cls}" type="submit">${label}</button></form>`;
  return `
<div class="card"><h2 style="margin-top:0">Add a visitor with any values</h2><p class="hint">No checks are applied here, so you can prepare any data a test case needs (for example a visitor from yesterday, a 40-character name, or a checked-out visitor). Leave Pass number empty to get the next number for that date.</p>
<form method="post"><input type="hidden" name="op" value="add_visitor">
<div class="row"><div><label>Visitor name</label><input type="text" name="name"></div><div><label>Mobile number</label><input type="text" name="mobile"></div><div><label>Company</label><input type="text" name="company"></div></div>
<div class="row"><div><label>Host</label><select name="host">${hosts.map((h) => `<option value="${esc(h.id)}">${esc(h.name)}</option>`).join('')}</select></div>
<div><label>Purpose</label><select name="purpose">${PURPOSES.map((p) => `<option>${p}</option>`).join('')}</select></div><div><label>Purpose details</label><input type="text" name="details"></div><div><label>Accompanying people</label><input type="number" name="accompany" value="0"></div></div>
<div class="row"><div><label>Check-in date (IST)</label><input type="date" name="date" value="${istDate()}"></div><div><label>Check-in time (IST)</label><input type="time" name="time" value="09:30"></div>
<div><label>Status</label><select name="status"><option>Checked in</option><option>Checked out</option></select></div><div><label>Check-out time (IST, if checked out)</label><input type="time" name="out_time"></div><div><label>Pass number (optional)</label><input type="text" name="pass_no"></div></div>
<div style="margin-top:12px"><button type="submit">Add visitor</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Add many visitors at once</h2><form method="post" class="row"><input type="hidden" name="op" value="bulk_visitors">
<div><label>How many (1 to 200)</label><input type="number" name="count" value="25"></div><div><label>Check-in date (IST)</label><input type="date" name="date" value="${istDate()}"></div><div style="align-self:flex-end"><button type="submit">Add</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Add a user with any values</h2><p class="hint">No checks are applied, so you can create, for example, an existing username for a duplicate test.</p>
<form method="post"><input type="hidden" name="op" value="add_user"><div class="row"><div><label>Full name</label><input type="text" name="full_name"></div><div><label>Username</label><input type="text" name="username"></div><div><label>Password</label><input type="text" name="password"></div>
<div><label>Role</label><select name="role"><option>Receptionist</option><option>Admin</option></select></div></div><div style="margin-top:12px"><button type="submit">Add user</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Hosts</h2><form method="post" class="row"><input type="hidden" name="op" value="add_host"><input type="text" name="name" placeholder="Host name" style="max-width:260px"><button type="submit">Add host</button></form>
<table style="margin-top:12px"><tbody>${hosts.map((h) => `<tr><td>${esc(h.name)}</td><td style="text-align:right">${act('remove_host', { id: h.id }, 'Remove', 'small secondary')}</td></tr>`).join('')}</tbody></table></div>

<div class="card"><h2 style="margin-top:0">Users (${users.length})</h2><table><thead><tr><th>Full name</th><th>Username</th><th>Role</th><th>Created by</th><th></th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${esc(u.created_by || '')}</td><td style="text-align:right"><form method="post" style="display:inline"><input type="hidden" name="op" value="reset_password"><input type="hidden" name="id" value="${esc(u.id)}"><input type="text" name="password" placeholder="New password" style="width:140px"><button class="small secondary" type="submit">Set password</button></form> ${act('remove_user', { id: u.id }, 'Remove', 'small danger')}</td></tr>`).join('')}
</tbody></table><div style="margin-top:12px">${act('signout_all', {}, 'Sign everyone out of this workspace', 'secondary')}</div></div>

<div class="card"><h2 style="margin-top:0">Visitors (latest ${visitors.length}, deleted ones included)</h2><table><thead><tr><th>Pass number</th><th>Name</th><th>Mobile</th><th>Status</th><th>Check-in</th><th>Check-out</th><th>Created by</th><th></th></tr></thead><tbody>
${visitors.map((v) => `<tr><td>${esc(v.pass_no)}</td><td>${esc(v.name)}${Number(v.deleted) ? ' <span class="pill">deleted</span>' : ''}</td><td>${esc(v.mobile)}</td><td>${esc(v.status)}</td><td>${esc(istMinute(v.checkin_at))}</td><td>${esc(istMinute(v.checkout_at))}</td><td>${esc(v.created_by || '')}</td>
<td style="text-align:right;white-space:nowrap">${Number(v.deleted) ? act('restore_visitor', { id: v.id }, 'Restore', 'small secondary') : ''}${v.status === 'Checked out' ? act('checkin_again', { id: v.id }, 'Set Checked in', 'small secondary') : ''} ${act('remove_visitor', { id: v.id }, 'Remove', 'small danger')}</td></tr>`).join('')}
</tbody></table></div>`;
}

const RANDOM_FIRST = ['Aarav', 'Diya', 'Kabir', 'Isha', 'Rahul', 'Neha', 'Siddharth', 'Tara', 'Manoj', 'Gita', 'Farhan', 'Leela'];
const RANDOM_LAST = ['Sharma', 'Pillai', 'Bose', 'Hegde', 'Chopra', 'Naidu', 'Sen', 'Kulkarni', 'Banerjee', 'Shetty'];

export async function dataAction(ws, body) {
  const op = body.op;
  if (op === 'add_visitor') {
    const host = await one(`SELECT * FROM vp_hosts WHERE ws = $1 AND id = $2`, [ws.id, body.host]);
    const date = body.date || istDate();
    const checkin = istToIso(date, body.time || '09:30') || nowIso();
    const out = body.status === 'Checked out' ? istToIso(date, body.out_time || body.time || '10:00') : null;
    const passNo = String(body.pass_no || '').trim() || (await nextPassNo(ws.id, checkin));
    await q(`INSERT INTO vp_visitors (id, ws, pass_no, name, mobile, company, host_id, host_name, purpose, purpose_details, accompany, status, checkin_at, checkin_date, checkout_at, created_by, deleted) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0)`,
      [uid(), ws.id, passNo, body.name || '', body.mobile || '', body.company || '', host?.id || null, host?.name || '', body.purpose || 'Meeting', body.details || '', parseInt(body.accompany, 10) || 0, body.status === 'Checked out' ? 'Checked out' : 'Checked in', checkin, istDate(checkin), out, 'TRAINER']);
    return `Visitor added with pass number ${passNo}`;
  }
  if (op === 'bulk_visitors') {
    const n = Math.max(1, Math.min(200, parseInt(body.count, 10) || 0));
    const hosts = await q(`SELECT * FROM vp_hosts WHERE ws = $1`, [ws.id]);
    const date = body.date || istDate();
    for (let i = 0; i < n; i++) {
      const h = hosts[i % Math.max(1, hosts.length)];
      const t = istToIso(date, `${String(8 + Math.floor((i * 7) / 60) % 12).padStart(2, '0')}:${String((i * 7) % 60).padStart(2, '0')}`);
      const name = `${RANDOM_FIRST[i % RANDOM_FIRST.length]} ${RANDOM_LAST[(i * 3) % RANDOM_LAST.length]}`;
      const mobile = `9${String(100000000 + i * 7919).slice(-9)}`;
      await q(`INSERT INTO vp_visitors (id, ws, pass_no, name, mobile, company, host_id, host_name, purpose, purpose_details, accompany, status, checkin_at, checkin_date, checkout_at, created_by, deleted) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,0)`,
        [uid(), ws.id, await nextPassNo(ws.id, t), name, mobile, '', h?.id || null, h?.name || '', PURPOSES[i % 3], '', i % 4, 'Checked in', t, istDate(t), null, 'TRAINER']);
    }
    return `${n} visitors added for ${date}`;
  }
  if (op === 'add_user') {
    await q(`INSERT INTO vp_users (id, ws, full_name, username, password_hash, role, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [uid(), ws.id, body.full_name || '', body.username || '', hashPassword(body.password || ''), body.role === 'Admin' ? 'Admin' : 'Receptionist', nowIso(), 'TRAINER']);
    return `User ${body.username} added`;
  }
  if (op === 'reset_password') {
    if (!body.password) return 'Type a new password first';
    await q(`UPDATE vp_users SET password_hash = $1 WHERE ws = $2 AND id = $3`, [hashPassword(body.password), ws.id, body.id]);
    return 'Password changed';
  }
  if (op === 'remove_user') {
    await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2 AND user_id = $3`, [TOOL, ws.id, body.id]);
    await q(`DELETE FROM vp_users WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'User removed';
  }
  if (op === 'add_host') {
    if (!body.name) return 'Type a host name first';
    await q(`INSERT INTO vp_hosts (id, ws, name, created_at) VALUES ($1,$2,$3,$4)`, [uid(), ws.id, body.name, nowIso()]);
    return `Host ${body.name} added`;
  }
  if (op === 'remove_host') {
    await q(`DELETE FROM vp_hosts WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'Host removed';
  }
  if (op === 'restore_visitor') {
    await q(`UPDATE vp_visitors SET deleted = 0 WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'Visitor restored';
  }
  if (op === 'checkin_again') {
    await q(`UPDATE vp_visitors SET status = 'Checked in', checkout_at = NULL WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'Visitor set back to Checked in';
  }
  if (op === 'remove_visitor') {
    await q(`DELETE FROM vp_visitors WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    return 'Visitor removed for good';
  }
  if (op === 'signout_all') {
    await q(`DELETE FROM sessions WHERE tool = $1 AND ws = $2`, [TOOL, ws.id]);
    return 'Everyone signed out';
  }
  return null;
}

export { setFlag };
