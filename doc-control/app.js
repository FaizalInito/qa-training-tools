// Doc Control: the "hard" practice tool.
// Requirements DC-01..DC-24. Hidden bugs H1..H18 (version 1.0) and R1 (version 1.1) are switched by flags.
// Version 1.1 (switch V11 on the trainer page) fixes H6, H9, H11 and H12, leaves H13 broken and adds R1.
import { q, one } from '../lib/db.js';
import {
  uid, nowIso, esc, istDate, istSecond, istToIso, istParts, hashPassword, checkPassword,
  parseCookies, readBody, send, redirect, cookie, log, getFlags, setFlag, BASE_CSS, NO_BFCACHE_JS,
} from '../lib/common.js';

export const TOOL = 'dc';
export const TOOL_NAME = 'Doc Control';
const BASE = '/doc-control';
const COOKIE = 'dc_session';
const MB = 1024 * 1024;
const DAY = 86400000;

// ---------- flags ----------
const internDefault = (ws) => ws !== 'trainer';
export const FLAG_DEFS = [
  { key: 'H1', type: 'bug', req: 'DC-01', label: '11-character password is accepted', defaultFor: internDefault },
  { key: 'H2', type: 'bug', req: 'DC-01', label: 'Password used 2 changes ago can be reused (only the last 2 are checked)', defaultFor: internDefault },
  { key: 'H3', type: 'bug', req: 'DC-02', label: 'Wrong-password count is not reset after a correct sign-in', defaultFor: internDefault },
  { key: 'H4', type: 'bug', req: 'DC-03', label: 'Session timeout setting is saved but sessions still last 15 minutes', defaultFor: internDefault },
  { key: 'H5', type: 'bug', req: 'DC-05', label: 'PDF up to 3 MB is accepted (limit is 2 MB)', defaultFor: internDefault },
  { key: 'H6', type: 'bug', req: 'DC-06', label: 'Draft can be submitted with no Reviewer assigned (fixed in 1.1)', defaultFor: internDefault },
  { key: 'H7', type: 'bug', req: 'DC-06', label: 'Rejection accepts a comment of 5 to 9 characters', defaultFor: internDefault },
  { key: 'H8', type: 'bug', req: 'DC-07', label: 'Attachment of an In Review document can be replaced from the Attachments tab', defaultFor: internDefault },
  { key: 'H9', type: 'bug', req: 'DC-08', label: 'A user holding Author and Approver can approve their own document (fixed in 1.1)', defaultFor: internDefault },
  { key: 'H10', type: 'bug', req: 'DC-10', label: 'Signature time is shown in UTC but labelled IST', defaultFor: internDefault },
  { key: 'H11', type: 'bug', req: 'DC-11', label: 'Wrong approval signature password shows the error but the document is Approved after refresh (fixed in 1.1)', defaultFor: internDefault },
  { key: 'H12', type: 'bug', req: 'DC-12', label: 'Revision after H is I, not J (fixed in 1.1)', defaultFor: internDefault },
  { key: 'H13', type: 'bug', req: 'DC-12', label: 'When a new revision becomes Effective, the old one also stays Effective (claimed fixed in 1.1, still broken)', defaultFor: internDefault },
  { key: 'H14', type: 'bug', req: 'DC-14', label: 'Auditor can add a comment', defaultFor: internDefault },
  { key: 'H15', type: 'bug', req: 'DC-15', label: 'Title change records a blank old value in the audit trail', defaultFor: internDefault },
  { key: 'H16', type: 'bug', req: 'DC-16', label: 'Audit trail CSV leaves out rows on the last day of the date range', defaultFor: internDefault },
  { key: 'H17', type: 'bug', req: 'DC-17', label: 'Waiting for my review still counts documents I already reviewed', defaultFor: internDefault },
  { key: 'H18', type: 'bug', req: 'DC-20', label: 'Signature page in the PDF view leaves out the meaning', defaultFor: internDefault },
  { key: 'R1', type: 'bug', req: 'DC-06', label: 'Version 1.1 only: a document with 2 or more Reviewers stays In Review after all mark Reviewed', defaultFor: internDefault },
  { key: 'V11', type: 'feature', req: 'DC-24', label: 'Version 1.1 (retest): fixes H6, H9, H11, H12; H13 still broken; adds R1', defaultFor: () => false },
  { key: 'F_MAINTENANCE', type: 'feature', req: '-', label: 'Maintenance mode: tool shows "under maintenance" and nobody can sign in', defaultFor: () => false },
];
const FIXED_IN_11 = ['H6', 'H9', 'H11', 'H12'];
export const flagsFor = (ws) => getFlags(TOOL, ws, FLAG_DEFS);
export { setFlag };
function bugs(flags) {
  const v11 = !!flags.V11;
  const out = {};
  for (const d of FLAG_DEFS) if (d.type === 'bug') out[d.key] = !!flags[d.key] && !(v11 && FIXED_IN_11.includes(d.key));
  out.R1 = !!flags.R1 && v11;
  return out;
}
const versionOf = (flags) => (flags.V11 ? 'v1.1' : 'v1.0');

const ROLES = ['Admin', 'Author', 'Reviewer', 'Approver', 'Auditor'];
const TYPES = [['SOP', 'SOP'], ['Work Instruction', 'WI'], ['Form', 'FRM']];
const STATUSES = ['Draft', 'In Review', 'Reviewed', 'Approved', 'Effective', 'Obsolete'];
const rolesOf = (u) => String(u?.roles || '').split(',').filter(Boolean);
const has = (u, r) => rolesOf(u).includes(r);

// ---------- schema ----------
let schemaReady = null;
function ensureTables() {
  if (!schemaReady) {
    schemaReady = (async () => {
      const stmts = [
        `CREATE TABLE IF NOT EXISTS dc_users (id TEXT PRIMARY KEY, ws TEXT NOT NULL, full_name TEXT NOT NULL, username TEXT NOT NULL, roles TEXT NOT NULL, status TEXT NOT NULL, password_hash TEXT NOT NULL, pw_history TEXT NOT NULL, failed INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0, sig_failed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, created_by TEXT)`,
        `CREATE TABLE IF NOT EXISTS dc_sess (id TEXT PRIMARY KEY, ws TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL, last_at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS dc_settings (ws TEXT PRIMARY KEY, timeout_min INTEGER NOT NULL, clock_days INTEGER NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS dc_docs (id TEXT PRIMARY KEY, ws TEXT NOT NULL, number TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, revision TEXT NOT NULL, status TEXT NOT NULL, author_id TEXT NOT NULL, approver_id TEXT, effective_date TEXT, attach_name TEXT, attach_size INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS dc_reviewers (id TEXT PRIMARY KEY, ws TEXT NOT NULL, doc_id TEXT NOT NULL, user_id TEXT NOT NULL, status TEXT NOT NULL, at TEXT)`,
        `CREATE TABLE IF NOT EXISTS dc_sigs (id TEXT PRIMARY KEY, ws TEXT NOT NULL, doc_id TEXT NOT NULL, user_id TEXT NOT NULL, full_name TEXT NOT NULL, meaning TEXT NOT NULL, at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS dc_comments (id TEXT PRIMARY KEY, ws TEXT NOT NULL, doc_id TEXT NOT NULL, user_id TEXT NOT NULL, full_name TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL, at TEXT NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS dc_audit (id TEXT PRIMARY KEY, ws TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, doc_id TEXT, doc TEXT, field TEXT, old_value TEXT, new_value TEXT)`,
        `CREATE INDEX IF NOT EXISTS dc_audit_ws_idx ON dc_audit (ws, at)`,
        `CREATE TABLE IF NOT EXISTS dc_notifs (id TEXT PRIMARY KEY, ws TEXT NOT NULL, user_id TEXT NOT NULL, doc_id TEXT, text TEXT NOT NULL, at TEXT NOT NULL, seen INTEGER NOT NULL DEFAULT 0)`,
        `CREATE TABLE IF NOT EXISTS dc_uploads (id TEXT PRIMARY KEY, ws TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, head TEXT, at TEXT NOT NULL)`,
      ];
      for (const s of stmts) await q(s);
    })().catch((e) => { schemaReady = null; throw e; });
  }
  return schemaReady;
}

