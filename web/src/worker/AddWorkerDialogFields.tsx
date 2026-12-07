import {
  BookmarkPlus,
  Check,
  ChevronDown,
  RotateCcw,
  Search,
  SquareTerminal,
  Trash2,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { WorkerRole } from '../../../src/shared/types.js'
import type { CommandPreset, RoleTemplate } from '../api.js'
import { useI18n } from '../i18n.js'
import { Confirm } from '../ui/Confirm.js'
import { CliAgentLogo } from './CliAgentAvatar.js'
import { RoleAvatar } from './RoleAvatar.js'

interface RoleCardSpec {
  value: WorkerRole
  dashed?: boolean
}

const ROLE_CARDS: RoleCardSpec[] = [
  { value: 'coder' },
  { value: 'reviewer' },
  { value: 'tester' },
  { value: 'custom', dashed: true },
]

const roleLabelKey = (role: WorkerRole) =>
  `role.${role}` as 'role.coder' | 'role.custom' | 'role.reviewer' | 'role.tester'

export const SectionLabel = ({ children }: { children: ReactNode }) => (
  <span className="text-sm font-medium text-sec">{children}</span>
)

const RoleCard = ({
  active,
  spec,
  onSelect,
}: {
  active: boolean
  spec: RoleCardSpec
  onSelect: () => void
}) => {
  const { t } = useI18n()
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      data-testid={`role-card-${spec.value}`}
      className={`selectable-card${spec.dashed ? ' selectable-card--dashed' : ''} flex items-center gap-3 px-3 py-2`}
    >
      <RoleAvatar role={spec.value} size={20} />
      <span className="flex-1 text-left text-base font-medium text-pri">
        {t(roleLabelKey(spec.value))}
      </span>
      {active ? <Check size={14} className="shrink-0 text-accent" aria-hidden /> : null}
    </button>
  )
}

export const RolePicker = ({
  onRoleChange,
  workerRole,
}: {
  onRoleChange: (value: WorkerRole) => void
  workerRole: WorkerRole
}) => {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{t('addWorker.role')}</SectionLabel>
      <div className="grid grid-cols-2 gap-2">
        {ROLE_CARDS.map((spec) => (
          <RoleCard
            key={spec.value}
            active={workerRole === spec.value}
            spec={spec}
            onSelect={() => onRoleChange(spec.value)}
          />
        ))}
      </div>
    </div>
  )
}

