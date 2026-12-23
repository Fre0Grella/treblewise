/** Daily budgets, counted in D1, that keep the API in the free tier. Its own file: a Worker's main one may export only handlers. */

/** About a quarter of what the free tier carries in a day (the design's "Room guard"). */
export const ROOMS_PER_DAY = 1000;

/** Just what is used of D1, so tests can stand in for it. */
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  /** `size_after`: the bytes the whole database takes. */
  all<T>(): Promise<{ results: T[]; meta: { size_after: number } }>;
}
export interface Db {
  prepare(sql: string): Statement;
  /** In one transaction: all of them or none. */
  batch<T>(statements: Statement[]): Promise<{ results: T[] }[]>;
}

/** Takes one from today's budget; false once it is gone. In one statement, so two at once cannot both take the last. */
export async function spend(db: Db, what: string, limit: number): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const row = await db
      .prepare(
        `INSERT INTO spent (day, what, used) VALUES (?1, ?2, 1)
         ON CONFLICT (day, what) DO UPDATE SET used = used + 1 WHERE used < ?3
         RETURNING used`,
      )
      .bind(day, what, limit)
      .first();
    return row !== null;
  } catch {
    return false; // nothing is spent that cannot be counted
  }
}