// ---------- dates ----------
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
function addYears(d, n) {
  const [y, m, dd] = d.split('-').map(Number);
  const t = new Date(Date.UTC(y + n, m - 1, dd));
  if (t.getUTCMonth() !== m - 1) t.setUTCDate(0); // 29 Feb -> 28 Feb
  return t.toISOString().slice(0, 10);
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDate = (d) => { if (!d) return ''; const [y, m, dd] = d.split('-'); return `${dd} ${MONTHS[Number(m) - 1]} ${y}`; };
const istMin = (iso) => { const p = istParts(iso); return `${p.d} ${p.mon} ${p.y}, ${p.hh}:${p.mi}`; };
const utcMin = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return `${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
const sigTime = (iso, B) => (B.H10 ? utcMin(iso) : istMin(iso));

async function settings(ws) {
  let s = await one(`SELECT * FROM dc_settings WHERE ws = $1`, [ws]);
  if (!s) {
    await q(`INSERT INTO dc_settings (ws, timeout_min, clock_days) VALUES ($1, 15, 0) ON CONFLICT (ws) DO NOTHING`, [ws]);
    s = { ws, timeout_min: 15, clock_days: 0 };
  }
  return { timeout_min: Number(s.timeout_min), clock_days: Number(s.clock_days) };
}
const todayFor = (st) => istDate(new Date(Date.now() + st.clock_days * DAY).toISOString());

// Revisions run A to Z and skip I and O (DC-12). H12: I is not skipped.
const REVS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'.split('');
const REVS_BUG = 'ABCDEFGHIJKLMNPQRSTUVWXYZ'.split('');
function nextRevision(rev, B) {
  const list = B.H12 ? REVS_BUG : REVS;
  const i = list.indexOf(rev);
  if (i < 0) { const j = REVS_BUG.indexOf(rev); return REVS.find((r) => REVS_BUG.indexOf(r) > j) || null; }
  return list[i + 1] || null;
}

// ---------- seed data ----------
const SEED_USERS = [
  { key: 'admin', full_name: 'Nisha Kapoor', username: 'admin', password: 'Admin#Train2026', roles: 'Admin' },
  { key: 'author', full_name: 'Rahul Verma', username: 'author1', password: 'Author#Train2026', roles: 'Author' },
  { key: 'rev1', full_name: 'Sneha Iyer', username: 'reviewer1', password: 'Review#Train2026', roles: 'Reviewer' },
  { key: 'rev2', full_name: 'Vikram Rao', username: 'reviewer2', password: 'Review2#Train2026', roles: 'Reviewer,Approver' },
  { key: 'appr', full_name: 'Priya Nair', username: 'approver1', password: 'Approve#Train2026', roles: 'Approver' },
  { key: 'aud', full_name: 'Manoj Pillai', username: 'auditor1', password: 'Audit#Train2026', roles: 'Auditor' },
  { key: 'authapp', full_name: 'Deepa Joshi', username: 'deepa', password: 'Deepa#Train2026', roles: 'Author,Approver' },
  { key: 'locked', full_name: 'Suresh Menon', username: 'suresh', password: 'Suresh#Train2026', roles: 'Reviewer', locked: true },
];
export const SEED_LOGINS = SEED_USERS.filter((u) => !u.locked).map((u) => `${u.roles.replace(',', ' + ')}: ${u.username} / ${u.password}`).concat(['Locked: suresh']);

// eff: effective date offset in days from today (or function of today)
const SEED_DOCS = [
  { number: 'SOP-0001', type: 'SOP', title: 'Cleaning of laboratory benches', rev: 'A', status: 'Draft', file: 'SOP-0001_bench_cleaning.pdf', size: 184320, age: 3 },
  { number: 'SOP-0002', type: 'SOP', title: 'Handling of controlled documents', rev: 'A', status: 'In Review', file: 'SOP-0002_doc_handling.pdf', size: 412000, age: 6, reviewers: [['rev1', 'Pending']], approver: 'appr' },
  { number: 'WI-0001', type: 'Work Instruction', title: 'Calibration of pipettes', rev: 'A', status: 'Reviewed', file: 'WI-0001_pipette_calibration.pdf', size: 268000, age: 9, reviewers: [['rev1', 'Reviewed']], approver: 'appr' },
  { number: 'FRM-0001', type: 'Form', title: 'Training attendance form', rev: 'A', status: 'Approved', file: 'FRM-0001_attendance.pdf', size: 96000, age: 14, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, 7) },
  { number: 'SOP-0003', type: 'SOP', title: 'Equipment logbook entries', rev: 'H', status: 'Effective', file: 'SOP-0003_logbook_revH.pdf', size: 530000, age: 320, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, -300) },
  { number: 'SOP-0004', type: 'SOP', title: 'Disposal of laboratory waste', rev: 'A', status: 'Obsolete', file: 'SOP-0004_waste_revA.pdf', size: 350000, age: 700, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, -680) },
  { number: 'SOP-0004', type: 'SOP', title: 'Disposal of laboratory waste', rev: 'B', status: 'Effective', file: 'SOP-0004_waste_revB.pdf', size: 362000, age: 120, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, -100) },
  { number: 'WI-0002', type: 'Work Instruction', title: 'Labelling of samples', rev: 'A', status: 'Effective', file: 'WI-0002_labelling.pdf', size: 150000, age: 740, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(addYears(t, -2), 20) },
  { number: 'FRM-0002', type: 'Form', title: 'Visitor log form', rev: 'C', status: 'Effective', file: 'FRM-0002_visitor_log_revC.pdf', size: 88000, age: 760, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(addYears(t, -2), -5) },
  // Revision limits (DC-12): N is followed by P, and Z is the last revision.
  { number: 'WI-0003', type: 'Work Instruction', title: 'Storage of reagents', rev: 'N', status: 'Effective', file: 'WI-0003_reagent_storage_revN.pdf', size: 175000, age: 220, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, -200) },
  { number: 'FRM-0003', type: 'Form', title: 'Equipment checklist', rev: 'Z', status: 'Effective', file: 'FRM-0003_equipment_checklist_revZ.pdf', size: 91000, age: 170, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(t, -150) },
  // Periodic review limits (DC-19) on the day of the reset: due in exactly 30 days, in 31 days, and today.
  { number: 'SOP-0005', type: 'SOP', title: 'Hand washing in the laboratory', rev: 'A', status: 'Effective', file: 'SOP-0005_hand_washing.pdf', size: 142000, age: 745, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(addYears(t, -2), 30) },
  { number: 'SOP-0006', type: 'SOP', title: 'Use of the fume hood', rev: 'A', status: 'Effective', file: 'SOP-0006_fume_hood.pdf', size: 208000, age: 745, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addDays(addYears(t, -2), 31) },
  { number: 'SOP-0007', type: 'SOP', title: 'Receiving of samples', rev: 'A', status: 'Effective', file: 'SOP-0007_receiving_samples.pdf', size: 199000, age: 745, reviewers: [['rev1', 'Reviewed']], approver: 'appr', eff: (t) => addYears(t, -2) },
];

export async function resetWorkspace(ws) {
  await ensureTables();
  for (const t of ['dc_users', 'dc_sess', 'dc_settings', 'dc_docs', 'dc_reviewers', 'dc_sigs', 'dc_comments', 'dc_audit', 'dc_notifs', 'dc_uploads']) await q(`DELETE FROM ${t} WHERE ws = $1`, [ws]);
  await q(`DELETE FROM flags WHERE tool = $1 AND ws = $2`, [TOOL, ws]);
  await q(`INSERT INTO dc_settings (ws, timeout_min, clock_days) VALUES ($1, 15, 0)`, [ws]);
  const ids = {};
  const users = {};
  const created = new Date(Date.now() - 800 * DAY).toISOString();
  for (const u of SEED_USERS) {
    ids[u.key] = uid();
    users[u.key] = u;
    const h = hashPassword(u.password);
    await q(`INSERT INTO dc_users (id, ws, full_name, username, roles, status, password_hash, pw_history, failed, locked, sig_failed, created_at, created_by) VALUES ($1,$2,$3,$4,$5,'Active',$6,$7,$8,$9,0,$10,'seed')`,
      [ids[u.key], ws, u.full_name, u.username, u.roles, h, JSON.stringify([h]), u.locked ? 5 : 0, u.locked ? 1 : 0, created]);
  }
  const today = istDate();
  const A = (at, actor, action, doc, docId, field, oldV, newV) => q(`INSERT INTO dc_audit (id, ws, at, actor, action, doc_id, doc, field, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [uid(), ws, at, actor, action, docId, doc, field, oldV, newV]);
  for (const d of SEED_DOCS) {
    const id = uid();
    const t0 = Date.now() - d.age * DAY;
    const at = (h) => new Date(t0 + h * 3600000).toISOString();
    const eff = d.eff ? d.eff(today) : null;
    const label = `${d.number} Rev ${d.rev}`;
    await q(`INSERT INTO dc_docs (id, ws, number, type, title, revision, status, author_id, approver_id, effective_date, attach_name, attach_size, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, ws, d.number, d.type, d.title, d.rev, d.status, ids.author, d.approver ? ids[d.approver] : null, eff, d.file, d.size, at(0), at(1)]);
    await A(at(0), 'author1', 'Document created', label, id, 'Title', '', d.title);
    if (d.status === 'Draft') continue;
    for (const [rk, st] of d.reviewers || []) {
      await q(`INSERT INTO dc_reviewers (id, ws, doc_id, user_id, status, at) VALUES ($1,$2,$3,$4,$5,$6)`, [uid(), ws, id, ids[rk], st, st === 'Reviewed' ? at(26) : null]);
      await A(at(1), 'author1', 'Reviewer assigned', label, id, 'Reviewers', '', users[rk].full_name);
    }
    if (d.approver) await A(at(1), 'author1', 'Approver assigned', label, id, 'Approver', '', users[d.approver].full_name);
    await A(at(2), 'author1', 'Status changed', label, id, 'Status', 'Draft', 'In Review');
    if (d.status === 'In Review') {
      await q(`INSERT INTO dc_notifs (id, ws, user_id, doc_id, text, at, seen) VALUES ($1,$2,$3,$4,$5,$6,0)`, [uid(), ws, ids.rev1, id, `You are assigned as Reviewer for ${label} ${d.title}.`, at(1)]);
      continue;
    }
    await q(`INSERT INTO dc_sigs (id, ws, doc_id, user_id, full_name, meaning, at) VALUES ($1,$2,$3,$4,$5,'Reviewed',$6)`, [uid(), ws, id, ids.rev1, users.rev1.full_name, at(26)]);
    await A(at(26), 'reviewer1', 'Signature', label, id, 'Meaning', '', 'Reviewed');
    await A(at(26), 'reviewer1', 'Status changed', label, id, 'Status', 'In Review', 'Reviewed');
    if (d.status === 'Reviewed') {
      await q(`INSERT INTO dc_notifs (id, ws, user_id, doc_id, text, at, seen) VALUES ($1,$2,$3,$4,$5,$6,0)`, [uid(), ws, ids.appr, id, `You are assigned as Approver for ${label} ${d.title}.`, at(1)]);
      continue;
    }
    await q(`INSERT INTO dc_sigs (id, ws, doc_id, user_id, full_name, meaning, at) VALUES ($1,$2,$3,$4,$5,'Approved',$6)`, [uid(), ws, id, ids.appr, users.appr.full_name, at(50)]);
    await A(at(50), 'approver1', 'Signature', label, id, 'Meaning', '', 'Approved');
    await A(at(50), 'approver1', 'Status changed', label, id, 'Status', 'Reviewed', 'Approved');
    await A(at(50), 'approver1', 'Effective date set', label, id, 'Effective date', '', fmtDate(eff));
    if (d.status === 'Approved') continue;
    const effAt = istToIso(eff, '00:05');
    await A(effAt, 'System', 'Status changed', label, id, 'Status', 'Approved', 'Effective');
    if (d.status === 'Obsolete') await A(new Date(Date.now() - 100 * DAY).toISOString(), 'System', 'Status changed', label, id, 'Status', 'Effective', 'Obsolete');
  }
}

export async function ensureSeeded(ws) {
  await ensureTables();
  const r = await one(`SELECT COUNT(*) AS n FROM dc_users WHERE ws = $1`, [ws]);
  if (Number(r.n) === 0) await resetWorkspace(ws);
}
export async function counts(ws) {
  await ensureTables();
  const u = await one(`SELECT COUNT(*) AS n FROM dc_users WHERE ws = $1`, [ws]);
  const d = await one(`SELECT COUNT(*) AS n FROM dc_docs WHERE ws = $1`, [ws]);
  return { users: Number(u.n), records: Number(d.n) };
}

// ---------- helpers ----------
async function audit(ws, actor, action, doc, field, oldV, newV) {
  await q(`INSERT INTO dc_audit (id, ws, at, actor, action, doc_id, doc, field, old_value, new_value) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [uid(), ws, nowIso(), actor, action, doc ? doc.id : null, doc ? `${doc.number} Rev ${doc.revision}` : '', field || '', oldV ?? '', newV ?? '']);
}
async function notify(ws, userId, doc, text) {
  await q(`INSERT INTO dc_notifs (id, ws, user_id, doc_id, text, at, seen) VALUES ($1,$2,$3,$4,$5,$6,0)`, [uid(), ws, userId, doc?.id || null, text, nowIso()]);
}
async function setStatus(ws, doc, to, actor) {
  await q(`UPDATE dc_docs SET status = $1, updated_at = $2 WHERE id = $3`, [to, nowIso(), doc.id]);
  await audit(ws, actor, 'Status changed', doc, 'Status', doc.status, to);
  doc.status = to;
}

// Approved -> Effective on the effective date; old revision -> Obsolete (DC-06, DC-12).
async function advance(ws, today, B) {
  const due = await q(`SELECT * FROM dc_docs WHERE ws = $1 AND status = 'Approved' AND effective_date <= $2`, [ws, today]);
  for (const d of due) {
    await setStatus(ws, d, 'Effective', 'System');
    if (!B.H13) {
      const old = await q(`SELECT * FROM dc_docs WHERE ws = $1 AND number = $2 AND status = 'Effective' AND id <> $3`, [ws, d.number, d.id]);
      for (const o of old) await setStatus(ws, o, 'Obsolete', 'System');
    }
  }
}

function checkPasswordRules(pw, B) {
  const v = String(pw ?? '');
  if (!v) return 'Password is required.';
  if (v.length < (B.H1 ? 11 : 12) || v.length > 64) return 'Password must be 12 to 64 characters.';
  if (!/[A-Z]/.test(v) || !/[a-z]/.test(v) || !/[0-9]/.test(v) || !/[^A-Za-z0-9]/.test(v)) return 'Password must contain at least 1 capital letter, 1 small letter, 1 digit and 1 symbol.';
  return null;
}
const sizeText = (n) => `${(Number(n) / MB).toFixed(2)} MB (${Number(n).toLocaleString('en-IN')} bytes)`;

function canSee(user, doc) {
  if (!user) return false;
  if (has(user, 'Auditor')) return true;
  if (doc.status === 'Effective') return true;
  if (doc.author_id === user.id && has(user, 'Author')) return true;
  if (doc.approver_id === user.id) return true;
  if (doc._reviewerIds && doc._reviewerIds.includes(user.id)) return true;
  return false;
}
async function withReviewers(ws, docs) {
  if (!docs.length) return docs;
  const revs = await q(`SELECT * FROM dc_reviewers WHERE ws = $1`, [ws]);
  for (const d of docs) {
    d._reviewers = revs.filter((r) => r.doc_id === d.id);
    d._reviewerIds = d._reviewers.map((r) => r.user_id);
  }
  return docs;
}
function reviewDue(doc, today) {
  if (doc.status !== 'Effective' || !doc.effective_date) return '';
  const due = addYears(doc.effective_date, 2);
  if (today >= due) return 'Review due';
  if (today >= addDays(due, -30)) return 'Review due soon';
  return '';
}

// ---------- page shell ----------
const EXTRA_CSS = `.tabs{display:flex;gap:4px;border-bottom:1px solid #dde3ea;margin-bottom:16px}.tabs a{padding:8px 14px;text-decoration:none;border:1px solid transparent;border-bottom:0;border-radius:6px 6px 0 0}
.tabs a.on{background:#fff;border-color:#dde3ea;font-weight:600}.st{display:inline-block;padding:2px 8px;border-radius:10px;font-size:12px;background:#eef2f6}
.st.Draft{background:#eef2f6}.st.InReview{background:#e8f0fe;color:#1a3d7c}.st.Reviewed{background:#f0e8fe;color:#4a1d7c}.st.Approved{background:#fff4e5;color:#8a4b00}.st.Effective{background:#e7f6ec;color:#14532d}.st.Obsolete{background:#5b6b7b;color:#fff}
.due{background:#fdecea;color:#7a1c13}.soon{background:#fff4e5;color:#8a4b00}.wm{position:relative;overflow:hidden}.wm:after{content:"OBSOLETE";position:absolute;top:40%;left:10%;font-size:90px;font-weight:800;color:rgba(180,35,24,.16);transform:rotate(-20deg);pointer-events:none}
.bell{color:#fff;text-decoration:none;font-size:14px}.bell b{background:#b42318;border-radius:9px;padding:0 6px;margin-left:2px}.kpi{display:flex;gap:16px}.kpi a{flex:1;text-decoration:none;color:inherit}.kpi .card{text-align:center}.kpi .n{font-size:34px;font-weight:700;color:#1c5fb8}
dl.kv{display:grid;grid-template-columns:200px 1fr;gap:6px 12px;margin:0}dl.kv dt{font-weight:600;color:#3e4c59}dl.kv dd{margin:0}`;

function shell({ ws, user, flags, title, body, nav, unread }) {
  const S = `${BASE}/${ws.slug}`;
  const links = user ? [
    ['dashboard', 'Dashboard', `${S}/dashboard`],
    ['documents', 'Documents', `${S}/documents`],
    ...(has(user, 'Author') ? [['new', 'New document', `${S}/documents/new`]] : []),
    ...(has(user, 'Admin') || has(user, 'Auditor') ? [['audit', 'Audit trail', `${S}/audit`]] : []),
    ...(has(user, 'Admin') ? [['users', 'Users', `${S}/users`], ['settings', 'Settings', `${S}/settings`]] : []),
    ['help', 'Help', `${S}/help`],
  ] : [];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} - Doc Control</title><style>${BASE_CSS}${EXTRA_CSS}</style>${NO_BFCACHE_JS}</head><body>
<header class="bar"><div class="brand">Doc Control</div><nav>${links.map(([k, t, h]) => `<a href="${h}" class="${k === nav ? 'on' : ''}">${t}</a>`).join('')}</nav>
${user ? `<div class="who"><a class="bell" href="${S}/notifications" title="Notifications">&#128276;${unread ? `<b>${unread}</b>` : ''}</a><a href="${S}/account" style="color:#dce7f3">${esc(user.full_name)} (${esc(rolesOf(user).join(', '))})</a><form method="post" action="${S}/signout" style="margin:0"><button class="small secondary" type="submit">Sign out</button></form></div>` : ''}
</header><main>${body}</main><footer>Doc Control ${versionOf(flags)} TRAINING</footer></body></html>`;
}
const errBox = (errors, k) => (errors[k] ? `<div class="err">${esc(errors[k])}</div>` : '');
const opts = (list, val, placeholder) => `${placeholder !== undefined ? `<option value="">${esc(placeholder)}</option>` : ''}${list.map((o) => { const [v, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${v === val ? 'selected' : ''}>${esc(t)}</option>`; }).join('')}`;
const stPill = (s) => `<span class="st ${esc(String(s).replace(/\s/g, ''))}">${esc(s)}</span>`;
const FLASH = {
  signedout: 'You have signed out.', expired: 'Your session has expired', sigout: 'You were signed out after 3 failed signature attempts.',
  created: 'Document created', saved: 'Changes saved', submitted: 'Submitted for review', reviewed: 'Signed as Reviewed', rejected: 'Document rejected and returned to Draft',
  approved: 'Signed as Approved', revised: 'New revision created as Draft', commented: 'Comment added', attached: 'Attachment replaced', people: 'Reviewers and Approver saved',
  pwchanged: 'Password changed.', usercreated: 'User created', deactivated: 'User deactivated', unlocked: 'User unlocked', roles: 'Roles saved', settings: 'Settings saved',
};
function flash(url) {
  const m = url.searchParams.get('m');
  if (!m || !FLASH[m]) return '';
  const bad = ['expired', 'sigout'].includes(m);
  return `<div class="msg ${bad ? 'bad' : 'ok'}">${esc(FLASH[m])}</div>`;
}

// ---------- main handler ----------
export async function handle(req, res, ws, rest, url) {
  await ensureSeeded(ws.id);
  const body = await readBody(req);
  const flags = await flagsFor(ws.id);
  const B = bugs(flags);
  const st = await settings(ws.id);
  const today = todayFor(st);
  await advance(ws.id, today, B);
  const page = '/' + rest.join('/');
  const S = `${BASE}/${ws.slug}`;
  let user = null;
  let expired = false;
  const sid = parseCookies(req)[COOKIE];
  if (sid) {
    const s = await one(`SELECT * FROM dc_sess WHERE id = $1 AND ws = $2`, [sid, ws.id]);
    if (s) {
      const limit = (B.H4 ? 15 : st.timeout_min) * 60000;
      if (Date.now() - Date.parse(s.last_at) > limit) {
        await q(`DELETE FROM dc_sess WHERE id = $1`, [sid]);
        expired = true;
      } else {
        user = await one(`SELECT * FROM dc_users WHERE id = $1 AND ws = $2`, [s.user_id, ws.id]);
        if (user && (user.status !== 'Active' || Number(user.locked))) user = null;
        if (user) await q(`UPDATE dc_sess SET last_at = $1 WHERE id = $2`, [nowIso(), sid]);
      }
    }
  }
  const ctx = { req, res, ws, flags, B, st, today, body, url, user, page, S };
  ctx.L = (kind, action, details, outcome) =>
    log(req, { tool: TOOL, ws: ws.id, actor: user ? user.username : '(not signed in)', role: user ? rolesOf(user).join('+') : '', kind, action, page, details, outcome });
  if (user) ctx.unread = Number((await one(`SELECT COUNT(*) AS n FROM dc_notifs WHERE ws = $1 AND user_id = $2 AND seen = 0`, [ws.id, user.id])).n);

  if (flags.F_MAINTENANCE) {
    await ctx.L(req.method === 'POST' ? 'action' : 'page', 'Maintenance page shown', {}, 'blocked');
    return send(res, 503, shell({ ws, user: null, flags, title: 'Maintenance', body: `<div class="card"><h1>Doc Control is under maintenance</h1><p>Please try again later.</p></div>` }));
  }
  const [a, b, c] = rest;
  if (a === 'samples' && b) return sampleFile(ctx, b);
  if (!a || a === 'signin') return a === 'signin' && req.method === 'POST' ? signinPost(ctx) : signinGet(ctx);
  if (a === 'signout' && req.method === 'POST') return signout(ctx);
  if (!user) {
    await ctx.L('page', expired ? 'Session expired: sent to Sign in' : 'Redirected to Sign in (not signed in)', {}, 'redirect');
    if (req.headers['x-requested-with'] === 'fetch') { res.statusCode = 401; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: expired ? 'Your session has expired' : 'Please sign in again.' })); }
    return redirect(res, `${S}/signin${expired ? '?m=expired' : ''}`, expired ? { 'Set-Cookie': cookie(COOKIE, '', 0) } : {});
  }
  const gate = async (ok, what) => { if (ok) return true; await denied(ctx, what); return false; };

  if (a === 'dashboard') return dashboard(ctx);
  if (a === 'upload' && req.method === 'POST') return upload(ctx);
  if (a === 'documents' && !b) return docList(ctx);
  if (a === 'documents' && b === 'new') return (await gate(has(user, 'Author'), 'Opened New document')) && (req.method === 'POST' ? docCreate(ctx) : docForm(ctx, {}, {}));
  if (a === 'documents' && b) return docRoute(ctx, b, c);
  if (a === 'audit') return (await gate(has(user, 'Admin') || has(user, 'Auditor'), 'Opened Audit trail')) && (b === 'csv' ? auditCsv(ctx) : auditPage(ctx));
  if (a === 'notifications') return notifications(ctx);
  if (a === 'account') return req.method === 'POST' ? accountPost(ctx) : accountGet(ctx, {});
  if (a === 'users') {
    if (!(await gate(has(user, 'Admin'), 'Opened Users'))) return;
    if (!b) return usersList(ctx);
    if (b === 'new') return req.method === 'POST' ? userCreate(ctx) : userForm(ctx, {}, {});
    if (req.method === 'POST' && c) return userAction(ctx, b, c);
  }
  if (a === 'settings') return (await gate(has(user, 'Admin'), 'Opened Settings')) && (req.method === 'POST' ? settingsPost(ctx) : settingsGet(ctx, {}));
  if (a === 'help') return helpPage(ctx);
  return notFound(ctx);
}

async function notFound(ctx) {
  await ctx.L('page', 'Page not found', {}, 'not found');
  return send(ctx.res, 404, shell({ ...ctx, title: 'Not found', body: `<div class="card"><h1>Page not found</h1></div>` }));
}
async function denied(ctx, what) {
  await ctx.L(ctx.req.method === 'POST' ? 'action' : 'page', what, ctx.req.method === 'POST' ? ctx.body : {}, 'access denied');
  send(ctx.res, 403, shell({ ...ctx, title: 'Access denied', body: `<div class="card"><h1>Access denied</h1><p>You do not have permission for this.</p></div>` }));
  return false;
}

// ---------- sign in / out (DC-02, DC-03) ----------
async function signinGet(ctx, error, username) {
  const { res, user, url, S } = ctx;
  if (user && !error) return redirect(res, `${S}/dashboard`);
  if (!error) await ctx.L('page', 'Viewed Sign in page', {}, 'ok');
  const body = `<div class="card" style="max-width:460px;margin:40px auto"><h1>Sign in</h1>${flash(url)}${error ? `<div class="msg bad">${esc(error)}</div>` : ''}
<form method="post" action="${S}/signin" autocomplete="off"><label for="username">Username</label><input type="text" id="username" name="username" value="${esc(username || '')}">
<label for="password">Password</label><input type="password" id="password" name="password"><div style="margin-top:16px"><button type="submit">Sign in</button></div></form></div>`;
  return send(res, error ? 401 : 200, shell({ ...ctx, user: null, title: 'Sign in', body }));
}

async function signinPost(ctx) {
  const { body, ws, res, req, B, S } = ctx;
  const username = String(body.username || '').trim();
  const u = username ? await one(`SELECT * FROM dc_users WHERE ws = $1 AND LOWER(username) = LOWER($2)`, [ws.id, username]) : null;
  const L = (action, outcome) => log(req, { tool: TOOL, ws: ws.id, actor: username || '(blank)', role: u ? rolesOf(u).join('+') : '', kind: 'auth', action, page: ctx.page, details: { username, password: body.password }, outcome });
  if (u && u.status !== 'Active') { await L('Sign in refused: inactive', 'inactive'); return signinGet(ctx, 'Your account is inactive. Contact your admin.', username); }
  if (u && Number(u.locked)) { await L('Sign in refused: locked', 'locked'); return signinGet(ctx, 'Account locked. Contact your admin.', username); }
  if (!u || !checkPassword(body.password || '', u.password_hash)) {
    await audit(ws.id, username || '(blank)', 'Failed sign-in', null, '', '', '');
    if (u) {
      const failed = Number(u.failed) + 1;
      if (failed >= 5) {
        await q(`UPDATE dc_users SET failed = $1, locked = 1 WHERE id = $2`, [failed, u.id]);
        await audit(ws.id, 'System', 'Account locked', null, 'Locked', 'No', `Yes (${u.username})`);
        await L('Sign in failed: account locked', `locked after ${failed}`);
        return signinGet(ctx, 'Account locked. Contact your admin.', username);
      }
      await q(`UPDATE dc_users SET failed = $1 WHERE id = $2`, [failed, u.id]);
    }
    await L('Sign in failed', u ? `wrong password (${Number(u.failed) + 1} in a row)` : 'unknown username');
    return signinGet(ctx, 'Invalid username or password', username);
  }
  if (!B.H3) await q(`UPDATE dc_users SET failed = 0 WHERE id = $1`, [u.id]);
  await q(`UPDATE dc_users SET sig_failed = 0 WHERE id = $1`, [u.id]);
  const sid = uid();
  await q(`INSERT INTO dc_sess (id, ws, user_id, created_at, last_at) VALUES ($1,$2,$3,$4,$4)`, [sid, ws.id, u.id, nowIso()]);
  await L('Signed in', 'ok');
  return redirect(res, `${S}/dashboard`, { 'Set-Cookie': cookie(COOKIE, sid, 60 * 60 * 12) });
}

async function signout(ctx) {
  const sid = parseCookies(ctx.req)[COOKIE];
  if (sid) await q(`DELETE FROM dc_sess WHERE id = $1`, [sid]);
  await ctx.L('auth', 'Signed out', {}, 'ok');
  return redirect(ctx.res, `${ctx.S}/signin?m=signedout`, { 'Set-Cookie': cookie(COOKIE, '', 0) });
}

// ---------- dashboard (DC-17) ----------
async function myLists(ctx) {
  const { ws, user, B } = ctx;
  const docs = await withReviewers(ws.id, await q(`SELECT * FROM dc_docs WHERE ws = $1`, [ws.id]));
  const drafts = docs.filter((d) => d.status === 'Draft' && d.author_id === user.id);
  const review = docs.filter((d) => d.status === 'In Review' && d._reviewers.some((r) => r.user_id === user.id && r.status === 'Pending'));
  const reviewCount = B.H17 ? docs.filter((d) => d.status === 'In Review' && d._reviewerIds.includes(user.id)).length : review.length;
  const approval = docs.filter((d) => d.status === 'Reviewed' && d.approver_id === user.id);
  return { drafts, review, reviewCount, approval };
}
async function dashboard(ctx) {
  const { S } = ctx;
  const l = await myLists(ctx);
  await ctx.L('page', 'Viewed Dashboard', { drafts: l.drafts.length, review: l.reviewCount, approval: l.approval.length }, 'ok');
  const k = (n, t, v) => `<a href="${S}/documents?view=${v}"><div class="card"><div class="n">${n}</div><div>${t}</div></div></a>`;
  const body = `<h1>Dashboard</h1>${flash(ctx.url)}<div class="kpi">${k(l.drafts.length, 'My drafts', 'mydrafts')}${k(l.reviewCount, 'Waiting for my review', 'review')}${k(l.approval.length, 'Waiting for my approval', 'approval')}</div>
<p class="hint">Today is ${esc(fmtDate(ctx.today))}.</p>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Dashboard', body, nav: 'dashboard' }));
}

// ---------- document list and search (DC-13, DC-19, DC-21) ----------
async function docList(ctx) {
  const { ws, user, url, S, today } = ctx;
  const view = url.searchParams.get('view') || '';
  const text = String(url.searchParams.get('q') || '').trim();
  const status = url.searchParams.get('status') || '';
  let docs;
  let heading = 'Documents';
  if (view) {
    const l = await myLists(ctx);
    docs = view === 'mydrafts' ? l.drafts : view === 'review' ? l.review : view === 'approval' ? l.approval : [];
    heading = { mydrafts: 'My drafts', review: 'Waiting for my review', approval: 'Waiting for my approval' }[view] || 'Documents';
  } else {
    docs = (await withReviewers(ws.id, await q(`SELECT * FROM dc_docs WHERE ws = $1`, [ws.id]))).filter((d) => canSee(user, d));
    if (status === '') docs = docs.filter((d) => d.status !== 'Obsolete');
    else if (status !== 'all') docs = docs.filter((d) => d.status === status);
    if (text) {
      const t = text.toLowerCase();
      docs = docs.filter((d) => d.number.toLowerCase().includes(t) || d.title.toLowerCase().includes(t) || d.status.toLowerCase().includes(t));
    }
  }
  docs.sort((x, y) => x.number.localeCompare(y.number) || x.revision.localeCompare(y.revision));
  await ctx.L('page', `Viewed ${heading}`, { q: text, status, view, shown: docs.length }, `${docs.length} documents`);
  const users = await q(`SELECT id, full_name FROM dc_users WHERE ws = $1`, [ws.id]);
  const nameOf = (id) => users.find((u) => u.id === id)?.full_name || '';
  const body = `<h1>${esc(heading)}</h1>
${view ? `<p><a href="${S}/documents">Show all documents</a></p>` : `<form method="get" class="card"><div class="row"><div style="flex:1"><label for="q">Search</label><input type="text" id="q" name="q" value="${esc(text)}" placeholder="Number, title or status"></div>
<div><label for="status">Status</label><select id="status" name="status"><option value="" ${status === '' ? 'selected' : ''}>All current (not Obsolete)</option><option value="all" ${status === 'all' ? 'selected' : ''}>All, including Obsolete</option>${STATUSES.map((s) => `<option ${s === status ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
<div style="align-self:flex-end"><button type="submit">Search</button></div></div></form>`}
${docs.length ? `<table><thead><tr><th>Number</th><th>Rev</th><th>Title</th><th>Type</th><th>Status</th><th>Author</th><th>Effective date</th><th></th></tr></thead><tbody>
${docs.map((d) => { const rd = reviewDue(d, today); return `<tr><td><a href="${S}/documents/${esc(d.id)}">${esc(d.number)}</a></td><td>${esc(d.revision)}</td><td>${esc(d.title)}</td><td>${esc(d.type)}</td><td>${stPill(d.status)}</td><td>${esc(nameOf(d.author_id))}</td><td>${esc(fmtDate(d.effective_date))}</td><td>${rd ? `<span class="pill ${rd === 'Review due' ? 'due' : 'soon'}">${rd}</span>` : ''}</td></tr>`; }).join('')}</tbody></table>`
    : `<div class="card">No documents found</div>`}`;
  return send(ctx.res, 200, shell({ ...ctx, title: heading, body, nav: 'documents' }));
}

// ---------- upload (DC-05) ----------
// The browser sends the file's name, size and first bytes. The file content itself is not stored (training tool).
async function upload(ctx) {
  const { body, ws, user, res } = ctx;
  const name = String(body.name || '').slice(0, 200);
  const size = parseInt(body.size, 10);
  const id = uid();
  await q(`INSERT INTO dc_uploads (id, ws, user_id, name, size, head, at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, ws.id, user.id, name, Number.isFinite(size) ? size : -1, String(body.head || '').slice(0, 8), nowIso()]);
  await ctx.L('action', 'File chosen for upload', { name, size }, 'received');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  return res.end(JSON.stringify({ id }));
}
async function checkUpload(ctx, uploadId) {
  if (!uploadId) return { error: 'Attach one PDF file.' };
  const up = await one(`SELECT * FROM dc_uploads WHERE ws = $1 AND id = $2 AND user_id = $3`, [ctx.ws.id, uploadId, ctx.user.id]);
  if (!up) return { error: 'Attach one PDF file.' };
  const size = Number(up.size);
  if (!/\.pdf$/i.test(up.name) || !String(up.head || '').startsWith('%PDF')) return { error: 'Only PDF files can be attached.', up };
  if (size <= 0) return { error: 'The file is empty.', up };
  if (size > (ctx.B.H5 ? 3 : 2) * MB) return { error: 'The PDF must be 2 MB or smaller.', up };
  return { up };
}
const UPLOAD_JS = (S) => `<script>
document.querySelectorAll('form[data-upload]').forEach(function(f){f.addEventListener('submit',function(e){
var inp=f.querySelector('input[type=file]');var hid=f.querySelector('input[name=upload_id]');
if(hid.value||!inp.files.length){return;}e.preventDefault();var file=inp.files[0];
file.slice(0,8).arrayBuffer().then(function(buf){var head=String.fromCharCode.apply(null,new Uint8Array(buf));
var p=new URLSearchParams();p.set('name',file.name);p.set('size',String(file.size));p.set('head',head);
return fetch('${S}/upload',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded','x-requested-with':'fetch'},body:p.toString(),credentials:'same-origin'});})
.then(function(r){return r.json();}).then(function(j){if(j.error){alert(j.error);location.href='${S}/signin';return;}hid.value=j.id;f.submit();})
.catch(function(){alert('Upload failed. Please try again.');});});});</script>`;

// ---------- create (DC-05) ----------
async function docForm(ctx, v, errors) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed New document form', {}, 'ok');
  const { S } = ctx;
  const body = `<h1>New document</h1><div class="card"><form method="post" action="${S}/documents/new" data-upload autocomplete="off" novalidate>
<label for="title">Title</label><input type="text" id="title" name="title" value="${esc(v.title || '')}">${errBox(errors, 'title')}
<label for="type">Type</label><select id="type" name="type">${opts(TYPES.map((t) => t[0]), v.type, 'Select type')}</select>${errBox(errors, 'type')}
<label for="file">PDF attachment</label><input type="file" id="file"><input type="hidden" name="upload_id" value="">${errBox(errors, 'file')}
<p class="hint">One PDF file, up to 2 MB.</p>
<div class="row" style="margin-top:12px"><button type="submit">Create document</button><a class="btn secondary" href="${S}/documents">Cancel</a></div></form></div>${UPLOAD_JS(S)}`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'New document', body, nav: 'new' }));
}
async function docCreate(ctx) {
  const { body, ws, user, S } = ctx;
  const errors = {};
  const title = String(body.title ?? '').trim();
  if (!title) errors.title = 'Title is required.';
  else if (title.length < 5 || title.length > 120) errors.title = 'Title must be 5 to 120 characters.';
  const type = TYPES.find((t) => t[0] === body.type);
  if (!type) errors.type = 'Please select a type.';
  const upc = await checkUpload(ctx, body.upload_id);
  if (upc.error) errors.file = upc.error;
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Create document: rejected', { ...body, file: upc.up ? `${upc.up.name} ${upc.up.size} bytes` : '' }, `errors: ${Object.values(errors).join(' | ')}`);
    return docForm(ctx, body, errors);
  }
  const rows = await q(`SELECT number FROM dc_docs WHERE ws = $1 AND type = $2`, [ws.id, type[0]]);
  const n = rows.reduce((m, r) => Math.max(m, parseInt(r.number.split('-')[1], 10) || 0), 0) + 1;
  const number = `${type[1]}-${String(n).padStart(4, '0')}`;
  const id = uid();
  await q(`INSERT INTO dc_docs (id, ws, number, type, title, revision, status, author_id, approver_id, effective_date, attach_name, attach_size, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,'A','Draft',$6,NULL,NULL,$7,$8,$9,$9)`,
    [id, ws.id, number, type[0], title, user.id, upc.up.name, Number(upc.up.size), nowIso()]);
  await audit(ws.id, user.username, 'Document created', { id, number, revision: 'A' }, 'Title', '', title);
  await ctx.L('action', `Created document ${number} Rev A`, { title, type: type[0], file: upc.up.name, size: upc.up.size }, 'Document created');
  return redirect(ctx.res, `${S}/documents/${id}?m=created`);
}

// ---------- one document ----------
async function loadDoc(ctx, id) {
  const d = await one(`SELECT * FROM dc_docs WHERE ws = $1 AND id = $2`, [ctx.ws.id, id]);
  if (!d) return null;
  await withReviewers(ctx.ws.id, [d]);
  return d;
}
async function docRoute(ctx, id, action) {
  const { req, user } = ctx;
  const doc = await loadDoc(ctx, id);
  if (!doc) return notFound(ctx);
  if (!canSee(user, doc)) return denied(ctx, `Opened document ${doc.number} Rev ${doc.revision}`);
  if (!action) return docView(ctx, doc, {});
  if (action === 'pdf') return pdfView(ctx, doc);
  if (req.method !== 'POST') return docView(ctx, doc, {});
  const fn = { edit: docEdit, attachment: docAttach, people: docPeople, submit: docSubmit, review: docReview, reject: docReject, approve: docApprove, revise: docRevise, comment: docComment }[action];
  if (!fn) return notFound(ctx);
  return fn(ctx, doc);
}

async function docView(ctx, doc, errors, notice, docOverride) {
  const { ws, user, S, url, B, today } = ctx;
  const d = docOverride || doc;
  const tab = (errors.tab) || url.searchParams.get('tab') || 'details';
  const users = await q(`SELECT * FROM dc_users WHERE ws = $1`, [ws.id]);
  const nameOf = (uidv) => users.find((u) => u.id === uidv)?.full_name || '';
  const sigs = (await q(`SELECT * FROM dc_sigs WHERE ws = $1 AND doc_id = $2`, [ws.id, d.id])).sort((x, y) => x.at.localeCompare(y.at));
  const comments = (await q(`SELECT * FROM dc_comments WHERE ws = $1 AND doc_id = $2`, [ws.id, d.id])).sort((x, y) => x.at.localeCompare(y.at));
  const isAuthor = d.author_id === user.id && has(user, 'Author');
  const isDraft = d.status === 'Draft';
  const auditor = has(user, 'Auditor');
  const myRev = d._reviewers.find((r) => r.user_id === user.id);
  const rd = reviewDue(d, today);
  if (!Object.keys(errors).length && !notice) await ctx.L('page', `Viewed document ${d.number} Rev ${d.revision} (${tab})`, {}, d.status);
  const tabs = [['details', 'Details'], ['attachments', 'Attachments'], ['people', 'Reviewers and Approver'], ['signatures', 'Signatures'], ['comments', `Comments (${comments.length})`]];
  const P = `${S}/documents/${d.id}`;
  let content = '';
  if (tab === 'details') {
    content = `<dl class="kv"><dt>Number</dt><dd>${esc(d.number)}</dd><dt>Revision</dt><dd>${esc(d.revision)}</dd><dt>Title</dt><dd>${esc(d.title)}</dd><dt>Type</dt><dd>${esc(d.type)}</dd>
<dt>Status</dt><dd>${stPill(d.status)} ${rd ? `<span class="pill ${rd === 'Review due' ? 'due' : 'soon'}">${rd}</span>` : ''}</dd><dt>Author</dt><dd>${esc(nameOf(d.author_id))}</dd>
<dt>Effective date</dt><dd>${esc(fmtDate(d.effective_date)) || '-'}</dd>${d.status === 'Effective' && d.effective_date ? `<dt>Periodic review due</dt><dd>${esc(fmtDate(addYears(d.effective_date, 2)))}</dd>` : ''}<dt>Created</dt><dd>${esc(istMin(d.created_at))}</dd></dl>`;
    if (isDraft && isAuthor) content += `<h2>Edit</h2><form method="post" action="${P}/edit" novalidate><label for="title">Title</label><input type="text" id="title" name="title" value="${esc(errors.titleValue ?? d.title)}">${errBox(errors, 'title')}<div style="margin-top:12px"><button type="submit">Save changes</button></div></form>`;
    if (['Approved', 'Effective', 'Obsolete'].includes(d.status)) content += `<p style="margin-top:16px"><a class="btn secondary" href="${P}/pdf" target="_blank">Open PDF view</a></p>`;
    const actions = [];
    if (isDraft && isAuthor) actions.push(`<form method="post" action="${P}/submit" style="display:inline"><button type="submit">Submit for review</button></form>`);
    if (d.status === 'Effective' && has(user, 'Author') && !auditor) actions.push(`<form method="post" action="${P}/revise" style="display:inline" onsubmit="return confirm('Start the next revision of ${esc(d.number)} as a Draft?')"><button type="submit" class="secondary">Start new revision</button></form>`);
    if (actions.length) content += `<div class="row" style="margin-top:16px">${actions.join('')}</div>`;
    if (d.status === 'In Review' && myRev && myRev.status === 'Pending' && !auditor) content += reviewForms(P, errors);
    const canApprove = d.status === 'Reviewed' && d.approver_id === user.id && has(user, 'Approver') && (d.author_id !== user.id || B.H9) && !auditor;
    if (canApprove) content += approveForm(P, errors, today);
  } else if (tab === 'attachments') {
    const canReplace = isAuthor && (isDraft || (B.H8 && d.status === 'In Review'));
    content = `<table><thead><tr><th>File</th><th>Size</th></tr></thead><tbody><tr><td>${esc(d.attach_name || '-')}</td><td>${d.attach_size ? esc(sizeText(d.attach_size)) : '-'}</td></tr></tbody></table>
<p class="hint">Training tool: the file name and size are kept; the file content is not stored.</p>
${canReplace ? `<h2>Replace attachment</h2><form method="post" action="${P}/attachment" data-upload novalidate><input type="file" id="file"><input type="hidden" name="upload_id" value="">${errBox(errors, 'file')}<p class="hint">One PDF file, up to 2 MB.</p><button type="submit">Replace</button></form>${UPLOAD_JS(S)}` : ''}`;
  } else if (tab === 'people') {
    const revRows = d._reviewers.map((r) => `<tr><td>Reviewer</td><td>${esc(nameOf(r.user_id))}</td><td>${esc(r.status)}</td></tr>`).join('');
    content = `<table><thead><tr><th>Role</th><th>Name</th><th>Status</th></tr></thead><tbody>${revRows}${d.approver_id ? `<tr><td>Approver</td><td>${esc(nameOf(d.approver_id))}</td><td>${['Approved', 'Effective', 'Obsolete'].includes(d.status) ? 'Approved' : 'Pending'}</td></tr>` : ''}${!revRows && !d.approver_id ? '<tr><td colspan="3">None assigned</td></tr>' : ''}</tbody></table>`;
    if (isDraft && isAuthor) {
      const active = users.filter((u) => u.status === 'Active');
      const reviewers = active.filter((u) => has(u, 'Reviewer') && u.id !== d.author_id);
      const approvers = active.filter((u) => has(u, 'Approver') && (u.id !== d.author_id || B.H9));
      const cur = d._reviewerIds;
      const sel = (i) => `<select name="reviewer${i}" id="reviewer${i}">${opts(reviewers.map((u) => [u.id, u.full_name]), errors.people ? errors.people[`reviewer${i}`] : cur[i - 1], '(none)')}</select>`;
      content += `<h2>Assign</h2><form method="post" action="${P}/people"><div class="row"><div><label for="reviewer1">Reviewer 1</label>${sel(1)}</div><div><label for="reviewer2">Reviewer 2</label>${sel(2)}</div><div><label for="reviewer3">Reviewer 3</label>${sel(3)}</div></div>
<label for="approver">Approver</label><select name="approver" id="approver">${opts(approvers.map((u) => [u.id, u.full_name]), errors.people ? errors.people.approver : d.approver_id, '(none)')}</select>${errBox(errors, 'assign')}
<div style="margin-top:12px"><button type="submit">Save</button></div></form>`;
    }
  } else if (tab === 'signatures') {
    content = sigs.length ? `<table><thead><tr><th>Full name</th><th>Date and time (IST)</th><th>Meaning</th></tr></thead><tbody>${sigs.map((s) => `<tr><td>${esc(s.full_name)}</td><td>${esc(sigTime(s.at, B))}</td><td>${esc(s.meaning)}</td></tr>`).join('')}</tbody></table>` : '<p>No signatures yet.</p>';
  } else if (tab === 'comments') {
    content = comments.length ? `<table><thead><tr><th>When (IST)</th><th>Who</th><th>Comment</th></tr></thead><tbody>${comments.map((cm) => `<tr><td style="white-space:nowrap">${esc(istMin(cm.at))}</td><td>${esc(cm.full_name)}</td><td>${cm.kind === 'reject' ? '<b>Rejected:</b> ' : ''}${esc(cm.text)}</td></tr>`).join('')}</tbody></table>` : '<p>No comments yet.</p>';
    const canComment = auditor ? B.H14 : (has(user, 'Author') || has(user, 'Reviewer') || has(user, 'Approver'));
    if (canComment) content += `<h2>Add a comment</h2><form method="post" action="${P}/comment" novalidate><textarea name="text" rows="3" style="max-width:600px">${esc(errors.commentValue || '')}</textarea>${errBox(errors, 'comment')}<div style="margin-top:8px"><button type="submit">Add comment</button></div></form>`;
  }
  const body = `<div class="row" style="justify-content:space-between"><h1>${esc(d.number)} Rev ${esc(d.revision)}: ${esc(d.title)}</h1>${stPill(d.status)}</div>${flash(url)}${notice || ''}${errors.action ? `<div class="msg bad">${esc(errors.action)}</div>` : ''}
<div class="tabs">${tabs.map(([k, t]) => `<a href="${P}?tab=${k}" class="${k === tab ? 'on' : ''}">${t}</a>`).join('')}</div>
<div class="card ${d.status === 'Obsolete' ? 'wm' : ''}">${content}</div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: `${d.number} Rev ${d.revision}`, body, nav: 'documents' }));
}
const meaningSelect = (val) => `<select name="meaning" id="meaning">${opts(['Reviewed', 'Approved'], val, 'Select meaning')}</select>`;
function reviewForms(P, errors) {
  return `<div class="card" style="margin-top:16px;background:#f8fafc"><h2 style="margin-top:0">Your review</h2>
<form method="post" action="${P}/review" autocomplete="off"><p><b>Sign as Reviewed</b> (electronic signature)</p><label for="sig_password">Password</label><input type="password" id="sig_password" name="password">
<label for="meaning">Meaning</label>${meaningSelect('')}${errBox(errors, 'review')}<div style="margin-top:12px"><button type="submit">Sign</button></div></form><hr>
<form method="post" action="${P}/reject" novalidate><p><b>Reject</b> (returns the document to Draft)</p><label for="comment">Comment</label><textarea id="comment" name="comment" rows="3" style="max-width:600px">${esc(errors.rejectValue || '')}</textarea>${errBox(errors, 'reject')}
<div style="margin-top:12px"><button type="submit" class="danger">Reject</button></div></form></div>`;
}
function approveForm(P, errors, today) {
  return `<div class="card" style="margin-top:16px;background:#f8fafc"><h2 style="margin-top:0">Approve</h2><form method="post" action="${P}/approve" autocomplete="off" novalidate>
<label for="effective_date">Effective date</label><input type="date" id="effective_date" name="effective_date" value="${esc(errors.effValue || today)}">${errBox(errors, 'eff')}
<label for="sig_password">Password</label><input type="password" id="sig_password" name="password"><label for="meaning">Meaning</label>${meaningSelect('')}${errBox(errors, 'approve')}
<div style="margin-top:12px"><button type="submit">Sign and approve</button></div></form></div>`;
}

// DC-07: only Draft can change
async function readOnly(ctx, doc, what, tab = 'details') {
  await ctx.L('action', `${what}: refused (not Draft)`, ctx.body, 'Only Draft documents can be changed.');
  return docView(ctx, doc, { tab, action: 'Only Draft documents can be changed.' });
}
const isAuthorOf = (ctx, doc) => doc.author_id === ctx.user.id && has(ctx.user, 'Author');

async function docEdit(ctx, doc) {
  const { body, ws, user, B, S } = ctx;
  if (!isAuthorOf(ctx, doc)) return denied(ctx, `Edit ${doc.number}`);
  if (doc.status !== 'Draft') return readOnly(ctx, doc, `Edit ${doc.number}`);
  const title = String(body.title ?? '').trim();
  if (title.length < 5 || title.length > 120) {
    await ctx.L('action', `Edit ${doc.number}: rejected`, body, 'Title must be 5 to 120 characters.');
    return docView(ctx, doc, { title: title ? 'Title must be 5 to 120 characters.' : 'Title is required.', titleValue: body.title });
  }
  if (title !== doc.title) {
    await q(`UPDATE dc_docs SET title = $1, updated_at = $2 WHERE id = $3`, [title, nowIso(), doc.id]);
    await audit(ws.id, user.username, 'Document edited', doc, 'Title', B.H15 ? '' : doc.title, title);
  }
  await ctx.L('action', `Edited ${doc.number} Rev ${doc.revision}`, { old_title: doc.title, title }, 'Changes saved');
  return redirect(ctx.res, `${S}/documents/${doc.id}?m=saved`);
}

async function docAttach(ctx, doc) {
  const { body, ws, user, B, S } = ctx;
  if (!isAuthorOf(ctx, doc)) return denied(ctx, `Replace attachment ${doc.number}`);
  if (!(doc.status === 'Draft' || (B.H8 && doc.status === 'In Review'))) return readOnly(ctx, doc, `Replace attachment ${doc.number}`, 'attachments');
  const upc = await checkUpload(ctx, body.upload_id);
  if (upc.error) {
    await ctx.L('action', `Replace attachment ${doc.number}: rejected`, { file: upc.up ? `${upc.up.name} ${upc.up.size} bytes` : '' }, upc.error);
    return docView(ctx, doc, { tab: 'attachments', file: upc.error });
  }
  await q(`UPDATE dc_docs SET attach_name = $1, attach_size = $2, updated_at = $3 WHERE id = $4`, [upc.up.name, Number(upc.up.size), nowIso(), doc.id]);
  await audit(ws.id, user.username, 'Attachment replaced', doc, 'Attachment', `${doc.attach_name || ''}`, upc.up.name);
  await ctx.L('action', `Replaced attachment of ${doc.number} Rev ${doc.revision}`, { old: doc.attach_name, new: upc.up.name, size: upc.up.size, status: doc.status }, 'Attachment replaced');
  return redirect(ctx.res, `${S}/documents/${doc.id}?tab=attachments&m=attached`);
}

async function docPeople(ctx, doc) {
  const { body, ws, user, B, S } = ctx;
  if (!isAuthorOf(ctx, doc)) return denied(ctx, `Assign people ${doc.number}`);
  if (doc.status !== 'Draft') return readOnly(ctx, doc, `Assign people ${doc.number}`, 'people');
  const users = await q(`SELECT * FROM dc_users WHERE ws = $1`, [ws.id]);
  const picked = [body.reviewer1, body.reviewer2, body.reviewer3].filter(Boolean);
  const approver = body.approver || null;
  const fail = async (m) => {
    await ctx.L('action', `Assign people ${doc.number}: rejected`, body, m);
    return docView(ctx, doc, { tab: 'people', assign: m, people: body });
  };
  if (new Set(picked).size !== picked.length) return fail('The same Reviewer is chosen twice.');
  for (const p of picked) {
    const u = users.find((x) => x.id === p);
    if (!u || !has(u, 'Reviewer') || u.status !== 'Active') return fail('Choose a Reviewer from the list.');
    if (u.id === doc.author_id) return fail('The Author cannot review their own document.');
  }
  if (approver) {
    const u = users.find((x) => x.id === approver);
    if (!u || !has(u, 'Approver') || u.status !== 'Active') return fail('Choose an Approver from the list.');
    if (u.id === doc.author_id && !B.H9) return fail('The Author cannot approve their own document.');
    if (picked.includes(approver)) return fail('The Reviewer and Approver of a document must be different people.');
  }
  const nameOf = (id) => users.find((u) => u.id === id)?.full_name || '';
  const oldRev = doc._reviewerIds;
  await q(`DELETE FROM dc_reviewers WHERE ws = $1 AND doc_id = $2`, [ws.id, doc.id]);
  for (const p of picked) await q(`INSERT INTO dc_reviewers (id, ws, doc_id, user_id, status, at) VALUES ($1,$2,$3,$4,'Pending',NULL)`, [uid(), ws.id, doc.id, p]);
  await q(`UPDATE dc_docs SET approver_id = $1, updated_at = $2 WHERE id = $3`, [approver, nowIso(), doc.id]);
  const label = `${doc.number} Rev ${doc.revision} ${doc.title}`;
  if (oldRev.join(',') !== picked.join(',')) await audit(ws.id, user.username, 'Reviewers changed', doc, 'Reviewers', oldRev.map(nameOf).join(', '), picked.map(nameOf).join(', '));
  if ((doc.approver_id || null) !== approver) await audit(ws.id, user.username, 'Approver changed', doc, 'Approver', nameOf(doc.approver_id), nameOf(approver));
  for (const p of picked) if (!oldRev.includes(p)) await notify(ws.id, p, doc, `You are assigned as Reviewer for ${label}.`);
  if (approver && approver !== doc.approver_id) await notify(ws.id, approver, doc, `You are assigned as Approver for ${label}.`);
  await ctx.L('action', `Assigned people on ${doc.number} Rev ${doc.revision}`, { reviewers: picked.map(nameOf), approver: nameOf(approver) }, 'saved');
  return redirect(ctx.res, `${S}/documents/${doc.id}?tab=people&m=people`);
}

async function docSubmit(ctx, doc) {
  const { ws, user, B, S } = ctx;
  if (!isAuthorOf(ctx, doc)) return denied(ctx, `Submit ${doc.number}`);
  if (doc.status !== 'Draft') return readOnly(ctx, doc, `Submit ${doc.number}`);
  let err = null;
  if (!doc._reviewerIds.length && !B.H6) err = 'Assign at least 1 Reviewer before submitting.';
  else if (!doc.approver_id) err = 'Assign an Approver before submitting.';
  if (err) {
    await ctx.L('action', `Submit ${doc.number}: rejected`, {}, err);
    return docView(ctx, doc, { action: err });
  }
  await q(`UPDATE dc_reviewers SET status = 'Pending', at = NULL WHERE ws = $1 AND doc_id = $2`, [ws.id, doc.id]);
  await setStatus(ws.id, doc, 'In Review', user.username);
  await ctx.L('action', `Submitted ${doc.number} Rev ${doc.revision} for review`, { reviewers: doc._reviewerIds.length }, 'In Review');
  return redirect(ctx.res, `${S}/documents/${doc.id}?m=submitted`);
}

// e-signature check (DC-10, DC-11). Returns null when OK, or the error / a response when signed out.
async function checkSignature(ctx, doc, wanted, errKey) {
  const { body, ws, user, S } = ctx;
  const meaning = body.meaning || '';
  if (!meaning) return { errors: { [errKey]: 'Select the meaning of your signature.' } };
  if (meaning !== wanted) return { errors: { [errKey]: `The meaning for this step is ${wanted}.` } };
  if (!checkPassword(body.password || '', user.password_hash)) {
    const n = Number(user.sig_failed) + 1;
    await audit(ws.id, user.username, 'Signature failed', doc, 'Meaning', '', wanted);
    if (n >= 3) {
      await q(`UPDATE dc_users SET sig_failed = 0 WHERE id = $1`, [user.id]);
      await q(`DELETE FROM dc_sess WHERE ws = $1 AND user_id = $2`, [ws.id, user.id]);
      await ctx.L('action', `Signature failed 3 times on ${doc.number}: signed out`, body, 'signed out');
      redirect(ctx.res, `${S}/signin?m=sigout`, { 'Set-Cookie': cookie(COOKIE, '', 0) });
      return { done: true };
    }
    await q(`UPDATE dc_users SET sig_failed = $1 WHERE id = $2`, [n, user.id]);
    return { errors: { [errKey]: 'Signature failed: incorrect password' }, wrongPassword: true };
  }
  await q(`UPDATE dc_users SET sig_failed = 0 WHERE id = $1`, [user.id]);
  return null;
}
async function addSig(ctx, doc, meaning) {
  await q(`INSERT INTO dc_sigs (id, ws, doc_id, user_id, full_name, meaning, at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [uid(), ctx.ws.id, doc.id, ctx.user.id, ctx.user.full_name, meaning, nowIso()]);
  await audit(ctx.ws.id, ctx.user.username, 'Signature', doc, 'Meaning', '', meaning);
}

async function docReview(ctx, doc) {
  const { ws, user, B, S } = ctx;
  const mine = doc._reviewers.find((r) => r.user_id === user.id);
  if (has(user, 'Auditor') || !mine) return denied(ctx, `Review ${doc.number}`);
  if (doc.status !== 'In Review' || mine.status !== 'Pending') return docView(ctx, doc, { action: 'This document is not waiting for your review.' });
  const chk = await checkSignature(ctx, doc, 'Reviewed', 'review');
  if (chk?.done) return;
  if (chk) {
    await ctx.L('action', `Review ${doc.number}: rejected`, ctx.body, chk.errors.review);
    return docView(ctx, doc, chk.errors);
  }
  await q(`UPDATE dc_reviewers SET status = 'Reviewed', at = $1 WHERE id = $2`, [nowIso(), mine.id]);
  await addSig(ctx, doc, 'Reviewed');
  const all = await q(`SELECT * FROM dc_reviewers WHERE ws = $1 AND doc_id = $2`, [ws.id, doc.id]);
  const allDone = all.length > 0 && all.every((r) => r.status === 'Reviewed');
  if (allDone && !(B.R1 && all.length >= 2)) await setStatus(ws.id, doc, 'Reviewed', 'System');
  await ctx.L('action', `Signed ${doc.number} Rev ${doc.revision} as Reviewed`, { reviewers: all.length, all_done: allDone }, doc.status);
  return redirect(ctx.res, `${S}/documents/${doc.id}?m=reviewed`);
}

async function docReject(ctx, doc) {
  const { ws, user, body, B, S } = ctx;
  const mine = doc._reviewers.find((r) => r.user_id === user.id);
  if (has(user, 'Auditor') || !mine) return denied(ctx, `Reject ${doc.number}`);
  if (doc.status !== 'In Review' || mine.status !== 'Pending') return docView(ctx, doc, { action: 'This document is not waiting for your review.' });
  const text = String(body.comment ?? '').trim();
  if (text.length < (B.H7 ? 5 : 10)) {
    const m = text ? 'Comment must be at least 10 characters.' : 'A comment is required to reject.';
    await ctx.L('action', `Reject ${doc.number}: rejected`, body, m);
    return docView(ctx, doc, { reject: m, rejectValue: body.comment });
  }
  await q(`INSERT INTO dc_comments (id, ws, doc_id, user_id, full_name, text, kind, at) VALUES ($1,$2,$3,$4,$5,$6,'reject',$7)`, [uid(), ws.id, doc.id, user.id, user.full_name, text, nowIso()]);
  await q(`UPDATE dc_reviewers SET status = 'Pending', at = NULL WHERE ws = $1 AND doc_id = $2`, [ws.id, doc.id]);
  await audit(ws.id, user.username, 'Rejected in review', doc, 'Comment', '', text);
  await setStatus(ws.id, doc, 'Draft', user.username);
  await ctx.L('action', `Rejected ${doc.number} Rev ${doc.revision}`, { comment: text }, 'Draft');
  return redirect(ctx.res, `${S}/documents/${doc.id}?m=rejected`);
}

async function docApprove(ctx, doc) {
  const { ws, user, body, B, S, today } = ctx;
  const ok = doc.approver_id === user.id && has(user, 'Approver') && !has(user, 'Auditor') && (doc.author_id !== user.id || B.H9);
  if (!ok) {
    if (doc.author_id === user.id && doc.approver_id === user.id) {
      await ctx.L('action', `Approve ${doc.number}: refused (own document)`, body, 'The Author cannot approve their own document.');
      return docView(ctx, doc, { action: 'The Author cannot approve their own document.' });
    }
    return denied(ctx, `Approve ${doc.number}`);
  }
  if (doc.status !== 'Reviewed') return docView(ctx, doc, { action: 'Only Reviewed documents can be approved.' });
  const eff = String(body.effective_date || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eff)) return docView(ctx, doc, { eff: 'Effective date is required.', effValue: eff });
  if (eff < today) return docView(ctx, doc, { eff: 'Effective date cannot be in the past.', effValue: eff });
  const chk = await checkSignature(ctx, doc, 'Approved', 'approve');
  if (chk?.done) return;
  const apply = async () => {
    await q(`UPDATE dc_docs SET effective_date = $1 WHERE id = $2`, [eff, doc.id]);
    await addSig(ctx, doc, 'Approved');
    await setStatus(ws.id, doc, 'Approved', user.username);
    await audit(ws.id, user.username, 'Effective date set', doc, 'Effective date', '', fmtDate(eff));
  };
  if (chk) {
    await ctx.L('action', `Approve ${doc.number}: rejected`, body, chk.errors.approve);
    if (chk.wrongPassword && B.H11) {
      const before = { ...doc, _reviewers: doc._reviewers, _reviewerIds: doc._reviewerIds };
      const view = docView(ctx, doc, { ...chk.errors, effValue: eff }, '', before);
      await apply();
      await ctx.L('action', `Approve ${doc.number}: saved despite wrong signature password (H11)`, {}, 'Approved');
      return view;
    }
    return docView(ctx, doc, { ...chk.errors, effValue: eff });
  }
  await apply();
  await ctx.L('action', `Approved ${doc.number} Rev ${doc.revision}`, { effective_date: eff }, 'Approved');
  return redirect(ctx.res, `${S}/documents/${doc.id}?m=approved`);
}

async function docRevise(ctx, doc) {
  const { ws, user, B, S } = ctx;
  if (!has(user, 'Author') || has(user, 'Auditor')) return denied(ctx, `Start revision ${doc.number}`);
  if (doc.status !== 'Effective') return docView(ctx, doc, { action: 'A new revision can only be started from an Effective document.' });
  const fam = await q(`SELECT * FROM dc_docs WHERE ws = $1 AND number = $2`, [ws.id, doc.number]);
  if (fam.some((f) => ['Draft', 'In Review', 'Reviewed', 'Approved'].includes(f.status))) return docView(ctx, doc, { action: 'A new revision of this document is already in progress.' });
  const latest = fam.map((f) => f.revision).sort((x, y) => REVS_BUG.indexOf(x) - REVS_BUG.indexOf(y)).pop();
  const next = nextRevision(latest, B);
  if (!next) return docView(ctx, doc, { action: 'Revision Z is the last revision. No more revisions are possible.' });
  const id = uid();
  await q(`INSERT INTO dc_docs (id, ws, number, type, title, revision, status, author_id, approver_id, effective_date, attach_name, attach_size, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,'Draft',$7,NULL,NULL,$8,$9,$10,$10)`,
    [id, ws.id, doc.number, doc.type, doc.title, next, user.id, doc.attach_name, doc.attach_size, nowIso()]);
  await audit(ws.id, user.username, 'New revision started', { id, number: doc.number, revision: next }, 'Revision', doc.revision, next);
  await ctx.L('action', `Started revision ${next} of ${doc.number}`, { from: doc.revision, to: next }, 'Draft');
  return redirect(ctx.res, `${S}/documents/${id}?m=revised`);
}

async function docComment(ctx, doc) {
  const { ws, user, body, B, S } = ctx;
  const auditor = has(user, 'Auditor');
  const allowed = auditor ? B.H14 : (has(user, 'Author') || has(user, 'Reviewer') || has(user, 'Approver'));
  if (!allowed) return denied(ctx, `Add comment ${doc.number}`);
  const text = String(body.text ?? '').trim();
  if (!text) return docView(ctx, doc, { tab: 'comments', comment: 'Comment is required.' });
  if (text.length > 1000) return docView(ctx, doc, { tab: 'comments', comment: 'Comment can be up to 1000 characters.', commentValue: text });
  await q(`INSERT INTO dc_comments (id, ws, doc_id, user_id, full_name, text, kind, at) VALUES ($1,$2,$3,$4,$5,$6,'comment',$7)`, [uid(), ws.id, doc.id, user.id, user.full_name, text, nowIso()]);
  await ctx.L('action', `Commented on ${doc.number} Rev ${doc.revision}`, { text, auditor }, 'Comment added');
  return redirect(ctx.res, `${S}/documents/${doc.id}?tab=comments&m=commented`);
}

// ---------- PDF view (DC-13, DC-20) ----------
function pdfText(s) {
  return String(s ?? '').replace(/[^\x20-\x7E]/g, '-').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}
function makePdf(pages, watermark) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('PAGES');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const kids = [];
  for (const lines of pages) {
    let cs = '';
    if (watermark) cs += `q 0.85 0.3 0.3 rg BT /F2 96 Tf 0.766 0.643 -0.643 0.766 120 220 Tm (${pdfText(watermark)}) Tj ET Q\n`;
    for (const l of lines) cs += `BT /${l.bold ? 'F2' : 'F1'} ${l.size || 11} Tf ${l.x || 56} ${l.y} Td (${pdfText(l.text)}) Tj ET\n`;
    const c = add(`<< /Length ${Buffer.byteLength(cs)} >>\nstream\n${cs}endstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(Buffer.byteLength(out)); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
async function pdfView(ctx, doc) {
  const { ws, B, res } = ctx;
  if (!['Approved', 'Effective', 'Obsolete'].includes(doc.status)) return docView(ctx, doc, { action: 'The PDF view is available once a document is Approved.' });
  const users = await q(`SELECT id, full_name FROM dc_users WHERE ws = $1`, [ws.id]);
  const author = users.find((u) => u.id === doc.author_id)?.full_name || '';
  const sigs = (await q(`SELECT * FROM dc_sigs WHERE ws = $1 AND doc_id = $2`, [ws.id, doc.id])).sort((x, y) => x.at.localeCompare(y.at));
  const head = (y) => [{ text: 'Doc Control - TRAINING copy', size: 9, y }];
  const p1 = [...head(810), { text: `${doc.number} Rev ${doc.revision}`, bold: true, size: 20, y: 760 }, { text: doc.title, size: 14, y: 735 },
    { text: `Type: ${doc.type}`, y: 700 }, { text: `Status: ${doc.status}`, y: 684 }, { text: `Author: ${author}`, y: 668 }, { text: `Effective date: ${fmtDate(doc.effective_date)}`, y: 652 },
    { text: `Attachment: ${doc.attach_name || '-'}`, y: 636 }, { text: 'Training tool: the content of the attached file is not stored. This page stands in for it.', size: 9, y: 600 }];
  const p2 = [...head(810), { text: 'Signature page', bold: true, size: 16, y: 770 }, { text: 'Full name', bold: true, y: 740 }, { text: 'Date and time (IST)', bold: true, x: 250, y: 740 }];
  if (!B.H18) p2.push({ text: 'Meaning', bold: true, x: 430, y: 740 });
  sigs.forEach((s, i) => {
    const y = 720 - i * 18;
    p2.push({ text: s.full_name, y }, { text: sigTime(s.at, B), x: 250, y });
    if (!B.H18) p2.push({ text: s.meaning, x: 430, y });
  });
  if (!sigs.length) p2.push({ text: 'No signatures.', y: 720 });
  const pdf = makePdf([p1, p2], doc.status === 'Obsolete' ? 'OBSOLETE' : '');
  await ctx.L('action', `Opened PDF view of ${doc.number} Rev ${doc.revision}`, { signatures: sigs.length }, 'ok');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${doc.number}-Rev${doc.revision}.pdf"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.end(pdf);
}

// ---------- sample files for upload tests ----------
const SAMPLES = {
  'small.pdf': 150 * 1024,
  'exactly-2MB.pdf': 2 * MB,
  'just-over-2MB.pdf': 2 * MB + 1024,
  'exactly-3MB.pdf': 3 * MB,
  'just-over-3MB.pdf': 3 * MB + 1024,
};
const sampleCache = {};
function samplePdf(size) {
  if (sampleCache[size]) return sampleCache[size];
  const base = makePdf([[{ text: 'Sample PDF for Doc Control upload tests (TRAINING)', bold: true, size: 14, y: 780 }, { text: `File size: ${size.toLocaleString('en-IN')} bytes`, y: 750 }]]);
  const pad = size - base.length;
  const buf = Buffer.alloc(size, 0x20);
  base.copy(buf, 0);
  if (pad > 2) { buf[base.length] = 0x25; buf[size - 1] = 0x0a; } // padding is a PDF comment after %%EOF
  sampleCache[size] = buf;
  return buf;
}
async function sampleFile(ctx, name) {
  const { res } = ctx;
  let buf;
  let type = 'application/pdf';
  if (SAMPLES[name]) buf = samplePdf(SAMPLES[name]);
  else if (name === 'not-a-pdf.txt') { buf = Buffer.from('This is a plain text file, not a PDF. TRAINING.\n'); type = 'text/plain'; }
  else if (name === 'text-renamed.pdf') { buf = Buffer.from('This is a text file with a .pdf name. TRAINING.\n'); }
  else return notFound(ctx);
  await ctx.L('action', `Downloaded sample file ${name}`, {}, `${buf.length} bytes`);
  res.statusCode = 200;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.end(buf);
}

// ---------- audit trail (DC-15, DC-16) ----------
async function auditRows(ctx, forCsv) {
  const { ws, url, B } = ctx;
  const from = url.searchParams.get('from') || '';
  const to = url.searchParams.get('to') || '';
  const doc = url.searchParams.get('doc') || '';
  let rows = await q(`SELECT * FROM dc_audit WHERE ws = $1`, [ws.id]);
  if (from) rows = rows.filter((r) => r.at >= istToIso(from, '00:00'));
  if (to) {
    const end = forCsv && B.H16 ? istToIso(to, '00:00') : new Date(Date.parse(istToIso(to, '00:00')) + DAY).toISOString();
    rows = rows.filter((r) => r.at < end);
  }
  if (doc) rows = rows.filter((r) => (r.doc || '').startsWith(`${doc} `));
  rows.sort((x, y) => y.at.localeCompare(x.at));
  return { rows, from, to, doc };
}
async function auditPage(ctx) {
  const { ws, S } = ctx;
  const { rows, from, to, doc } = await auditRows(ctx, false);
  const numbers = [...new Set((await q(`SELECT number FROM dc_docs WHERE ws = $1`, [ws.id])).map((r) => r.number))].sort();
  const qs = new URLSearchParams({ from, to, doc }).toString();
  await ctx.L('page', 'Viewed Audit trail', { from, to, doc }, `${rows.length} rows`);
  const body = `<h1>Audit trail</h1><form method="get" class="card"><div class="row"><div><label for="from">From date</label><input type="date" id="from" name="from" value="${esc(from)}"></div><div><label for="to">To date</label><input type="date" id="to" name="to" value="${esc(to)}"></div>
<div><label for="doc">Document</label><select id="doc" name="doc">${opts(numbers, doc, 'All documents')}</select></div><div style="align-self:flex-end"><button type="submit">Filter</button> <a class="btn secondary" href="${S}/audit/csv?${esc(qs)}">Download CSV</a></div></div>
<p class="hint">${rows.length} rows. Both dates are included. The audit trail cannot be edited or deleted.</p></form>
<table><thead><tr><th>Date and time (IST)</th><th>User</th><th>Action</th><th>Document</th><th>Field</th><th>Old value</th><th>New value</th></tr></thead><tbody>
${rows.map((r) => `<tr><td style="white-space:nowrap">${esc(istSecond(r.at))}</td><td>${esc(r.actor)}</td><td>${esc(r.action)}</td><td>${esc(r.doc)}</td><td>${esc(r.field)}</td><td>${esc(r.old_value)}</td><td>${esc(r.new_value)}</td></tr>`).join('')}</tbody></table>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Audit trail', body, nav: 'audit' }));
}
async function auditCsv(ctx) {
  const { rows, from, to, doc } = await auditRows(ctx, true);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Date and time (IST)', 'User', 'Action', 'Document', 'Field', 'Old value', 'New value'].map(cell).join(',')];
  for (const r of rows) lines.push([istSecond(r.at), r.actor, r.action, r.doc, r.field, r.old_value, r.new_value].map(cell).join(','));
  await ctx.L('action', 'Downloaded Audit trail CSV', { from, to, doc }, `${rows.length} rows`);
  const res = ctx.res;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="audit-trail-${istDate()}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.end('\uFEFF' + lines.join('\r\n'));
}

// ---------- notifications (DC-18) ----------
async function notifications(ctx) {
  const { ws, user, S } = ctx;
  const rows = (await q(`SELECT * FROM dc_notifs WHERE ws = $1 AND user_id = $2`, [ws.id, user.id])).sort((x, y) => y.at.localeCompare(x.at));
  await q(`UPDATE dc_notifs SET seen = 1 WHERE ws = $1 AND user_id = $2`, [ws.id, user.id]);
  await ctx.L('page', 'Viewed Notifications', { unread: ctx.unread }, `${rows.length} notifications`);
  const body = `<h1>Notifications</h1>${rows.length ? `<table><thead><tr><th>When (IST)</th><th>Message</th></tr></thead><tbody>${rows.map((n) => `<tr><td style="white-space:nowrap">${esc(istMin(n.at))}${Number(n.seen) ? '' : ' <span class="pill">New</span>'}</td><td>${n.doc_id ? `<a href="${S}/documents/${esc(n.doc_id)}">${esc(n.text)}</a>` : esc(n.text)}</td></tr>`).join('')}</tbody></table>` : '<div class="card">No notifications.</div>'}`;
  return send(ctx.res, 200, shell({ ...ctx, unread: 0, title: 'Notifications', body }));
}

// ---------- my account: change password (DC-01) ----------
async function accountGet(ctx, errors, okMsg) {
  const { S, user } = ctx;
  if (!Object.keys(errors).length && !okMsg) await ctx.L('page', 'Viewed My account', {}, 'ok');
  const body = `<h1>My account</h1>${flash(ctx.url)}${okMsg || ''}<div class="card"><dl class="kv"><dt>Full name</dt><dd>${esc(user.full_name)}</dd><dt>Username</dt><dd>${esc(user.username)}</dd><dt>Roles</dt><dd>${esc(rolesOf(user).join(', '))}</dd></dl></div>
<div class="card"><h2 style="margin-top:0">Change password</h2><form method="post" action="${S}/account" autocomplete="off" novalidate>
<label for="current">Current password</label><input type="password" id="current" name="current_password">${errBox(errors, 'current')}
<label for="new">New password</label><input type="password" id="new" name="new_password">${errBox(errors, 'new')}
<label for="confirm">Confirm new password</label><input type="password" id="confirm" name="confirm_password">${errBox(errors, 'confirm')}
<p class="hint">12 to 64 characters with at least 1 capital letter, 1 small letter, 1 digit and 1 symbol.</p><button type="submit">Change password</button></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'My account', body }));
}
async function accountPost(ctx) {
  const { body, user, ws, B, S } = ctx;
  const errors = {};
  if (!checkPassword(body.current_password || '', user.password_hash)) errors.current = 'Current password is incorrect.';
  const rule = checkPasswordRules(body.new_password, B);
  if (rule) errors.new = rule;
  else if (body.new_password !== body.confirm_password) errors.confirm = 'New passwords do not match.';
  else {
    const hist = JSON.parse(user.pw_history || '[]').slice(0, B.H2 ? 2 : 3);
    if (hist.some((h) => checkPassword(body.new_password, h))) errors.new = 'You cannot reuse any of your last 3 passwords.';
  }
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Change password: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return accountGet(ctx, errors);
  }
  const h = hashPassword(body.new_password);
  const hist = [h, ...JSON.parse(user.pw_history || '[]')].slice(0, 3);
  await q(`UPDATE dc_users SET password_hash = $1, pw_history = $2 WHERE id = $3`, [h, JSON.stringify(hist), user.id]);
  await audit(ws.id, user.username, 'Password changed', null, 'Password', '', '(changed)');
  await ctx.L('action', 'Changed own password', {}, 'Password changed.');
  return redirect(ctx.res, `${S}/account?m=pwchanged`);
}

// ---------- users (Admin, DC-04) ----------
async function usersList(ctx, notice) {
  const { ws, user, S, url } = ctx;
  const users = (await q(`SELECT * FROM dc_users WHERE ws = $1`, [ws.id])).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.username.localeCompare(y.username));
  if (!notice) await ctx.L('page', 'Viewed Users', { shown: users.length }, 'ok');
  const roleForm = (u) => `<form method="post" action="${S}/users/${esc(u.id)}/roles" style="margin:0">${ROLES.map((r) => `<label style="display:inline;font-weight:400;margin-right:6px"><input type="checkbox" name="role_${r}" value="1" ${has(u, r) ? 'checked' : ''}> ${r}</label>`).join('')}<button class="small secondary" type="submit">Save roles</button></form>`;
  const body = `<div class="row" style="justify-content:space-between"><h1>Users</h1><a class="btn" href="${S}/users/new">Create user</a></div>${flash(url)}${notice || ''}
<table><thead><tr><th>Full name</th><th>Username</th><th>Roles</th><th>Status</th><th>Locked</th><th></th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${roleForm(u)}</td><td>${esc(u.status)}</td><td>${Number(u.locked) ? 'Yes' : 'No'}</td><td style="white-space:nowrap">
${u.status === 'Active' && u.id !== user.id ? `<form method="post" action="${S}/users/${esc(u.id)}/deactivate" style="display:inline" onsubmit="return confirm('Deactivate ${esc(u.full_name)}?')"><button class="small danger" type="submit">Deactivate</button></form>` : ''}
${Number(u.locked) ? `<form method="post" action="${S}/users/${esc(u.id)}/unlock" style="display:inline"><button class="small" type="submit">Unlock</button></form>` : ''}</td></tr>`).join('')}</tbody></table>
<p class="hint">Users cannot be deleted. Deactivate a user instead; their records stay readable.</p>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Users', body, nav: 'users' }));
}
async function userForm(ctx, v, errors) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed Create user form', {}, 'ok');
  const { S } = ctx;
  const body = `<h1>Create user</h1><div class="card"><form method="post" action="${S}/users/new" autocomplete="off" novalidate>
<label for="full_name">Full name</label><input type="text" id="full_name" name="full_name" value="${esc(v.full_name || '')}">${errBox(errors, 'full_name')}
<label for="username">Username</label><input type="text" id="username" name="username" value="${esc(v.username || '')}">${errBox(errors, 'username')}
<label>Roles</label>${ROLES.map((r) => `<label style="display:inline;font-weight:400;margin-right:10px"><input type="checkbox" name="role_${r}" value="1" ${v[`role_${r}`] ? 'checked' : ''}> ${r}</label>`).join('')}${errBox(errors, 'roles')}
<label for="password">Password</label><input type="password" id="password" name="password">${errBox(errors, 'password')}
<p class="hint">Give this password to the user. 12 to 64 characters with at least 1 capital letter, 1 small letter, 1 digit and 1 symbol.</p>
<div class="row" style="margin-top:12px"><button type="submit">Create user</button><a class="btn secondary" href="${S}/users">Cancel</a></div></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Create user', body, nav: 'users' }));
}
async function userCreate(ctx) {
  const { body, ws, user, B, S } = ctx;
  const errors = {};
  const fullName = String(body.full_name ?? '').trim();
  if (fullName.length < 2 || fullName.length > 60) errors.full_name = 'Full name must be 2 to 60 characters.';
  const username = String(body.username ?? '').trim();
  if (!/^[a-z0-9.]{4,20}$/.test(username)) errors.username = 'Username must be 4 to 20 characters: small letters, digits or dots.';
  else if (await one(`SELECT id FROM dc_users WHERE ws = $1 AND LOWER(username) = LOWER($2)`, [ws.id, username])) errors.username = 'Username already exists.';
  const roles = ROLES.filter((r) => body[`role_${r}`]);
  if (!roles.length) errors.roles = 'Select at least 1 role.';
  const pw = checkPasswordRules(body.password, B);
  if (pw) errors.password = pw;
  if (Object.keys(errors).length) {
    await ctx.L('action', 'Create user: rejected', body, `errors: ${Object.values(errors).join(' | ')}`);
    return userForm(ctx, body, errors);
  }
  const h = hashPassword(body.password);
  await q(`INSERT INTO dc_users (id, ws, full_name, username, roles, status, password_hash, pw_history, failed, locked, sig_failed, created_at, created_by) VALUES ($1,$2,$3,$4,$5,'Active',$6,$7,0,0,0,$8,$9)`,
    [uid(), ws.id, fullName, username, roles.join(','), h, JSON.stringify([h]), nowIso(), user.username]);
  await audit(ws.id, user.username, 'User created', null, 'User', '', `${fullName} (${username}), roles ${roles.join(', ')}`);
  await ctx.L('action', `Created user ${username}`, body, 'User created');
  return redirect(ctx.res, `${S}/users?m=usercreated`);
}
async function userAction(ctx, id, action) {
  const { ws, user, body, S } = ctx;
  const u = await one(`SELECT * FROM dc_users WHERE ws = $1 AND id = $2`, [ws.id, id]);
  if (!u) return redirect(ctx.res, `${S}/users`);
  if (action === 'deactivate') {
    if (u.id === user.id) return usersList(ctx, `<div class="msg bad">You cannot deactivate your own account.</div>`);
    await q(`UPDATE dc_users SET status = 'Inactive' WHERE id = $1`, [u.id]);
    await q(`DELETE FROM dc_sess WHERE ws = $1 AND user_id = $2`, [ws.id, u.id]);
    await audit(ws.id, user.username, 'User deactivated', null, 'Status', 'Active', `Inactive (${u.username})`);
    await ctx.L('action', `Deactivated user ${u.username}`, {}, 'User deactivated');
    return redirect(ctx.res, `${S}/users?m=deactivated`);
  }
  if (action === 'unlock') {
    await q(`UPDATE dc_users SET locked = 0, failed = 0 WHERE id = $1`, [u.id]);
    await audit(ws.id, user.username, 'User unlocked', null, 'Locked', 'Yes', `No (${u.username})`);
    await ctx.L('action', `Unlocked user ${u.username}`, {}, 'User unlocked');
    return redirect(ctx.res, `${S}/users?m=unlocked`);
  }
  if (action === 'roles') {
    const roles = ROLES.filter((r) => body[`role_${r}`]);
    if (!roles.length) return usersList(ctx, `<div class="msg bad">Select at least 1 role for ${esc(u.full_name)}.</div>`);
    if (u.id === user.id && !roles.includes('Admin')) return usersList(ctx, `<div class="msg bad">You cannot remove your own Admin role.</div>`);
    const before = rolesOf(u).join(', ');
    const after = roles.join(', ');
    if (before !== after) {
      await q(`UPDATE dc_users SET roles = $1 WHERE id = $2`, [roles.join(','), u.id]);
      await audit(ws.id, user.username, 'Roles changed', null, `Roles (${u.username})`, before, after);
    }
    await ctx.L('action', `Saved roles for ${u.username}`, { before, after }, 'Roles saved');
    return redirect(ctx.res, `${S}/users?m=roles`);
  }
  return notFound(ctx);
}

// ---------- settings (DC-03) ----------
async function settingsGet(ctx, errors, val) {
  if (!Object.keys(errors).length) await ctx.L('page', 'Viewed Settings', {}, 'ok');
  const body = `<h1>Settings</h1>${flash(ctx.url)}<div class="card"><form method="post" action="${ctx.S}/settings" novalidate>