export const RoleTemplatePicker = ({
  customTemplates,
  disabledReason,
  onDeleteTemplate,
  onSelect,
  selectedTemplateId,
}: {
  customTemplates: RoleTemplate[]
  disabledReason?: string
  onDeleteTemplate: (templateId: string) => Promise<void> | void
  onSelect: (templateId: string | null) => void
  selectedTemplateId: string | null
}) => {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [deletingTemplate, setDeletingTemplate] = useState<RoleTemplate | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const selectedTemplate = useMemo(
    () => customTemplates.find((template) => template.id === selectedTemplateId) ?? null,
    [customTemplates, selectedTemplateId]
  )

  const filteredTemplates = useMemo(() => {
    const trimmed = query.trim().toLowerCase()
    if (!trimmed) return customTemplates
    return customTemplates.filter(
      (template) =>
        template.name.toLowerCase().includes(trimmed) ||
        template.description.toLowerCase().includes(trimmed)
    )
  }, [customTemplates, query])

  useEffect(() => {
    if (!open) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    const handlePointer = (event: PointerEvent) => {
      const root = containerRef.current
      if (root && !root.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', handleKey)
    document.addEventListener('pointerdown', handlePointer)
    return () => {
      document.removeEventListener('keydown', handleKey)
      document.removeEventListener('pointerdown', handlePointer)
    }
  }, [open])

  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{t('addWorker.template')}</SectionLabel>
      <div ref={containerRef} className="relative">
        <button
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          data-testid="role-template-picker-trigger"
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-between gap-2 rounded border px-3 py-2 text-left text-sm transition-colors hover:bg-3"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-1)' }}
        >
          <span className="min-w-0 flex-1 truncate text-pri">
            {selectedTemplate ? selectedTemplate.name : t('addWorker.templatePickPlaceholder')}
          </span>
          <ChevronDown size={14} className="shrink-0 text-ter" aria-hidden />
        </button>
        {open ? (
          <div
            role="listbox"
            aria-label={t('addWorker.template')}
            data-testid="role-template-picker-menu"
            className="elev-2 absolute left-0 right-0 top-full z-30 mt-1 flex max-h-72 flex-col overflow-hidden rounded border"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-bright)' }}
          >
            <div
              className="flex items-center gap-2 border-b px-2 py-1.5"
              style={{ borderColor: 'var(--border)' }}
            >
              <Search size={14} className="text-ter" aria-hidden />
              <input
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
                placeholder={t('addWorker.templateSearchPlaceholder')}
                data-testid="role-template-search-input"
                className="w-full bg-transparent text-sm text-pri outline-none placeholder:text-ter"
                spellCheck={false}
              />
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {customTemplates.length === 0 ? (
                <div
                  data-testid="role-template-empty-state"
                  className="px-3 py-3 text-center text-sm text-ter"
                >
                  {t('addWorker.templateEmpty')}
                </div>
              ) : filteredTemplates.length === 0 ? (
                <div className="px-3 py-3 text-center text-sm text-ter">
                  {t('addWorker.templateNoMatch')}
                </div>
              ) : (
                filteredTemplates.map((template) => {
                  const isSelected = template.id === selectedTemplateId
                  return (
                    <div key={template.id} className="relative">
                      <button
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-testid={`role-template-option-${template.id}`}
                        onClick={() => {
                          onSelect(template.id)
                          setOpen(false)
                          setQuery('')
                        }}
                        className="flex w-full items-center gap-2 px-3 py-1.5 pr-9 text-left text-sm text-pri hover:bg-3"
                        style={isSelected ? { background: 'var(--bg-3)' } : undefined}
                      >
                        <span className="min-w-0 flex-1 truncate">{template.name}</span>
                        {isSelected ? (
                          <Check size={14} className="shrink-0 text-accent" aria-hidden />
                        ) : null}
                      </button>
                      <button
                        type="button"
                        aria-label={t('addWorker.templateDeleteAria', { name: template.name })}
                        data-testid={`role-template-delete-${template.id}`}
                        disabled={Boolean(disabledReason)}
                        title={disabledReason ?? undefined}
                        onClick={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          if (disabledReason) return
                          setDeletingTemplate(template)
                        }}
                        className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-ter transition-colors hover:bg-3 hover:text-pri"
                      >
                        <Trash2 size={14} aria-hidden />
                      </button>
                    </div>
                  )
                })
              )}
            </div>
            {selectedTemplateId !== null ? (
              <button
                type="button"
                data-testid="role-template-clear"
                onClick={() => {
                  onSelect(null)
                  setOpen(false)
                  setQuery('')
                }}
                className="border-t px-3 py-1.5 text-left text-sm text-ter transition-colors hover:bg-3 hover:text-pri"
                style={{ borderColor: 'var(--border)' }}
              >
                {t('addWorker.templateClear')}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <Confirm
        open={deletingTemplate !== null}
        onOpenChange={(value) => {
          if (!value) setDeletingTemplate(null)
        }}
        title={t('addWorker.templateDeleteTitle')}
        description={
          deletingTemplate
            ? t('addWorker.templateDeleteConfirm', { name: deletingTemplate.name })
            : ''
        }
        confirmLabel={t('addWorker.templateDeleteConfirmLabel')}
        confirmKind="danger"
        onConfirm={() => {
          if (!deletingTemplate || disabledReason) return
          const id = deletingTemplate.id
          setDeletingTemplate(null)
          void onDeleteTemplate(id)
        }}
      />
    </div>
  )
}

export const RoleInstructionsField = ({
  canSaveAsTemplate,
  modified,
  onChange,
  onReset,
  onSaveAsTemplate,
  roleDescription,
  templateBusy,
  workerRole,
  writeDisabledReason,
}: {
  canSaveAsTemplate: boolean
  modified: boolean
  onChange: (value: string) => void
  onReset: () => void
  onSaveAsTemplate: (name: string) => Promise<void> | void
  roleDescription: string
  templateBusy: boolean
  workerRole: WorkerRole
  writeDisabledReason?: string
}) => {
  const { t, language } = useI18n()
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [templateName, setTemplateName] = useState('')
  useEffect(() => {
    if (workerRole === 'custom' || modified) setInstructionsOpen(true)
  }, [modified, workerRole])
  useEffect(() => {
    if (!canSaveAsTemplate) {
      setSaving(false)
      setTemplateName('')
    }
  }, [canSaveAsTemplate])

  const expandLabel = language === 'zh' ? '点击展开' : 'Click to expand'

  return (
    <details
      open={instructionsOpen}
      onToggle={(event) => setInstructionsOpen((event.currentTarget as HTMLDetailsElement).open)}
      className="group flex flex-col gap-2"
    >
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 list-none rounded-lg p-2 -mx-2 hover:bg-3/50 transition-colors group/summary">
        <span className="flex items-center gap-2">
          <span className="flex h-5 w-5 items-center justify-center rounded bg-3 border border-bright/30 text-ter transition-colors group-hover/summary:text-pri group-hover/summary:border-accent/40">
            <ChevronDown
              size={12}
              aria-hidden
              className="-rotate-90 transition-transform duration-150 group-open:rotate-0"
            />
          </span>
          <span className="text-sm font-semibold text-pri transition-colors group-hover/summary:text-accent">
            {t('addWorker.roleInstructions')}
          </span>
          {modified ? (
            <span className="text-xs text-ter">
              · {t('addWorker.modifiedFrom', { role: t(roleLabelKey(workerRole)) })}
            </span>
          ) : null}
        </span>
        <div className="flex items-center gap-2">
          {!instructionsOpen ? (
            <span className="text-[10px] text-ter font-semibold tracking-wider uppercase opacity-60 group-hover/summary:opacity-100 group-hover/summary:text-accent transition-all pr-1">
              {expandLabel}
            </span>
          ) : null}
          {canSaveAsTemplate && !saving ? (
            <button
              type="button"
              data-testid="role-template-save"
              disabled={Boolean(writeDisabledReason)}
              title={writeDisabledReason ?? undefined}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                setSaving(true)
              }}
              className="flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium transition-colors hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-50"
              style={{
                color: 'var(--accent)',
                background: 'color-mix(in oklab, var(--accent) 14%, transparent)',
              }}
            >
              <BookmarkPlus size={12} aria-hidden />
              {t('addWorker.saveAsTemplate')}
            </button>
          ) : null}
          {modified ? (
            <button
              type="button"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ter transition-colors hover:bg-3 hover:text-sec"
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                onReset()
              }}
            >
              <RotateCcw size={12} aria-hidden />
              {t('addWorker.reset')}
            </button>
          ) : null}
        </div>
      </summary>
      <textarea
        aria-label="Role instructions"
        id="add-worker-role-instructions"
        value={roleDescription}
        rows={5}
        onChange={(event) => onChange(event.currentTarget.value)}
        placeholder={workerRole === 'custom' ? t('addWorker.customPlaceholder') : undefined}
        title={t('addWorker.roleInstructionsTitle')}
        className="input mono resize-y text-sm"
        style={{ minHeight: 150 }}
        data-testid="role-instructions-textarea"
      />
      {canSaveAsTemplate && saving ? (
        <div className="flex items-center gap-2">
          <input
            // biome-ignore lint/a11y/noAutofocus: opt-in inline prompt; focus the new field so the user can type immediately
            autoFocus
            value={templateName}
            onChange={(event) => setTemplateName(event.currentTarget.value)}
            placeholder={t('addWorker.templateNamePlaceholder')}
            data-testid="role-template-save-name"
            className="input flex-1 text-sm"
          />
          <button
            type="button"
            disabled={templateBusy || !templateName.trim() || Boolean(writeDisabledReason)}
            title={writeDisabledReason ?? undefined}
            data-testid="role-template-save-confirm"
            onClick={async () => {
              if (writeDisabledReason) return
              const name = templateName.trim()
              if (!name) return
              try {
                await onSaveAsTemplate(name)
                setSaving(false)
                setTemplateName('')
              } catch {
                // Error is surfaced by the composer; leave the prompt open so
                // the user can correct the name and retry.
              }
            }}
            className="icon-btn icon-btn--primary text-xs"
          >
            {t('addWorker.templateSaveConfirm')}
          </button>
          <button
            type="button"
            data-testid="role-template-save-cancel"
            onClick={() => {
              setSaving(false)
              setTemplateName('')
            }}
            className="icon-btn text-xs"
          >
            {t('common.cancel')}
          </button>
        </div>
      ) : null}
    </details>
  )
}

