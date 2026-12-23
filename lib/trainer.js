// Trainer area: dashboard, feature and bug switches, test data, resets, activity log.
import crypto from 'node:crypto';
import { q, one } from './db.js';
import {
  uid, nowIso, esc, istDate, istSecond, istToIso, parseCookies, readBody, send, redirect, cookie,
  log, allWorkspaces, BASE_CSS, NO_BFCACHE_JS,
} from './common.js';
import * as VP from '../visitor-pass/app.js';
import * as SK from '../stock-keeper/app.js';
import * as DC from '../doc-control/app.js';

// Tools are registered here; Medium and Hard tools plug in the same way.
export const TOOLS = [
  { id: VP.TOOL, name: VP.TOOL_NAME, base: '/visitor-pass', mod: VP },
  { id: SK.TOOL, name: SK.TOOL_NAME, base: '/stock-keeper', mod: SK },
  { id: DC.TOOL, name: DC.TOOL_NAME, base: '/doc-control', mod: DC },
];
const toolById = (id) => TOOLS.find((t) => t.id === id);
const COOKIE = 'trainer_session';

function trainerPassword() {
  if (process.env.TRAINER_PASSWORD) return process.env.TRAINER_PASSWORD;
  if (process.env.LOCAL_SQLITE) return 'trainer';
  return null;
}

function page(title, body, signedIn = true, wide = false) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - Trainer</title><style>${BASE_CSS}
.toggle{display:inline-block;min-width:56px;text-align:center}.on{background:#1a7f37}.off{background:#8a94a0}
td.details{font-family:ui-monospace,Menlo,monospace;font-size:12px;min-width:260px;max-width:420px;word-break:break-word}
.filters input,.filters select{max-width:180px}</style>${NO_BFCACHE_JS}</head><body>
<header class="bar"><div class="brand">QA Training Tools: Trainer</div><nav>${signedIn ? `<a href="/trainer">Dashboard</a><a href="/trainer/logs">Activity log</a>` : ''}</nav>
${signedIn ? `<div class="who"><form method="post" action="/trainer/signout" style="margin:0"><button class="small secondary">Sign out</button></form></div>` : ''}</header>
<main${wide ? ' style="max-width:1600px"' : ''}>${body}</main><footer>Trainer area. Do not share this page with interns.</footer></body></html>`;
}

async function trainerSignedIn(req) {
  const sid = parseCookies(req)[COOKIE];
  if (!sid) return false;
  return !!(await one(`SELECT id FROM sessions WHERE id = $1 AND tool = 'trainer'`, [sid]));
}

const TL = (req, action, details, outcome, ws = '-', tool = 'trainer') =>
  log(req, { tool, ws, actor: 'TRAINER', role: 'Trainer', kind: 'trainer', action, page: new URL(req.url, 'http://x').pathname, details, outcome });

export async function handleTrainer(req, res, rest, url) {
  const body = await readBody(req);
  const pw = trainerPassword();
  if (!pw) return send(res, 500, page('Setup needed', `<div class="card"><h1>Trainer password not set</h1><p>In Vercel, open this project, then Settings, Environment Variables, and add <b>TRAINER_PASSWORD</b>. Then redeploy.</p></div>`, false));

  if (rest[0] === 'signin' && req.method === 'POST') {
    const a = Buffer.from(String(body.password || ''));
    const b = Buffer.from(pw);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      const sid = uid();
      await q(`INSERT INTO sessions (id, tool, ws, user_id, created_at) VALUES ($1,'trainer','-','trainer',$2)`, [sid, nowIso()]);
      await TL(req, 'Trainer signed in', {}, 'ok');
      return redirect(res, '/trainer', { 'Set-Cookie': cookie(COOKIE, sid, 60 * 60 * 12) });
    }
    await TL(req, 'Trainer sign in failed', {}, 'wrong password');
    return send(res, 401, page('Sign in', signinForm('Wrong password'), false));
  }
  if (!(await trainerSignedIn(req))) return send(res, 200, page('Sign in', signinForm(), false));
  if (rest[0] === 'signout' && req.method === 'POST') {
    await q(`DELETE FROM sessions WHERE id = $1`, [parseCookies(req)[COOKIE]]);
    return redirect(res, '/trainer', { 'Set-Cookie': cookie(COOKIE, '', 0) });
  }

  if (!rest[0]) return dashboard(req, res, url);
  if (rest[0] === 'logs' && rest[1] === 'csv') return logsCsv(req, res, url);
  if (rest[0] === 'logs') return logsPage(req, res, url);

  // /trainer/<tool>/<ws>/<section>
  const tool = toolById(rest[0]);
  const ws = rest[1] ? await one(`SELECT * FROM workspaces WHERE id = $1`, [rest[1]]) : null;
  if (tool && ws) {
    const section = rest[2] || 'flags';
    if (section === 'reset' && req.method === 'POST') {
      await tool.mod.resetWorkspace(ws.id);
      await TL(req, `Reset ${tool.name} workspace to starting data`, {}, 'done', ws.id, tool.id);
      return redirect(res, `/trainer?m=${encodeURIComponent(`${tool.name}: ${ws.name} reset to starting data`)}`);
    }
    if (section === 'flags') return flagsPage(req, res, tool, ws, body, url);
    if (section === 'data') return dataPage(req, res, tool, ws, body, url);
  }
  return send(res, 404, page('Not found', `<div class="card"><h1>Page not found</h1></div>`));
}

function signinForm(err) {
  return `<div class="card" style="max-width:420px;margin:40px auto"><h1>Trainer sign in</h1>${err ? `<div class="msg bad">${esc(err)}</div>` : ''}
<form method="post" action="/trainer/signin"><label>Trainer password</label><input type="password" name="password" autofocus><div style="margin-top:16px"><button>Sign in</button></div></form></div>`;
}

const msg = (url) => (url.searchParams.get('m') ? `<div class="msg ok">${esc(url.searchParams.get('m'))}</div>` : '');

async function dashboard(req, res, url) {
  const wss = await allWorkspaces();
  const origin = `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers['x-forwarded-host'] || req.headers.host}`;
  let html = `<h1>Dashboard</h1>${msg(url)}`;
  for (const t of TOOLS) {
    const rows = [];
    for (const w of wss) {
      await t.mod.ensureSeeded(w.id);
      const c = await t.mod.counts(w.id);
      const ev = await one(`SELECT COUNT(*) AS n, MAX(at) AS last FROM logs WHERE tool = $1 AND ws = $2`, [t.id, w.id]);
      const link = `${origin}${t.base}/${w.slug}/signin`;
      rows.push(`<tr><td><b>${esc(w.name)}</b></td><td><a href="${esc(link)}" target="_blank">${esc(link)}</a></td><td>${c.users}</td><td>${c.records}</td><td>${Number(ev.n)}</td><td>${ev.last ? esc(istSecond(ev.last)) : '-'}</td>