<label for="timeout">Session timeout (minutes of no activity)</label><input type="text" id="timeout" name="timeout" value="${esc(val ?? ctx.st.timeout_min)}">${errBox(errors, 'timeout')}
<p class="hint">2 to 60 minutes. Default 15.</p><button type="submit">Save</button></form></div>`;
  return send(ctx.res, Object.keys(errors).length ? 422 : 200, shell({ ...ctx, title: 'Settings', body, nav: 'settings' }));
}
async function settingsPost(ctx) {
  const { body, ws, user, st, S } = ctx;
  const raw = String(body.timeout ?? '').trim();
  const n = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
  if (!(n >= 2 && n <= 60)) {
    await ctx.L('action', 'Save settings: rejected', body, 'Session timeout must be a whole number from 2 to 60.');
    return settingsGet(ctx, { timeout: 'Session timeout must be a whole number from 2 to 60.' }, raw);
  }
  await q(`UPDATE dc_settings SET timeout_min = $1 WHERE ws = $2`, [n, ws.id]);
  if (n !== st.timeout_min) await audit(ws.id, user.username, 'Setting changed', null, 'Session timeout (minutes)', String(st.timeout_min), String(n));
  await ctx.L('action', `Set session timeout to ${n} minutes`, body, 'Settings saved');
  return redirect(ctx.res, `${S}/settings?m=settings`);
}

// ---------- help ----------
async function helpPage(ctx) {
  await ctx.L('page', 'Viewed Help', {}, 'ok');
  const S = ctx.S;
  const body = `<h1>Help</h1><div class="card"><h2 style="margin-top:0">Roles</h2><table><thead><tr><th>Role</th><th>Can do</th></tr></thead><tbody>
