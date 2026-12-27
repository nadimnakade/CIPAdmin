export const MAX_PDF_BYTES = 50 * 1024 * 1024
export const MAX_PDF_PAGES = 250

export type AuditEvent = {
  action: 'upload' | 'open' | 'export' | 'reject'
  documentName: string
  documentSize?: number
  pageCount?: number
  reason?: string
  at: string
}

export function safePdfName(name: string) {
  return safeDownloadName(name, '.pdf')
}

export function safeDownloadName(name: string, extension = '') {
  const base = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim()
  const cleanExtension = extension ? (extension.startsWith('.') ? extension : `.${extension}`) : ''
  const withoutKnownExtension = cleanExtension ? base.replace(new RegExp(`${cleanExtension.replace('.', '\\.')}$`, 'i'), '') : base
  return `${(withoutKnownExtension || `document${cleanExtension}`).slice(0, 180)}${cleanExtension}`
}

export function validatePdfHeader(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-'
}

/** Only PDF.js' dedicated exception means that user input is required.
 * Parser/worker errors sometimes mention "password" in their message and
 * must not be turned into a password prompt for an unencrypted document. */
export function isPdfPasswordException(error: unknown): error is Error & { code?: number } {
  if (!error || typeof error !== 'object') return false
  const candidate = error as { name?: unknown; code?: unknown }
  return candidate.name === 'PasswordException'
    && (candidate.code === undefined || candidate.code === 1 || candidate.code === 2)
}

export function auditEvent(event: Omit<AuditEvent, 'at'>): AuditEvent {
  return { ...event, at: new Date().toISOString() }
}
