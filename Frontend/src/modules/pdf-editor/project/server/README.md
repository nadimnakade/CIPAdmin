# Trusted document worker boundary

Apply `documentPolicy.ts` at the first trusted server boundary, before writing an upload to disk or passing it to PDF.js, MuPDF, Ghostscript, OCR, or a malware scanner.

Use `workerRuntime.ts` for SHA-256 integrity metadata, bounded processing promises and `withCleanup` temporary-file cleanup. The timeout must be enforced by a process/worker supervisor as well; a rejected promise alone does not stop a native parser that is still running.

Use `jobState.ts` as the persistence-independent lifecycle contract. Persist every transition transactionally in the production database and only issue downloads when `canDownload(job)` is true. Jobs must be scoped by both tenant and actor authorization; an ID alone is never sufficient.

Secure redaction is a separate mode. `src/redaction.ts` rejects visual-cover exports as secure and requires post-export text-extraction verification. The trusted worker must rasterize affected pages or rewrite their content streams, then reopen the result and prove that each redacted string is no longer extractable before marking the job ready.

`src/secureFlatten.ts` provides the browser/worker raster path. It rebuilds every page as a PNG-backed page, applies black redaction rectangles before encoding, and therefore removes original text, fonts and annotations. Treat the output as a flattened copy: searchable text and links are intentionally gone. A trusted backend should repeat extraction verification on the final bytes before serving them.

1. Authenticate the request and resolve tenant context from the session.
2. Stream into tenant-isolated temporary storage while enforcing `maxBytes`.
3. Verify the PDF signature and calculate SHA-256.
4. Scan for malware and reject active content/attachments according to policy.
5. Parse in an isolated worker with a timeout, memory limit and page limit.
6. Emit accepted/rejected events to a durable audit sink.
7. Delete temporary bytes in `finally`; retain only encrypted artifacts allowed by policy.
8. Require tenant authorization again for export/download and emit completion events.

Browser checks are usability guards, not a security boundary. Never trust client-provided tenant IDs, page counts, hashes, filenames or audit events.
