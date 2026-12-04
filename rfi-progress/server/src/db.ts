import { Pool, PoolClient, types } from 'pg';
import { config } from './config';

// Return NUMERIC as a JS number (plan km) and BIGINT counts as numbers.
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new Pool({ connectionString: config.databaseUrl, max: 20 });

export type Db = PoolClient;

export interface TxContext {
  userId: number | null;
  username: string | null;
  action: string; // e.g. rfi.approve; written to the audit trail
  now: Date;
}

/**
 * Run `fn` in one transaction. The acting user, the business action and the
 * clock are stored as transaction-local settings, which the audit triggers read.
 * So every row change in the transaction is audited with who, what and when.
 */
export async function withTx<T>(ctx: TxContext, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query(
      `SELECT set_config('app.user_id', $1, true), set_config('app.username', $2, true),
              set_config('app.action', $3, true), set_config('app.now', $4, true)`,
      [ctx.userId === null ? '' : String(ctx.userId), ctx.username ?? '', ctx.action, ctx.now.toISOString()],
    );
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    db.release();
  }
}

/** Read-only helper. */
export async function query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query(sql, params);
  return res.rows as T[];
}

/** The pool, typed like a client, for read-only service code outside a transaction. */
export const reader = pool as unknown as Pick<Db, 'query'>;