<tr><td>Admin</td><td>Create, deactivate and unlock users, give roles, set the session timeout. Cannot edit documents.</td></tr>
<tr><td>Author</td><td>Create and edit Draft documents, submit them for review, start a new revision.</td></tr>
<tr><td>Reviewer</td><td>Review assigned documents: Reviewed or Reject with a comment.</td></tr>
<tr><td>Approver</td><td>Approve reviewed documents with an e-signature and set the effective date.</td></tr>
<tr><td>Auditor</td><td>See everything, including the audit trail. Cannot change anything.</td></tr></tbody></table><p class="hint">One person can hold more than one role.</p></div>
<div class="card"><h2 style="margin-top:0">Document status</h2><p>Draft &rarr; In Review &rarr; Reviewed &rarr; Approved &rarr; Effective &rarr; Obsolete. A rejection in review returns the document to Draft.</p>
<p>Before submitting, the Author assigns the Reviewers (up to 3) and the Approver on the "Reviewers and Approver" tab.</p></div>
<div class="card"><h2 style="margin-top:0">Sample files for upload tests</h2><p class="hint">1 MB = 1,048,576 bytes.</p><ul>
${Object.entries(SAMPLES).map(([n, s]) => `<li><a href="${S}/samples/${n}">${n}</a> (${s.toLocaleString('en-IN')} bytes)</li>`).join('')}
<li><a href="${S}/samples/not-a-pdf.txt">not-a-pdf.txt</a> (a text file)</li><li><a href="${S}/samples/text-renamed.pdf">text-renamed.pdf</a> (a text file with a .pdf name)</li></ul></div>`;
  return send(ctx.res, 200, shell({ ...ctx, title: 'Help', body, nav: 'help' }));
}

// ---------- trainer: test data ----------
export async function dataPage(ws) {
  await ensureSeeded(ws.id);
  const st = await settings(ws.id);
  const users = (await q(`SELECT * FROM dc_users WHERE ws = $1`, [ws.id])).sort((x, y) => x.created_at.localeCompare(y.created_at));
  const docs = (await q(`SELECT * FROM dc_docs WHERE ws = $1`, [ws.id])).sort((x, y) => x.number.localeCompare(y.number) || x.revision.localeCompare(y.revision));
  const act = (op, fields, label, cls = 'small') => `<form method="post" style="display:inline"><input type="hidden" name="op" value="${op}">${Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}<button class="${cls}" type="submit">${label}</button></form>`;
  const today = todayFor(st);
  return `
