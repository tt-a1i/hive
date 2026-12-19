import { apiFetch, readErrorMessage } from './api.js'

export interface CommandPreset {
  args: string[]
  available: boolean
  basePresetId?: string | null
  command: string
  displayName: string
  id: string
}

export interface CreateCliAliasInput {
  basePresetId: string
  command: string
  id: string
}

interface CommandPresetPayload {
  args: string[]
  available: boolean
  base_preset_id: string | null
  command: string
  display_name: string
  id: string
}

const fromPayload = (preset: CommandPresetPayload): CommandPreset => ({
  args: preset.args,
  available: preset.available,
  basePresetId: preset.base_preset_id ?? null,
  command: preset.command,
  displayName: preset.display_name,
  id: preset.id,
})

export const listCommandPresets = async (): Promise<CommandPreset[]> => {
  const response = await apiFetch('/api/settings/command-presets')
  if (!response.ok) throw new Error('Failed to load command presets')
  return ((await response.json()) as CommandPresetPayload[]).map(fromPayload)
}

export const createCliAlias = async (input: CreateCliAliasInput): Promise<CommandPreset> => {
  const response = await apiFetch('/api/settings/command-presets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      id: input.id,
      display_name: input.id,
      command: input.command,
      base_preset_id: input.basePresetId,
    }),
  })
  if (!response.ok) throw new Error(await readErrorMessage(response, 'Failed to create CLI alias'))
  return fromPayload((await response.json()) as CommandPresetPayload)
}

export const deleteCliAlias = async (id: string): Promise<'deleted' | 'in-use'> => {
  const response = await apiFetch(`/api/settings/command-presets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  if (response.status === 409) return 'in-use'
  if (!response.ok) throw new Error(await readErrorMessage(response, 'Failed to delete CLI alias'))
  return 'deleted'
}
