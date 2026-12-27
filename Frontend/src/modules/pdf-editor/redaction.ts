export type RedactionRect = { pageIndex: number; x: number; y: number; width: number; height: number }

export type RedactionMode = 'visual-cover' | 'secure-flatten'

/** A secure export must be produced by a trusted worker that rasterizes or
 * rewrites the page content stream. The browser cover path is deliberately
 * labeled separately because the original text remains underneath. */
export function assertSecureRedactionMode(mode: RedactionMode) {
  if (mode !== 'secure-flatten') throw new Error('This export is visual-only and is not secure redaction.')
}

export function validateRedactionRect(rect: RedactionRect, pageWidth: number, pageHeight: number) {
  if (!Number.isFinite(rect.x) || !Number.isFinite(rect.y) || rect.width <= 0 || rect.height <= 0) throw new Error('Invalid redaction rectangle.')
  if (rect.x < 0 || rect.y < 0 || rect.x + rect.width > pageWidth || rect.y + rect.height > pageHeight) throw new Error('Redaction rectangle is outside the page.')
}

export function assertExtractionVerification(before: string, after: string, redactedText: string) {
  if (redactedText && after.includes(redactedText)) throw new Error('Secure redaction verification failed: redacted text remains extractable.')
  return { removed: before.includes(redactedText) && !after.includes(redactedText) }
}
