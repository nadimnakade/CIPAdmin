# Paperwork PDF editor

A browser-first PDF text editing module built with React, TypeScript, PDF.js, and pdf-lib.

## Run locally

```bash
npm install
npm run dev
```

Scanned pages use Tesseract.js locally in the browser. English language data is cached by the Tesseract worker after its first load; no PDF is sent to a cloud OCR service. Native text PDFs continue to use the local PDF.js/pdf-lib path.

## Editing scanned pages

Open a PDF and click **Run Local OCR** when the no-text-page notice appears. Pages are recognized sequentially at a fixed resolution, independent of screen zoom. Click a recognized line to change it, then select **Save PDF**. Reset restores the recognized wording. Hover over a line to see OCR confidence.

English OCR is currently supported. Font family, size and ink/background colors are estimates. Export covers the original line image with the estimated solid background and draws the replacement; textured backgrounds and skewed text are not reconstructed. The original scan remains embedded, so this is not secure redaction. Review longer replacements for overlap. First use requires downloading the open-source OCR worker, engine and English language data; PDF content stays local.

Verification (Node 24+): `node --import ./tests/register-ts.mjs tests/ocr.mjs` recognizes a generated image, exports an edited image-based PDF and reopens it to verify replacement text. `npm run test:unit` covers typography, source font reuse, glyph mapping and colors. After building at the default `/` base, `npm run test:e2e` checks the real editing and export flow. Set `REFERENCE_PDF` to a local statement path to include the private-document regressions; the document is never copied into the repository or uploaded.

Use `npm run build` for a production build. Files are processed locally in the browser and are not uploaded.

## Security baseline

The client rejects non-PDF signatures, files over 50 MB, and documents over 250 pages before rendering. Download names are sanitized against path/control characters. `src/security.ts` exposes typed audit events; a production authenticated host should forward these events to its tenant-scoped audit API rather than storing them in the browser. Client checks are a usability guard, not a security boundary: a backend worker must repeat MIME/signature, decompression, page-count, timeout and memory validation before accepting server uploads.

### Secure redaction workflow

Choose **Whiteout**, then double-click a region on a page to mark it. Review the black preview rectangles and choose **Secure copy**. The secure copy rasterizes every page and burns the marked areas into the pixels, so selectable text, hidden text, fonts, links, and annotations are not carried into that output. Keep the original and secure copy separate; regulated deployments should also perform trusted server-side rasterization and extraction verification before release.

## Current behavior

- File picker and drag-and-drop input, with type and 50 MB size validation
- Multi-page PDF rendering using PDF.js and a high-DPI canvas
- Positioned, keyboard-accessible editable text overlays
- Original PDF coordinates, decimal font size, font face, weight, color and text matrix retained for supported text PDFs
- Embedded font outlines reused in the browser and original font resources reused during export; missing Mulish glyphs use a locally bundled matching face, while other unsupported glyphs require an explicit font choice
- Solid table/background fills sampled from the original page; source text paint read from the PDF graphics state
- Export to a new PDF using pdf-lib
- Zoom, reset, progress, empty, and error states

See [TECHNICAL_SPECIFICATION.md](./TECHNICAL_SPECIFICATION.md) for architecture, limitations, and the production roadmap.

## Font preservation

The editor enables PDF.js font metadata and reads the real source font name instead of guessing from an internal ID. Embedded fonts often use private character mappings: `sourceFonts.ts` remaps their browser cmap without altering outlines, then export references the original PDF font and original character codes. This supports simple fonts and Type0 Identity-H fonts, including fonts inside Form XObjects. Standard PDF fonts use their corresponding regular/bold/italic variants.

Font size stays in PDF points through focus, typing, dragging and zoom. Longer text keeps that size and can overflow its original box. The Font selector reports the original face; choosing a different family or weight/style explicitly selects a replacement. Missing glyphs or ambiguous/unsupported source font encodings stop export with an actionable message instead of silently changing the face. A browser font that cannot be loaded is identified as an approximate preview. OCR has no embedded font to inherit and remains an estimate. Mixed-style merged runs, patterned backgrounds and arbitrary paragraph reflow are not fully supported.

Mulish subsets have an explicit exception to missing-glyph rejection: eight SIL-OFL full faces are bundled locally. Supported characters retain their original outlines and widths; only missing characters use the matching full face at the same point size. Browser preview and export use the same supplemental bytes. The UI discloses this, since a full font revision can differ slightly from the embedded subset. Fonts and their license must be deployed with the application. Invalid zero-height PDF font metrics are treated as missing when covering original text, preventing doubled text on colored panels.

Set `ORIGINAL_STATEMENT` to the local unedited statement to run `tests/statement-amounts.spec.ts`: it checks focused glyph bounds, deletion without ghost text in preview/export, and new digits absent from the embedded Mulish Black subset. No statement is uploaded. For subfolder builds, set `VITE_BASE=/CIP_PDF_EDITOR/` when building **and** running the preview tests.

Trusted-server validation policy and worker guidance are documented in server/documentPolicy.ts and server/README.md.
