// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import {
  type CommandPreset,
  createCliAlias,
  deleteCliAlias,
  listCommandPresets,
} from '../../web/src/api.js'
import { CommandPresetAliases } from '../../web/src/settings/CommandPresetAliases.js'
import { WorkspaceCommandPresetSelect } from '../../web/src/workspace/WorkspaceCommandPresetSelect.js'

vi.mock('../../web/src/api.js', () => ({
  createCliAlias: vi.fn(),
  deleteCliAlias: vi.fn(),
  listCommandPresets: vi.fn(),
}))

const listPresets = vi.mocked(listCommandPresets)
const createAlias = vi.mocked(createCliAlias)
const removeAlias = vi.mocked(deleteCliAlias)

const openAliases = async () => {
  const details = await screen.findByTestId('settings-cli-aliases')
  expect(details).not.toHaveAttribute('open')
  fireEvent.click(within(details).getByText('CLI aliases'))
  expect(details).toHaveAttribute('open')
  return details
}

const nativePreset = (id: string, displayName: string): CommandPreset => ({
  args: [],
  available: true,
  basePresetId: null,
  command: id,
  displayName,
  id,
})

const aliasPreset = (
  id: string,
  basePresetId: string,
  command: string,
  args: string[]
): CommandPreset => ({
  ...nativePreset(id, id),
  command,
  args,
  basePresetId,
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('creates and deletes named aliases through the command-presets API', async () => {
  listPresets.mockResolvedValue([nativePreset('codex', 'Codex')])
  createAlias.mockResolvedValue(aliasPreset('recode-codex', 'codex', 'recode', ['codex']))
  removeAlias.mockResolvedValue('deleted')

  render(<CommandPresetAliases />)
  const details = await openAliases()
  await within(details).findByTestId('settings-cli-alias-base')
  fireEvent.change(within(details).getByTestId('settings-cli-alias-name'), {
    target: { value: 'recode-codex' },
  })
  fireEvent.change(within(details).getByTestId('settings-cli-alias-command'), {
    target: { value: 'recode codex' },
  })
  fireEvent.click(within(details).getByRole('button', { name: 'Add' }))

  await waitFor(() =>
    expect(createAlias).toHaveBeenCalledWith({
      id: 'recode-codex',
      command: 'recode codex',
      basePresetId: 'codex',
    })
  )
  const row = await within(details).findByTestId('settings-cli-alias-row-recode-codex')
  expect(within(row).getByText('recode codex')).toBeInTheDocument()
  const logo = within(row).getByTestId('cli-agent-logo')
  expect(logo).toHaveAttribute('data-command-preset', 'codex')
  expect(logo).toHaveAttribute('data-alias', 'true')
  expect(within(details).getByText('1 configured')).toBeInTheDocument()

  fireEvent.click(within(row).getByRole('button', { name: 'Delete alias recode-codex' }))
  await waitFor(() => expect(removeAlias).toHaveBeenCalledWith('recode-codex'))
  await waitFor(() =>
    expect(within(details).queryByTestId('settings-cli-alias-row-recode-codex')).toBeNull()
  )
})

test('paginates aliases and surfaces server conflict errors', async () => {
  listPresets.mockResolvedValue([
    nativePreset('codex', 'Codex'),
    ...[1, 2, 3, 4].map((n) => aliasPreset(`alias-${n}`, 'codex', 'recode', ['codex'])),
  ])
  createAlias.mockRejectedValue(new Error('Command preset already exists: codex'))

  render(<CommandPresetAliases />)
  const details = await openAliases()
  await within(details).findByTestId('settings-cli-alias-row-alias-1')
  expect(within(details).queryByTestId('settings-cli-alias-row-alias-4')).toBeNull()
  fireEvent.click(within(details).getByRole('button', { name: 'Next aliases' }))
  await within(details).findByTestId('settings-cli-alias-row-alias-4')

  fireEvent.change(within(details).getByTestId('settings-cli-alias-name'), {
    target: { value: 'codex' },
  })
  fireEvent.change(within(details).getByTestId('settings-cli-alias-command'), {
    target: { value: 'recode codex' },
  })
  fireEvent.click(within(details).getByRole('button', { name: 'Add' }))
  expect(
    await within(details).findByText('Command preset already exists: codex')
  ).toBeInTheDocument()
})

test('preset select lists native CLI and alias side by side with the base logo', () => {
  const presets = [
    nativePreset('codex', 'Codex'),
    aliasPreset('recode-codex', 'codex', 'recode', ['codex']),
  ]
  render(
    <WorkspaceCommandPresetSelect
      error={null}
      presets={presets}
      value="codex"
      onChange={() => {}}
    />
  )
  fireEvent.click(screen.getByTestId('workspace-command-preset'))

  const nativeLogo = within(
    screen.getByTestId('workspace-command-preset-option-codex')
  ).getByTestId('cli-agent-logo')
  expect(nativeLogo).toHaveAttribute('data-command-preset', 'codex')
  expect(nativeLogo).not.toHaveAttribute('data-alias')

  const aliasOption = screen.getByTestId('workspace-command-preset-option-recode-codex')
  const aliasLogo = within(aliasOption).getByTestId('cli-agent-logo')
  expect(aliasLogo).toHaveAttribute('data-command-preset', 'codex')
  expect(aliasLogo).toHaveAttribute('data-alias', 'true')
  expect(within(aliasOption).getByText('recode codex')).toBeInTheDocument()
})

test('a bound alias stays visible and explains how to release it', async () => {
  listPresets.mockResolvedValue([
    nativePreset('codex', 'Codex'),
    aliasPreset('corp', 'codex', 'recode', ['codex']),
  ])
  removeAlias.mockResolvedValueOnce('in-use')
  render(<CommandPresetAliases />)
  const details = await openAliases()
  const row = await within(details).findByTestId('settings-cli-alias-row-corp')
  fireEvent.click(within(row).getByRole('button', { name: 'Delete alias corp' }))
  expect(await within(details).findByRole('alert')).toHaveTextContent('Switch')
  expect(row).toBeInTheDocument()
})

test('a failed preset lookup explains why alias creation is unavailable', async () => {
  listPresets.mockRejectedValueOnce(new Error('offline'))
  render(<CommandPresetAliases />)
  const details = await openAliases()
  expect(await within(details).findByRole('alert')).toHaveTextContent('Could not load CLI presets')
  expect(within(details).getByRole('button', { name: 'Add' })).toBeDisabled()
})
