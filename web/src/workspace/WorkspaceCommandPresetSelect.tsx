import { Check, ChevronDown, Terminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { CommandPreset } from '../api.js'
import { useI18n } from '../i18n.js'
import { CliAgentLogo } from '../worker/CliAgentAvatar.js'

const PresetIcon = ({
  preset,
  size = 18,
}: {
  preset?: CommandPreset | undefined
  size?: number
}) => (
  <CliAgentLogo
    commandPresetId={preset ? (preset.basePresetId ?? preset.id) : undefined}
    isAlias={Boolean(preset?.basePresetId)}
    size={size}
    fallback={<Terminal size={14} className="shrink-0 text-ter" aria-hidden />}
  />
)

type WorkspaceCommandPresetSelectProps = {
  error: string | null
  label?: string
  onChange: (value: string) => void
  presets: CommandPreset[]
  value: string
}

/**
 * Themed dropdown for picking an Orchestrator CLI preset.
 *
 * The previous incarnation wrapped a native `<select>`, but the OS-rendered
 * pop-up menu is white on macOS and disrupts the dark dialog theme. This
 * version renders a custom listbox so the open state stays inside the design
 * system. Click-outside + Escape close the menu.
 */
export const WorkspaceCommandPresetSelect = ({
  error,
  label,
  onChange,
  presets,
  value,
}: WorkspaceCommandPresetSelectProps) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const selected = presets.find((preset) => preset.id === value)
  const genericSelected = value === ''
  const commandPreview = selected
    ? [selected.command, ...selected.args].join(' ').trim()
    : genericSelected
      ? t('workspace.preset.genericPreview')
      : t('workspace.preset.loading')
  const buttonLabel =
    selected?.displayName ?? (genericSelected ? t('workspace.preset.generic') : 'Claude Code (CC)')
  const disabled = presets.length === 0 && !genericSelected

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium uppercase tracking-wider text-ter">
        {label ?? t('workspace.preset.label')}
      </span>
      <div ref={containerRef} className="cli-select group relative">
        <span className="cli-select__leading flex items-center justify-center">
          <PresetIcon preset={selected} size={16} />
        </span>
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-disabled={disabled || undefined}
          className="cli-select__field cli-select__field--button text-left"
          data-testid="workspace-command-preset"
          data-value={value}
          disabled={disabled}
          onClick={() => setOpen((current) => !current)}
        >
          <span className="truncate">{buttonLabel}</span>
        </button>
        <ChevronDown size={14} aria-hidden className="cli-select__trailing" />
        {open && presets.length > 0 ? (
          <div
            role="listbox"
            aria-label={t('workspace.preset.optionsAria')}
            className="cli-select__menu"
            data-testid="workspace-command-preset-menu"
          >
            {presets.map((preset) => {
              const isSelected = preset.id === value
              const isUnavailable = preset.available === false
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-testid={`workspace-command-preset-option-${preset.id}`}
                  className="cli-select__option"
                  onClick={() => {
                    onChange(preset.id)
                    setOpen(false)
                  }}
                >
                  <Check
                    size={12}
                    aria-hidden
                    className="cli-select__check"
                    style={{ opacity: isSelected ? 1 : 0 }}
                  />
                  <PresetIcon preset={preset} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">
                      {preset.displayName}
                      {isUnavailable ? t('workspace.preset.notFoundSuffix') : ''}
                    </span>
                    {preset.basePresetId ? (
                      <span className="mono truncate text-[11px] text-ter">
                        {[preset.command, ...preset.args].join(' ')}
                      </span>
                    ) : null}
                  </span>
                </button>
              )
            })}
            <button
              type="button"
              role="option"
              aria-selected={genericSelected}
              data-testid="workspace-command-preset-option-generic"
              className="cli-select__option"
              onClick={() => {
                onChange('')
                setOpen(false)
              }}
            >
              <Check
                size={12}
                aria-hidden
                className="cli-select__check"
                style={{ opacity: genericSelected ? 1 : 0 }}
              />
              <Terminal size={14} className="text-ter shrink-0" />
              <span>{t('workspace.preset.generic')}</span>
            </button>
          </div>
        ) : null}
      </div>
      <div
        className="mono flex items-center gap-1.5 truncate text-xs text-ter"
        title={commandPreview}
      >
        <span className="text-sec">$</span>
        <span className="truncate">{commandPreview}</span>
      </div>
      {error ? (
        <span className="text-xs" style={{ color: 'var(--status-red)' }}>
          {error}
        </span>
      ) : null}
    </div>
  )
}