<td style="white-space:nowrap"><a class="btn small" href="/trainer/${t.id}/${w.id}/flags">Switches</a> <a class="btn small" href="/trainer/${t.id}/${w.id}/data">Test data</a> <a class="btn small secondary" href="/trainer/logs?tool=${t.id}&ws=${w.id}">Log</a>
<form method="post" action="/trainer/${t.id}/${w.id}/reset" style="display:inline" onsubmit="return confirm('Reset ${esc(w.name)} in ${esc(t.name)} to the starting data? Their users and records are replaced. The activity log is kept.')"><button class="small danger">Reset</button></form></td></tr>`);
    }
    html += `<div class="card"><h2 style="margin-top:0">${esc(t.name)}</h2>
<p class="hint">Starting sign-ins in every workspace: ${t.mod.SEED_LOGINS.map(esc).join(' &middot; ')}</p>
<table><thead><tr><th>Workspace</th><th>Link to give the intern</th><th>Users</th><th>Records</th><th>Log events</th><th>Last activity (IST)</th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  }
  await TL(req, 'Viewed trainer dashboard', {}, 'ok');
  return send(res, 200, page('Dashboard', html));
}

async function flagsPage(req, res, tool, ws, body, url) {
  const defs = tool.mod.FLAG_DEFS;
  if (req.method === 'POST') {
    const changes = [];
    if (body.op === 'set') {
      const d = defs.find((x) => x.key === body.key);
      if (d) { await tool.mod.setFlag(tool.id, ws.id, d.key, body.value === 'on'); changes.push(`${d.key} ${body.value === 'on' ? 'ON' : 'OFF'}`); }
    } else if (body.op === 'all_bugs') {
      for (const d of defs.filter((x) => x.type === 'bug')) await tool.mod.setFlag(tool.id, ws.id, d.key, body.value === 'on');
      changes.push(`all bugs ${body.value === 'on' ? 'ON' : 'OFF'}`);
    } else if (body.op === 'copy_all') {
      const flags = await tool.mod.flagsFor(ws.id);
      const wss = await allWorkspaces();
      for (const w of wss) if (w.id !== ws.id && w.id !== 'trainer') for (const d of defs) await tool.mod.setFlag(tool.id, w.id, d.key, flags[d.key]);
      changes.push('copied these switches to all intern workspaces');
    }
    await TL(req, `Changed switches: ${changes.join(', ')}`, body, 'done', ws.id, tool.id);
    return redirect(res, `/trainer/${tool.id}/${ws.id}/flags?m=${encodeURIComponent('Saved: ' + changes.join(', '))}`);
  }
  const flags = await tool.mod.flagsFor(ws.id);
  const row = (d) => `<tr><td><b>${esc(d.key)}</b></td><td>${esc(d.req)}</td><td>${esc(d.label)}</td><td><form method="post" style="margin:0"><input type="hidden" name="op" value="set"><input type="hidden" name="key" value="${esc(d.key)}"><input type="hidden" name="value" value="${flags[d.key] ? 'off' : 'on'}"><button class="small toggle ${flags[d.key] ? 'on' : 'off'}" title="Click to switch">${flags[d.key] ? 'ON' : 'OFF'}</button></form></td></tr>`;
  const html = `<h1>${esc(tool.name)}: switches for ${esc(ws.name)}</h1>${msg(url)}
<p class="hint">Changes apply at once to this workspace only. Every change is written to the activity log.</p>
<div class="card"><h2 style="margin-top:0">Features</h2><table><thead><tr><th>Key</th><th>Req</th><th>Feature</th><th>State</th></tr></thead><tbody>${defs.filter((d) => d.type === 'feature').map(row).join('')}</tbody></table></div>
<div class="card"><h2 style="margin-top:0">Hidden bugs (trainer only)</h2><p class="hint">ON means the bug is present. Switch all off to see the correct behaviour.</p>
<div class="row" style="margin-bottom:12px"><form method="post"><input type="hidden" name="op" value="all_bugs"><input type="hidden" name="value" value="on"><button class="small">All bugs ON</button></form><form method="post"><input type="hidden" name="op" value="all_bugs"><input type="hidden" name="value" value="off"><button class="small secondary">All bugs OFF</button></form>
${ws.id === 'trainer' ? `<form method="post" onsubmit="return confirm('Copy these switches to all four intern workspaces?')"><input type="hidden" name="op" value="copy_all"><button class="small secondary">Copy these switches to all interns</button></form>` : ''}</div>
<table><thead><tr><th>Bug</th><th>Req</th><th>What is wrong when ON</th><th>State</th></tr></thead><tbody>${defs.filter((d) => d.type === 'bug').map(row).join('')}</tbody></table></div>
<p><a href="/trainer/${tool.id}/${ws.id}/data">Go to test data for ${esc(ws.name)}</a></p>`;
  return send(res, 200, page('Switches', html));
}