const AgentChip = ({
  active,
  command,
  displayName,
  isAlias = false,
  logoPresetId,
  notFound = false,
  testId,
  onSelect,
}: {
  active: boolean
  command: string
  displayName: string
  isAlias?: boolean
  logoPresetId?: string | undefined
  notFound?: boolean
  testId: string
  onSelect: () => void
}) => {
  const { t } = useI18n()
  const fallbackIcon = (
    <span
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded border border-border bg-surface-1 text-ter"
      data-testid={`${testId}-generic-icon`}
      aria-hidden
    >
      <SquareTerminal size={13} />
    </span>
  )
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      data-testid={testId}
      className="selectable-card flex items-center justify-between gap-3 px-3 py-2"
    >
      <span className="flex min-w-0 items-center gap-3">
        <CliAgentLogo
          commandPresetId={logoPresetId}
          fallback={fallbackIcon}
          isAlias={isAlias}
          size={22}
        />
        <span className="flex min-w-0 flex-col items-start gap-0.5">
          <span className="truncate text-base font-medium text-pri">{displayName}</span>
          <span className="mono truncate text-xs text-ter">
            {command}
            {notFound ? ` · ${t('addWorker.agentNotFound')}` : ''}
          </span>
        </span>
      </span>
      {active ? <Check size={14} className="shrink-0 text-accent" aria-hidden /> : null}
    </button>
  )
}

