import type { PgDatabase } from 'drizzle-orm/pg-core'
import type * as schema from './schema'

/**
 * Shared Drizzle database handle across drivers (`postgres-js` in prod/scripts, `pglite` in tests).
 * Lives in its own type-only module so importing `AppDb` never pulls `src/db/index.ts` or `postgres`.
 */
// biome-ignore lint/suspicious/noExplicitAny: Drizzle's PgDatabase first generic is the driver-specific QueryResultHKT.
export type AppDb = PgDatabase<any, typeof schema>
