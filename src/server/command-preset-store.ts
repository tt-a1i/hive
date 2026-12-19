import { randomUUID } from 'node:crypto'
import { BadRequestError, ConflictError } from './http-errors.js'
import { parseSessionIdCapture, type SessionIdCaptureConfig } from './session-capture.js'
import type { Database } from './sqlite.js'

export interface CommandPresetRecord {
  id: string
  basePresetId?: string | null
  displayName: string
  command: string
  args: string[]
  env: Record<string, string>
  resumeArgsTemplate: string | null
  sessionIdCapture: SessionIdCaptureConfig | null
  yoloArgsTemplate: string[] | null
  isBuiltin: boolean
}

export interface CommandPresetInput {
  id?: string | undefined
  basePresetId?: string | null
  displayName: string
  command: string
  args: string[]
  env: Record<string, string>
  resumeArgsTemplate: string | null
  sessionIdCapture: SessionIdCaptureConfig | null
  yoloArgsTemplate: string[] | null
}

const parseStringArray = (value: string | null) => {
  if (!value) return []
  const parsed = JSON.parse(value) as unknown
  return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : []
}

const parseEnv = (value: string | null) => {
  if (!value) return {}
  const parsed = JSON.parse(value) as unknown
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string'
        )
      )
    : {}
}

const parseJsonBlob = (value: string | null) => {
  if (!value) return null
  return parseSessionIdCapture(JSON.parse(value))
}

const serializeArgs = (args: string[]) => JSON.stringify(args)
const serializeEnv = (env: Record<string, string>) => JSON.stringify(env)
const serializeBlob = (value: SessionIdCaptureConfig | null) =>
  value ? JSON.stringify(value) : null
const serializeYolo = (value: string[] | null) => (value ? JSON.stringify(value) : null)

const toRecord = (row: {
  id: string
  base_preset_id: string | null
  display_name: string
  command: string
  args: string
  env: string
  resume_args_template: string | null
  session_id_capture: string | null
  yolo_args_template: string | null
  is_builtin: number
}): CommandPresetRecord => ({
  id: row.id,
  basePresetId: row.base_preset_id,
  displayName: row.display_name,
  command: row.command,
  args: parseStringArray(row.args),
  env: parseEnv(row.env),
  resumeArgsTemplate: row.resume_args_template,
  sessionIdCapture: parseJsonBlob(row.session_id_capture),
  yoloArgsTemplate: parseStringArray(row.yolo_args_template),
  isBuiltin: row.is_builtin === 1,
})

const SELECT_COLUMNS =
  'id, base_preset_id, display_name, command, args, env, resume_args_template, session_id_capture, yolo_args_template, is_builtin'

const resolveBasePresetId = (
  presets: CommandPresetRecord[],
  presetId: string,
  basePresetId: string | null
): string | null => {
  if (!basePresetId) return null
  const base = presets.find((preset) => preset.id === basePresetId)
  if (!base || base.id === presetId || base.basePresetId) {
    throw new BadRequestError(`Invalid base command preset: ${basePresetId}`)
  }
  return base.id
}

export const createCommandPresetStore = (db: Database) => {
  const get = (id: string) => {
    const row = db.prepare(`SELECT ${SELECT_COLUMNS} FROM command_presets WHERE id = ?`).get(id)
    return row ? toRecord(row as Parameters<typeof toRecord>[0]) : undefined
  }

  const list = () =>
    db
      .prepare(
        `SELECT ${SELECT_COLUMNS} FROM command_presets ORDER BY is_builtin DESC, created_at ASC`
      )
      .all()
      .map((row) => toRecord(row as Parameters<typeof toRecord>[0]))

  const create = (input: CommandPresetInput) => {
    const id = input.id ?? randomUUID()
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/u.test(id)) {
      throw new BadRequestError(
        'Preset id must start with a letter or digit and use only letters, digits, _ or -'
      )
    }
    const presets = list()
    if (presets.some((preset) => preset.id.toLowerCase() === id.toLowerCase())) {
      throw new ConflictError(`Command preset already exists: ${id}`)
    }
    const record = {
      ...input,
      id,
      basePresetId: resolveBasePresetId(presets, id, input.basePresetId ?? null),
      isBuiltin: false,
    }
    const now = Date.now()
    db.prepare(
      `INSERT INTO command_presets (
         id, base_preset_id, display_name, command, args, env, resume_args_template, session_id_capture,
         yolo_args_template, is_builtin, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    ).run(
      record.id,
      record.basePresetId,
      record.displayName,
      record.command,
      serializeArgs(record.args),
      serializeEnv(record.env),
      record.resumeArgsTemplate,
      serializeBlob(record.sessionIdCapture),
      serializeYolo(record.yoloArgsTemplate),
      now,
      now
    )
    return record
  }

  // A stopped member still needs this preset for native resume. Its launch
  // config stores the wrapper argv, but resolves the base CLI on each start.
  const assertUnused = (id: string) => {
    if (
      db.prepare('SELECT 1 FROM agent_launch_configs WHERE command_preset_id = ? LIMIT 1').get(id)
    ) {
      throw new ConflictError(
        'Switch members to another CLI before changing or deleting this preset.'
      )
    }
  }

  const update = (id: string, input: CommandPresetInput) => {
    const presets = list()
    const current = presets.find((preset) => preset.id === id)
    if (!current) throw new Error(`Command preset not found: ${id}`)
    if (current.isBuiltin) throw new ConflictError(`Builtin command preset is read-only: ${id}`)
    const basePresetId = resolveBasePresetId(presets, id, input.basePresetId ?? null)
    if (basePresetId && presets.some((preset) => preset.basePresetId === id)) {
      throw new ConflictError(`Command preset is used by an alias: ${id}`)
    }
    if (
      basePresetId !== current.basePresetId ||
      (basePresetId &&
        (current.command !== input.command ||
          serializeArgs(current.args) !== serializeArgs(input.args)))
    )
      assertUnused(id)
    db.prepare(
      `UPDATE command_presets
       SET base_preset_id = ?, display_name = ?, command = ?, args = ?, env = ?, resume_args_template = ?,
           session_id_capture = ?, yolo_args_template = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      basePresetId,
      input.displayName,
      input.command,
      serializeArgs(input.args),
      serializeEnv(input.env),
      input.resumeArgsTemplate,
      serializeBlob(input.sessionIdCapture),
      serializeYolo(input.yoloArgsTemplate),
      Date.now(),
      id
    )
    return { ...current, ...input, id, basePresetId }
  }

  const remove = (id: string) => {
    const presets = list()
    const current = presets.find((preset) => preset.id === id)
    if (!current) throw new Error(`Command preset not found: ${id}`)
    if (current.isBuiltin) throw new ConflictError(`Builtin command preset is read-only: ${id}`)
    if (presets.some((preset) => preset.basePresetId === id)) {
      throw new ConflictError(`Command preset is used by an alias: ${id}`)
    }
    assertUnused(id)
    db.prepare('DELETE FROM command_presets WHERE id = ?').run(id)
  }

  return { create, get, list, remove, update }
}
