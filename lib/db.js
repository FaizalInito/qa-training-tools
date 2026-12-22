// Database access. On Vercel it uses the Neon serverless driver (DATABASE_URL).
// For local testing set LOCAL_SQLITE=<file> to use Node's built-in SQLite.
// All SQL in this project is written to run on both PostgreSQL and SQLite.

let impl = null;

async function makeImpl() {
  if (process.env.LOCAL_SQLITE) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(process.env.LOCAL_SQLITE);
    return async (text, params) => {
      const s = text.replace(/\$(\d+)/g, '?$1');
      const st = db.prepare(s);
      if (/^\s*(select|with)\b/i.test(text) || /\breturning\b/i.test(text)) {
        return st.all(...params).map((r) => ({ ...r }));
      }
      st.run(...params);
      return [];
    };
  }
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Connect a Neon database to this Vercel project.');
  const { neon } = await import('@neondatabase/serverless');
  const sql = neon(url);
  return async (text, params) => {
    const rows = await sql.query(text, params);
    return Array.isArray(rows) ? rows : rows.rows || [];
  };
}

export async function q(text, params = []) {
  if (!impl) impl = await makeImpl();
  return impl(text, params.map((v) => (v === undefined ? null : v)));
}

export async function one(text, params = []) {
  const rows = await q(text, params);
  return rows[0] || null;
}
