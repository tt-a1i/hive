export const commandPresetAliasMessages = {
  en: {
    'settings.aliases.add': 'Add',
    'settings.aliases.baseCli': 'Base CLI',
    'settings.aliases.commandLabel': 'Launch command',
    'settings.aliases.commandPlaceholder': 'recode {command}',
    'settings.aliases.configured': '{count} configured',
    'settings.aliases.deleteAria': 'Delete alias {name}',
    'settings.aliases.inUse':
      'Switch all members using this alias to another CLI before deleting it. Stopped members still need it to resume.',
    'settings.aliases.loadFailed': 'Could not load CLI presets. Reopen settings to retry.',
    'settings.aliases.label': 'CLI aliases',
    'settings.aliases.nameLabel': 'Alias name',
    'settings.aliases.namePlaceholder': 'recode-{command}',
    'settings.aliases.nextPage': 'Next aliases',
    'settings.aliases.notFound': 'alias command not found on PATH',
    'settings.aliases.prevPage': 'Previous aliases',
  },
  zh: {
    'settings.aliases.add': '添加',
    'settings.aliases.baseCli': '绑定 CLI',
    'settings.aliases.commandLabel': '启动命令',
    'settings.aliases.commandPlaceholder': 'recode {command}',
    'settings.aliases.configured': '已配置 {count} 条',
    'settings.aliases.deleteAria': '删除别名 {name}',
    'settings.aliases.inUse':
      '请先将使用此别名的成员切换到其他 CLI，再删除别名。已停止的成员恢复时仍需要它。',
    'settings.aliases.loadFailed': '无法加载 CLI 预设，请重新打开设置重试。',
    'settings.aliases.label': 'CLI 别名',
    'settings.aliases.nameLabel': '别名名称',
    'settings.aliases.namePlaceholder': 'recode-{command}',
    'settings.aliases.nextPage': '下一页',
    'settings.aliases.notFound': '在 PATH 中找不到别名命令',
    'settings.aliases.prevPage': '上一页',
  },
} as const

export type CommandPresetAliasMessageKey = keyof (typeof commandPresetAliasMessages)['en']
