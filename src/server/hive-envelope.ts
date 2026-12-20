export const escapeHiveEnvelopeText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

export const escapeHiveEnvelopeAttribute = (value: string): string =>
  escapeHiveEnvelopeText(value).replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export const isSingleLine = (value: string) => !/[\r\n]/.test(value)

// Measure the complete escaped envelope, including routing and reply hints.
// Inbox rejects control characters separately even for a short payload.
export const fitsInlineMessage = (payload: string) => payload.length <= 400

export const buildSystemReminderPayload = (text: string) => {
  const escaped = escapeHiveEnvelopeText(text)
  if (isSingleLine(text)) {
    const inline = `<hive-system-reminder>${escaped}</hive-system-reminder>`
    if (fitsInlineMessage(inline)) return inline
  }
  return `<hive-system-reminder>\n${escaped}\n</hive-system-reminder>\n`
}
