import type { Database } from './sqlite.js'

/** Named launch aliases bound to a base command preset. */
export const applySchemaVersion48 = (db: Database) => {
  const hasCommandPresets = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'command_presets'")
    .get()
  if (!hasCommandPresets) return
  const present = new Set(
    (db.prepare('PRAGMA table_info(command_presets)').all() as Array<{ name: string }>).map(
      (column) => column.name
    )
  )
  if (!present.has('base_preset_id')) {
    db.exec('ALTER TABLE command_presets ADD COLUMN base_preset_id TEXT')
  }
}