export const AgentCliPicker = ({
  commandPresetId,
  commandPresets,
  onPresetChange,
}: {
  commandPresetId: string
  commandPresets: CommandPreset[]
  onPresetChange: (value: string) => void
}) => {
  const { t } = useI18n()
  return (
    <div className="flex flex-col gap-2">
      <SectionLabel>{t('addWorker.agentCli')}</SectionLabel>
      {commandPresets.length === 0 ? (
        <div className="text-sm text-ter">{t('addWorker.loadingPresets')}</div>
      ) : (
        <div className="grid grid-cols-2 gap-2 max-md:grid-cols-1">
          {commandPresets.map((preset) => (
            <AgentChip
              key={preset.id}
              active={commandPresetId === preset.id}
              command={[preset.command, ...preset.args].join(' ')}
              displayName={preset.displayName}
              isAlias={Boolean(preset.basePresetId)}
              logoPresetId={preset.basePresetId ?? preset.id}
              notFound={preset.available === false}
              testId={`agent-radio-${preset.id}`}
              onSelect={() => onPresetChange(preset.id)}
            />
          ))}
          <AgentChip
            active={commandPresetId === ''}
            command={t('addWorker.genericCommand')}
            displayName={t('addWorker.genericAgent')}
            testId="agent-radio-generic"
            onSelect={() => onPresetChange('')}
          />
        </div>
      )}
    </div>
  )
}

export const StartupCommandField = ({
  onChange,
  value,
}: {
  onChange: (value: string) => void
  value: string
}) => {
  const { t, language } = useI18n()
  const [open, setOpen] = useState(false)
  const clean = value.trim()
  const expandLabel = language === 'zh' ? '点击展开' : 'Click to expand'

  return (
    <details
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
      className="group flex flex-col gap-2"
    >
      <summary className="flex cursor-pointer select-none items-center justify-between gap-2 list-none rounded-lg p-2 -mx-2 hover:bg-3/50 transition-colors group/summary">
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-3 border border-bright/30 text-ter transition-colors group-hover/summary:text-pri group-hover/summary:border-accent/40">
            <ChevronDown
              size={12}
              aria-hidden
              className="-rotate-90 transition-transform duration-150 group-open:rotate-0"
            />
          </span>
          <span className="text-sm font-semibold text-pri transition-colors group-hover/summary:text-accent">
            {t('addWorker.startupCommand')}
          </span>
          {clean ? (
            <span className="truncate text-xs text-ter">· {t('addWorker.startupOverrides')}</span>
          ) : null}
        </span>
        {!open ? (
          <span className="text-[10px] text-ter font-semibold tracking-wider uppercase opacity-60 group-hover/summary:opacity-100 group-hover/summary:text-accent transition-all pr-1">
            {expandLabel}
          </span>
        ) : null}
      </summary>
      <div
        className="flex flex-col gap-2 rounded border bg-2 p-3"
        style={{ borderColor: 'var(--border)' }}
      >
        <input
          aria-label="Startup command"
          value={value}
          onChange={(event) => onChange(event.currentTarget.value)}
          placeholder="qwen --model qwen3-coder"
          className="input mono text-sm"
          spellCheck={false}
        />
        <p className="text-sm leading-5 text-ter">
          {t('addWorker.startupHelp', { example: 'claude --resume <session-id>' })}
        </p>
      </div>
    </details>
  )
}
