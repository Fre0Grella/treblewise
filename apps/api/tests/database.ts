import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import type { Db, Statement } from '../src/budget.js';

const folder = join(dirname(fileURLToPath(import.meta.url)), '../migrations');

/** D1 on Node's own SQLite, so the real SQL runs. `size`: what it says the database takes. */
export function database(): Db & { size: number } {
  const sqlite = new DatabaseSync(':memory:');
  for (const file of readdirSync(folder).sort()) sqlite.exec(readFileSync(join(folder, file), 'utf8'));
  const db: Db & { size: number } = {
    size: 0,
    prepare(sql) {
      let values: unknown[] = [];
      const statement: Statement = {
        bind: (...bound) => ((values = bound), statement),
        first: async <T>() => (sqlite.prepare(sql).get(...(values as never[])) as T) ?? null,
        all: async <T>() => ({ results: sqlite.prepare(sql).all(...(values as never[])) as T[], meta: { size_after: db.size } }),
      };
      return statement;
    },
    async batch<T>(statements: Statement[]) {
      sqlite.exec('BEGIN');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.all<T>());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return db;
}
