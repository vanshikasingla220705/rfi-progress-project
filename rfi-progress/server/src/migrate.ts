import fs from 'fs';
import path from 'path';
import { pool } from './db';

/** Apply every migrations/*.sql file that has not been applied yet, in order. */
export async function migrate(): Promise<string[]> {
  const dir = path.resolve(__dirname, '..', 'migrations');
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query(`SELECT pg_advisory_lock(727272)`); // one migrator at a time
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migration (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set((await client.query(`SELECT name FROM schema_migration`)).rows.map((r) => r.name));
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migration (name) VALUES ($1)`, [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(727272)`).catch(() => undefined);
    client.release();
  }
  return applied;
}

/** Drop everything and start again (used by tests and the demo reset). */
export async function resetSchema(): Promise<void> {
  await pool.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);
}

if (require.main === module) {
  migrate()
    .then((a) => {
      console.log(a.length ? `Applied: ${a.join(', ')}` : 'Database is up to date');
      return pool.end();
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
