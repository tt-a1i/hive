import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  SquareTerminal,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { type FormEvent, useEffect, useState } from 'react'

import { type CommandPreset, createCliAlias, deleteCliAlias, listCommandPresets } from '../api.js'
import { useI18n } from '../i18n.js'
import { CliAgentLogo } from '../worker/CliAgentAvatar.js'

const PAGE_SIZE = 3
const FIELD_BORDER = '!border-[color-mix(in_oklab,var(--border-bright)_45%,transparent)]'
const INPUT_CLASS = `input mono !h-8 ${FIELD_BORDER} !bg-[var(--bg-0)] !px-2.5 !py-0 !text-xs placeholder:opacity-60`

export const CommandPresetAliases = () => {
  const { t } = useI18n()
  const [presets, setPresets] = useState<CommandPreset[]>([])
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [page, setPage] = useState(0)
  const [basePresetId, setBasePresetId] = useState('codex')
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void listCommandPresets()
      .then((items) => {
        if (cancelled) return
        setPresets(items)
        setLoadState('ready')
      })
      .catch(() => {
        if (!cancelled) setLoadState('failed')
      })
    return () => {
      cancelled = true
    }
  }, [])

  const basePresets = presets.filter((preset) => !preset.basePresetId)
  const aliases = presets.filter((preset) => preset.basePresetId)
  const selectedBase = basePresets.find((preset) => preset.id === basePresetId) ?? basePresets[0]
  const effectiveBaseId = selectedBase?.id ?? ''
  const pageCount = Math.max(1, Math.ceil(aliases.length / PAGE_SIZE))
  const currentPage = Math.min(page, pageCount - 1)
  const visible = aliases.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !effectiveBaseId || !name.trim() || !command.trim()) return
    setBusy(true)
    setError(null)
    try {
      const created = await createCliAlias({
        id: name.trim(),
        command: command.trim(),
        basePresetId: effectiveBaseId,
      })
      const next = [...presets, created]
      setPresets(next)
      setPage(
        Math.max(0, Math.ceil(next.filter((item) => item.basePresetId).length / PAGE_SIZE) - 1)
      )
      setName('')
      setCommand('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.saveError'))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (alias: CommandPreset) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if ((await deleteCliAlias(alias.id)) === 'in-use') {
        setError(t('settings.aliases.inUse'))
        return
      }
      setPresets((current) => current.filter((item) => item.id !== alias.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.saveError'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="settings-details group" data-testid="settings-cli-aliases">
      <summary className="settings-details__summary">
        <div className="settings-section__heading !mb-0">
          <SquareTerminal size={12} aria-hidden />
          <span>{t('settings.aliases.label')}</span>
        </div>
        <div className="flex items-center gap-2">
          {aliases.length > 0 ? (
            <span className="rounded bg-3 px-1.5 py-0.5 text-[10px] font-medium text-sec tabular-nums">
              {t('settings.aliases.configured', { count: aliases.length })}
            </span>
          ) : null}
          <ChevronDown
            size={14}
            className="text-sec transition-transform group-open:rotate-180"
            aria-hidden
          />
        </div>
      </summary>
      <div className="settings-details__content">
        {loadState !== 'loading' ? (
          <>
            {aliases.length > 0 ? (
              <div
                className={`divide-y divide-[var(--border)] overflow-hidden rounded-md border ${FIELD_BORDER} bg-[var(--bg-0)]`}
              >
                {visible.map((alias) => {
                  const launchCommand = [alias.command, ...alias.args].join(' ')
                  return (
                    <div
                      key={alias.id}
                      className="flex items-center gap-2.5 px-2.5 py-2"
                      data-testid={`settings-cli-alias-row-${alias.id}`}
                    >
                      <CliAgentLogo
                        commandPresetId={alias.basePresetId ?? alias.id}
                        isAlias
                        size={22}
                        fallback={<SquareTerminal size={14} className="shrink-0 text-ter" />}
                      />
                      <div className="min-w-0 flex-1">
                        <div
                          className="truncate text-xs font-medium text-pri"
                          title={alias.displayName}
                        >
                          {alias.displayName}
                        </div>
                        <div className="mono truncate text-[11px] text-ter" title={launchCommand}>
                          {launchCommand}
                        </div>
                      </div>
                      {!alias.available ? (
                        <span
                          role="status"
                          title={t('settings.aliases.notFound')}
                          className="flex shrink-0 items-center"
                          style={{ color: 'var(--status-yellow)' }}
                        >
                          <TriangleAlert size={13} aria-hidden />
                          <span className="sr-only">{t('settings.aliases.notFound')}</span>
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className="icon-btn icon-btn--ghost !h-7 !w-7 shrink-0 !justify-center !p-0 hover:!text-[var(--status-red)]"
                        aria-label={t('settings.aliases.deleteAria', { name: alias.displayName })}
                        title={t('settings.aliases.deleteAria', { name: alias.displayName })}
                        disabled={busy}
                        onClick={() => void handleDelete(alias)}
                      >
                        <Trash2 size={13} aria-hidden />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : null}
            {pageCount > 1 ? (
              <div className="mt-1.5 flex items-center justify-end gap-1">
                <button
                  type="button"
                  className="icon-btn icon-btn--ghost !h-6 !w-6 !justify-center !p-0"
                  aria-label={t('settings.aliases.prevPage')}
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  <ChevronLeft size={13} aria-hidden />
                </button>
                <span className="mono min-w-9 text-center text-[11px] text-ter tabular-nums">
                  {currentPage + 1} / {pageCount}
                </span>
                <button
                  type="button"
                  className="icon-btn icon-btn--ghost !h-6 !w-6 !justify-center !p-0"
                  aria-label={t('settings.aliases.nextPage')}
                  disabled={currentPage >= pageCount - 1}
                  onClick={() => setPage(currentPage + 1)}
                >
                  <ChevronRight size={13} aria-hidden />
                </button>
              </div>
            ) : null}
            <form
              onSubmit={(event) => void handleCreate(event)}
              className={`flex flex-col gap-2.5 ${aliases.length > 0 ? 'mt-3 border-t border-[color-mix(in_oklab,var(--border-bright)_30%,transparent)] pt-3' : ''}`}
            >
              <div className="grid grid-cols-2 gap-2">
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-[11px] font-medium text-sec">
                    {t('settings.aliases.baseCli')}
                  </span>
                  <div className="relative flex items-center">
                    <span className="pointer-events-none absolute left-2 flex items-center">
                      <CliAgentLogo
                        commandPresetId={selectedBase?.id}
                        size={16}
                        fallback={<SquareTerminal size={12} className="text-ter" />}
                      />
                    </span>
                    <select
                      aria-label={t('settings.aliases.baseCli')}
                      data-testid="settings-cli-alias-base"
                      className={`input !h-8 !appearance-none ${FIELD_BORDER} !bg-[var(--bg-0)] !py-0 !pr-7 !pl-8 !text-xs`}
                      value={effectiveBaseId}
                      disabled={busy || basePresets.length === 0}
                      onChange={(event) => setBasePresetId(event.target.value)}
                    >
                      {basePresets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.displayName}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={12}
                      aria-hidden
                      className="pointer-events-none absolute right-2 text-ter"
                    />
                  </div>
                </label>
                <label className="flex min-w-0 flex-col gap-1">
                  <span className="text-[11px] font-medium text-sec">
                    {t('settings.aliases.nameLabel')}
                  </span>
                  <input
                    type="text"
                    aria-label={t('settings.aliases.nameLabel')}
                    data-testid="settings-cli-alias-name"
                    className={INPUT_CLASS}
                    placeholder={t('settings.aliases.namePlaceholder', {
                      command: selectedBase?.command ?? 'codex',
                    })}
                    value={name}
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
              </div>
              <div className="flex items-end gap-2">
                <label className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-[11px] font-medium text-sec">
                    {t('settings.aliases.commandLabel')}
                  </span>
                  <input
                    type="text"
                    aria-label={t('settings.aliases.commandLabel')}
                    data-testid="settings-cli-alias-command"
                    className={INPUT_CLASS}
                    placeholder={t('settings.aliases.commandPlaceholder', {
                      command: selectedBase?.command ?? 'codex',
                    })}
                    value={command}
                    disabled={busy}
                    onChange={(event) => setCommand(event.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="icon-btn icon-btn--primary !h-8 shrink-0 !justify-center !px-3 !text-xs"
                  disabled={busy || !effectiveBaseId || !name.trim() || !command.trim()}
                >
                  <Plus size={13} aria-hidden />
                  {t('settings.aliases.add')}
                </button>
              </div>
              {error || loadState === 'failed' ? (
                <p
                  className="break-words text-xs leading-relaxed"
                  style={{ color: 'var(--status-red)' }}
                  role="alert"
                >
                  {error ?? t('settings.aliases.loadFailed')}
                </p>
              ) : null}
            </form>
          </>
        ) : null}
      </div>
    </details>
  )
}