async function dataPage(req, res, tool, ws, body, url) {
  if (req.method === 'POST') {
    const result = await tool.mod.dataAction(ws, body);
    await TL(req, `Test data: ${body.op}`, body, result || 'unknown action', ws.id, tool.id);
    return redirect(res, `/trainer/${tool.id}/${ws.id}/data?m=${encodeURIComponent(result || 'Nothing changed')}`);
  }
  const html = `<h1>${esc(tool.name)}: test data for ${esc(ws.name)}</h1>${msg(url)}
<p class="hint">Use this to prepare data a test case needs before the intern executes it. Every change here is written to the activity log as a TRAINER action.</p>${await tool.mod.dataPage(ws)}
<p><a href="/trainer/${tool.id}/${ws.id}/flags">Go to switches for ${esc(ws.name)}</a></p>`;
  return send(res, 200, page('Test data', html));
}

// ---------- activity log ----------
function logFilter(url) {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const g = (k) => String(url.searchParams.get(k) || '').trim();
  if (g('tool')) add('tool = ?', g('tool'));
  if (g('ws')) add('ws = ?', g('ws'));
  if (g('kind')) add('kind = ?', g('kind'));
  if (g('actor')) add('LOWER(actor) LIKE ?', `%${g('actor').toLowerCase()}%`);
  if (g('text')) add("LOWER(action || ' ' || COALESCE(details,'') || ' ' || COALESCE(outcome,'') || ' ' || COALESCE(page,'')) LIKE ?", `%${g('text').toLowerCase()}%`);
  if (g('from')) add('at >= ?', istToIso(g('from'), '00:00'));
  if (g('to')) add('at < ?', new Date(Date.parse(istToIso(g('to'), '00:00')) + 86400000).toISOString());
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params, g };
}

