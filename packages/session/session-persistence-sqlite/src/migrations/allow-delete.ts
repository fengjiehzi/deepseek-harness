/**
 * Schema version 3 to 4: drops the two delete guards so a permanently deleted
 * Session can release its own events and ancestry paths. No row is rewritten;
 * the remaining update guards keep stored history immutable. @module
 */
import type { DatabaseSync } from 'node:sqlite'
import type { Migration } from './types.ts'

const V3_TABLES = ['events', 'segment_paths', 'segments', 'sessions', 'cold_segments']

/** Upgrades a version 3 event-row database to version 4 in place. */
export const allowDelete: Migration = {
  from: 3,
  to: 4,
  apply(db: DatabaseSync, { sql }): void {
    const present = new Set(db.prepare(sql.text('store/table-names')).all().map(row => row.name))
    if (!V3_TABLES.every(name => present.has(name))) {
      throw new Error('schema version 3 is stored without the event-row tables')
    }
    db.exec(sql.text('upgrade/3-to-4/allow-delete'))
  },
}
