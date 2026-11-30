import pg from "pg";

/** Anything that can run a parameterised query: a Pool or a checked-out client. */
export interface Queryable {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<pg.QueryResult<R>>;
}

// Keep timestamps and dates as JS Dates, bigint counts as numbers.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value));

let pool: pg.Pool | undefined;
let poolUrl: string | undefined;

/**
 * Shared pool for route handlers. On Vercel, DATABASE_URL should be Neon's
 * pooled connection string; a small max keeps us inside the free plan.
 */
export function getDb(): pg.Pool {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!pool || poolUrl !== url) {
    void pool?.end();
    pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000 });
    poolUrl = url;
  }
  return pool;
}

export async function closeDb(): Promise<void> {
  const p = pool;
  pool = undefined;
  poolUrl = undefined;
  await p?.end();
}

/** Run `fn` in a transaction on a client checked out from `db`. */
export async function withTransaction<T>(
  db: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