<div class="card"><h2 style="margin-top:0">Test clock (DC-19)</h2><p>Real date: <b>${esc(fmtDate(istDate()))}</b>. Tool date for this workspace: <b>${esc(fmtDate(today))}</b> (${st.clock_days >= 0 ? '+' : ''}${st.clock_days} days).</p>
<p class="hint">Moves "today" for effective dates and "Review due" labels only. Times in signatures and the audit trail stay real.</p>
<form method="post"><input type="hidden" name="op" value="clock"><div class="row"><div><label>Set tool date to</label><input type="date" name="date" value="${esc(today)}"></div><div style="align-self:flex-end"><button type="submit">Set date</button></div></div></form>
<div style="margin-top:8px">${act('clock_reset', {}, 'Back to the real date', 'small secondary')}</div></div>

<div class="card"><h2 style="margin-top:0">Session timeout (DC-03)</h2><p>Now ${st.timeout_min} minutes.</p><form method="post"><input type="hidden" name="op" value="timeout"><div class="row"><input type="number" name="minutes" value="${st.timeout_min}" style="width:100px"><button type="submit" class="small">Set (any value)</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Documents (${docs.length})</h2><p class="hint">Set any status or effective date, for example to make a document Effective exactly 2 years minus 30 days ago.</p>
<table><thead><tr><th>Document</th><th>Status</th><th>Effective date</th><th>Change</th></tr></thead><tbody>
${docs.map((d) => `<tr><td>${esc(d.number)} Rev ${esc(d.revision)}<div class="hint">${esc(d.title)}</div></td><td>${esc(d.status)}</td><td>${esc(fmtDate(d.effective_date))}</td>
<td><form method="post" style="margin:0" class="row"><input type="hidden" name="op" value="set_doc"><input type="hidden" name="id" value="${esc(d.id)}"><select name="status" style="width:130px">${opts(STATUSES, d.status)}</select><input type="date" name="effective_date" value="${esc(d.effective_date || '')}" style="width:160px"><button class="small secondary" type="submit">Save</button></form></td></tr>`).join('')}
</tbody></table></div>