async function logsPage(req, res, url) {
  const { sql, params, g } = logFilter(url);
  const pageNo = Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1);
  const per = 200;
  const total = Number((await one(`SELECT COUNT(*) AS n FROM logs ${sql}`, params)).n);
  const rows = await q(`SELECT * FROM logs ${sql} ORDER BY at DESC LIMIT ${per} OFFSET ${(pageNo - 1) * per}`, params);
  const wss = await allWorkspaces();
  const qs = new URLSearchParams(url.searchParams);
  qs.delete('page');
  const sel = (name, opts) => `<select name="${name}"><option value="">All</option>${opts.map(([v, t]) => `<option value="${esc(v)}" ${g(name) === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  const html = `<h1>Activity log</h1>
<p class="hint">Every page view, action, sign-in attempt, rejected entry and trainer change, in every tool and workspace. Nothing can be edited or deleted, and resets keep it. Times are IST. Passwords are never stored.</p>
<form method="get" class="card filters"><div class="row">
<div><label>Tool</label>${sel('tool', [...TOOLS.map((t) => [t.id, t.name]), ['trainer', 'Trainer area']])}</div>
<div><label>Workspace</label>${sel('ws', wss.map((w) => [w.id, w.name]))}</div>
<div><label>Type</label>${sel('kind', [['page', 'Page view'], ['action', 'Action'], ['auth', 'Sign in / out'], ['trainer', 'Trainer change']])}</div>
<div><label>User</label><input type="text" name="actor" value="${esc(g('actor'))}"></div>
<div><label>Contains</label><input type="text" name="text" value="${esc(g('text'))}"></div>
<div><label>From (IST)</label><input type="date" name="from" value="${esc(g('from'))}"></div><div><label>To (IST)</label><input type="date" name="to" value="${esc(g('to'))}"></div>
</div><div class="row" style="margin-top:12px"><button>Filter</button><a class="btn secondary" href="/trainer/logs">Clear</a><a class="btn secondary" href="/trainer/logs/csv?${esc(qs.toString())}">Download CSV</a><span class="hint">${total} events</span></div></form>
<table><thead><tr><th>Time (IST)</th><th>Tool</th><th>Workspace</th><th>User</th><th>Role</th><th>Type</th><th>What happened</th><th>Details</th><th>Result</th></tr></thead><tbody>
${rows.map((r) => `<tr><td style="white-space:nowrap">${esc(istSecond(r.at))}</td><td>${esc(toolById(r.tool)?.name || r.tool)}</td><td>${esc(r.ws)}</td><td>${esc(r.actor)}</td><td>${esc(r.role)}</td><td>${esc(r.kind)}</td><td>${esc(r.action)}<div class="hint">${esc(r.page)}</div></td><td class="details">${esc(prettyDetails(r.details))}</td><td>${esc(r.outcome)}</td></tr>`).join('')}
</tbody></table>
<div class="row" style="margin-top:12px">${pageNo > 1 ? `<a class="btn secondary" href="/trainer/logs?${esc(qs.toString())}&page=${pageNo - 1}">Newer</a>` : ''}${pageNo * per < total ? `<a class="btn secondary" href="/trainer/logs?${esc(qs.toString())}&page=${pageNo + 1}">Older</a>` : ''}</div>`;
  return send(res, 200, page('Activity log', html, true, true));
}

function prettyDetails(d) {
  try {
    const o = JSON.parse(d || '{}');
    return Object.entries(o).filter(([k]) => k !== 'op').map(([k, v]) => `${k}: ${v === '' ? '(empty)' : v}`).join('; ');
  } catch { return d || ''; }
}

async function logsCsv(req, res, url) {
  const { sql, params } = logFilter(url);
  const rows = await q(`SELECT * FROM logs ${sql} ORDER BY at ASC LIMIT 50000`, params);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Time (IST)', 'Tool', 'Workspace', 'User', 'Role', 'Type', 'What happened', 'Page', 'Details', 'Result', 'IP address', 'Browser'].map(cell).join(',')];
  for (const r of rows) lines.push([istSecond(r.at), toolById(r.tool)?.name || r.tool, r.ws, r.actor, r.role, r.kind, r.action, r.page, prettyDetails(r.details), r.outcome, r.ip, r.ua].map(cell).join(','));
  await TL(req, 'Downloaded activity log CSV', Object.fromEntries(url.searchParams), `${rows.length} rows`);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="activity-log-${istDate()}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end('\uFEFF' + lines.join('\r\n'));
}
