import { describe, expect, test, vi } from 'vitest'

import { createAgentLaunchCache } from '../../src/server/agent-launch-cache.js'
import type { AgentLaunchConfigInput } from '../../src/server/agent-run-store.js'

const config = (command: string): AgentLaunchConfigInput => ({
  args: [],
  command,
  commandPresetId: null,
  interactiveCommand: null,
  presetAugmentationDisabled: false,
  resumeArgsTemplate: null,
  sessionIdCapture: null,
})

describe('agent launch cache', () => {
  test('uses the base interactive command for a saved alias and after a cache reload', () => {
    const alias = { ...config('recode'), args: ['codex'], commandPresetId: 'corp' }
    const store = {
      deleteLaunchConfig: vi.fn(),
      listLaunchConfigs: () => [{ agentId: 'a', workspaceId: 'ws', config: alias }],
      saveLaunchConfig: vi.fn(),
    }
    const cache = createAgentLaunchCache(store, (id) =>
      id === 'corp' ? { command: 'recode', basePresetId: 'codex' } : { command: id }
    )
    const expected = { command: 'recode', args: ['codex'], interactiveCommand: 'codex' }
    expect(cache.get('ws', 'a')).toMatchObject(expected)
    cache.save('ws', 'b', alias)
    expect(cache.peek('ws', 'b')).toMatchObject(expected)
    cache.invalidate('ws', 'a')
    expect(cache.peek('ws', 'a')).toMatchObject(expected)
  })

  test('negative-caches missing launch configs until save', () => {
    const rows: Array<{ agentId: string; config: AgentLaunchConfigInput; workspaceId: string }> = []
    const store = {
      deleteLaunchConfig: vi.fn(),
      listLaunchConfigs: vi.fn(() => rows),
      saveLaunchConfig: vi.fn(),
    }
    const cache = createAgentLaunchCache(store, vi.fn())

    expect(cache.peek('workspace-1', 'agent-a')).toBeUndefined()
    expect(cache.peek('workspace-1', 'agent-a')).toBeUndefined()
    expect(store.listLaunchConfigs).toHaveBeenCalledTimes(2)

    cache.save('workspace-1', 'agent-a', config('node'))
    expect(cache.peek('workspace-1', 'agent-a')).toMatchObject({ command: 'node' })
    expect(store.listLaunchConfigs).toHaveBeenCalledTimes(2)
  })

  test('remove records a miss so repeated peeks avoid store reloads', () => {
    const rows = [{ agentId: 'agent-a', config: config('node'), workspaceId: 'workspace-1' }]
    const store = {
      deleteLaunchConfig: vi.fn(),
      listLaunchConfigs: vi.fn(() => rows),
      saveLaunchConfig: vi.fn(),
    }
    const cache = createAgentLaunchCache(store, vi.fn())

    expect(cache.peek('workspace-1', 'agent-a')).toMatchObject({ command: 'node' })
    cache.remove('workspace-1', 'agent-a')
    expect(cache.peek('workspace-1', 'agent-a')).toBeUndefined()
    expect(cache.peek('workspace-1', 'agent-a')).toBeUndefined()
    expect(store.listLaunchConfigs).toHaveBeenCalledTimes(1)
  })
})
