/** Trusted-side policy helpers. Apply these before storing or parsing uploads. */
export const DOCUMENT_POLICY = { maxBytes: 50 * 1024 * 1024, maxPages: 250, maxProcessingMs: 120_000, allowedMime: 'application/pdf' } as const
export type TenantContext = { tenantId: string; actorId: string; requestId: string }
export function assertTenant(context: TenantContext) {
  for (const [key, value] of Object.entries(context)) if (!value || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw new Error(`Invalid ${key}.`)
}
export function assertPdfBytes(bytes: Uint8Array) {
  if (bytes.byteLength < 8 || bytes.byteLength > DOCUMENT_POLICY.maxBytes) throw new Error('PDF exceeds the upload policy.')
  if (new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') throw new Error('Upload is not a PDF file.')
}

/** Parse only after the byte-level checks. Keep this inside a worker/process
 * with an external timeout in production; PDF parsing is untrusted work. */
export async function validatePdfStructure(bytes: Uint8Array) {
  assertPdfBytes(bytes)
  const { PDFDocument } = await import('pdf-lib')
  let document
  try {
    document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false })
  } catch {
    throw new Error('PDF is malformed, encrypted, or unsupported.')
  }
  const pageCount = document.getPageCount()
  if (pageCount < 1 || pageCount > DOCUMENT_POLICY.maxPages) throw new Error('PDF page count exceeds the upload policy.')
  return { pageCount }
}
export function safeStoredName(filename: string) {
  const name = filename.split(/[\\/]/).pop()?.replace(/[^a-zA-Z0-9._ -]/g, '_').trim() || 'document.pdf'
  return name.slice(0, 180).replace(/\.pdf$/i, '') + '.pdf'
}
export type AuditSink = (event: { action: 'upload.accepted' | 'upload.rejected' | 'export.completed'; tenantId: string; actorId: string; requestId: string; documentId: string; bytes?: number; pageCount?: number; reason?: string; at: string }) => Promise<void>
export async function audit(sink: AuditSink, event: Omit<Parameters<AuditSink>[0], 'at'>) { await sink({ ...event, at: new Date().toISOString() }) }