<div class="card"><h2 style="margin-top:0">Add a user with any values</h2><form method="post"><input type="hidden" name="op" value="add_user"><div class="row"><div><label>Full name</label><input type="text" name="full_name"></div><div><label>Username</label><input type="text" name="username"></div><div><label>Password</label><input type="text" name="password"></div>
<div><label>Roles (comma separated)</label><input type="text" name="roles" value="Reviewer"></div><div><label>Status</label><select name="status"><option>Active</option><option>Inactive</option></select></div></div>
<div style="margin-top:12px"><button type="submit">Add user</button></div></form></div>

<div class="card"><h2 style="margin-top:0">Users (${users.length})</h2><table><thead><tr><th>Full name</th><th>Username</th><th>Roles</th><th>Status</th><th>Wrong tries</th><th>Locked</th><th></th></tr></thead><tbody>
${users.map((u) => `<tr><td>${esc(u.full_name)}</td><td>${esc(u.username)}</td><td>${esc(rolesOf(u).join(', '))}</td><td>${esc(u.status)}</td><td>${Number(u.failed)}</td><td>${Number(u.locked) ? 'Yes' : 'No'}</td>
<td style="text-align:right;white-space:nowrap"><form method="post" style="display:inline"><input type="hidden" name="op" value="reset_password"><input type="hidden" name="id" value="${esc(u.id)}"><input type="text" name="password" placeholder="New password" style="width:140px"><button class="small secondary" type="submit">Set</button></form>
${act('toggle_status', { id: u.id }, u.status === 'Active' ? 'Deactivate' : 'Activate', 'small secondary')} ${Number(u.locked) || Number(u.failed) ? act('unlock', { id: u.id }, 'Unlock', 'small secondary') : ''}</td></tr>`).join('')}
</tbody></table><div style="margin-top:12px">${act('signout_all', {}, 'Sign everyone out of this workspace', 'secondary')}</div></div>`;
}

export async function dataAction(ws, body) {
  await ensureSeeded(ws.id);
  const op = body.op;
  if (op === 'clock') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date || '')) return 'Choose a date';
    const days = Math.round((Date.parse(`${body.date}T00:00:00Z`) - Date.parse(`${istDate()}T00:00:00Z`)) / DAY);
    await settings(ws.id);
    await q(`UPDATE dc_settings SET clock_days = $1 WHERE ws = $2`, [days, ws.id]);
    return `Tool date set to ${fmtDate(body.date)} (${days >= 0 ? '+' : ''}${days} days)`;
  }
  if (op === 'clock_reset') { await settings(ws.id); await q(`UPDATE dc_settings SET clock_days = 0 WHERE ws = $1`, [ws.id]); return 'Tool date is the real date again'; }
  if (op === 'timeout') { await settings(ws.id); await q(`UPDATE dc_settings SET timeout_min = $1 WHERE ws = $2`, [parseInt(body.minutes, 10) || 15, ws.id]); return `Session timeout set to ${parseInt(body.minutes, 10) || 15} minutes`; }
  if (op === 'set_doc') {
    const d = await one(`SELECT * FROM dc_docs WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    if (!d) return 'Document not found';
    const status = STATUSES.includes(body.status) ? body.status : d.status;
    await q(`UPDATE dc_docs SET status = $1, effective_date = $2, updated_at = $3 WHERE id = $4`, [status, body.effective_date || null, nowIso(), d.id]);
    return `${d.number} Rev ${d.revision}: ${status}, effective ${body.effective_date || '-'}`;
  }
  if (op === 'add_user') {
    const h = hashPassword(body.password || '');
    const roles = String(body.roles || 'Reviewer').split(',').map((s) => s.trim()).filter((r) => ROLES.includes(r));
    await q(`INSERT INTO dc_users (id, ws, full_name, username, roles, status, password_hash, pw_history, failed, locked, sig_failed, created_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,0,$9,'TRAINER')`,
      [uid(), ws.id, body.full_name || '', body.username || '', (roles.length ? roles : ['Reviewer']).join(','), body.status === 'Inactive' ? 'Inactive' : 'Active', h, JSON.stringify([h]), nowIso()]);
    return `User ${body.username} added`;
  }
  if (op === 'reset_password') {
    if (!body.password) return 'Type a new password first';
    const u = await one(`SELECT * FROM dc_users WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    if (!u) return 'User not found';
    const h = hashPassword(body.password);
    await q(`UPDATE dc_users SET password_hash = $1, pw_history = $2 WHERE id = $3`, [h, JSON.stringify([h, ...JSON.parse(u.pw_history || '[]')].slice(0, 3)), u.id]);
    return `Password set for ${u.username}`;
  }
  if (op === 'toggle_status') {
    const u = await one(`SELECT * FROM dc_users WHERE ws = $1 AND id = $2`, [ws.id, body.id]);
    if (!u) return 'User not found';
    await q(`UPDATE dc_users SET status = $1 WHERE id = $2`, [u.status === 'Active' ? 'Inactive' : 'Active', u.id]);
    return `${u.username} is now ${u.status === 'Active' ? 'Inactive' : 'Active'}`;
  }
  if (op === 'unlock') { await q(`UPDATE dc_users SET locked = 0, failed = 0, sig_failed = 0 WHERE ws = $1 AND id = $2`, [ws.id, body.id]); return 'User unlocked and wrong-try counts set to 0'; }
  if (op === 'signout_all') { await q(`DELETE FROM dc_sess WHERE ws = $1`, [ws.id]); return 'Everyone signed out'; }
  return null;
}
