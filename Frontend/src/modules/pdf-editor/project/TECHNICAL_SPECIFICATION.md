# PDF editing module technical specification

## 1. Scope

This module lets a user open a text-based PDF, render all pages in a browser, select an existing text run, edit it inline, and download a new PDF. Processing is local by default. The implementation is an extensible baseline rather than a claim of full PDF content-stream rewriting.

### Goals

- Preserve page geometry and untouched PDF objects.
- Reuse each text run's position, text matrix, decimal point size, ink, and available original font resource.
- Keep editing responsive and usable with a pointer or keyboard.
- Make upload, rendering, editing, reset, and export states explicit.

### Non-goals for the baseline

- Reflowing paragraphs across arbitrary content streams.
- Editing text baked into images.
- Recovering an exact proprietary font when its embedded subset cannot be reused.
- Perfectly erasing text over gradients, images, transparency groups, or patterns.

## 2. Architecture

```text
File input / drop target
          |
          v
  Browser file validation
          |
          +----------------------+
          |                      |
          v                      v
 PDF.js document           Original Uint8Array
          |                      |
     page renderer               |
      /         \                |
 canvas bitmap  text extraction  |
                     |           |
                     v           |
          positioned HTML editor |
                     |           |
                     v           v
                  edit model -> pdf-lib exporter -> download
```

### Components

- `App.tsx`: document lifecycle, upload/drop behavior, zoom, edit state, reset, and export.
- `PdfPage.tsx`: page rendering, text extraction, PDF-to-viewport transforms, and editable overlays.
- `pdf.ts`: PDF-coordinate export, source resource reuse, explicit standard-font selection, and download.
- `sourceFonts.ts`: source glyph encoding, nested font resource lookup, browser cmap remapping and missing-glyph checks.
- `fontSupplements.ts`: locally bundled, SIL-OFL Mulish full faces for glyphs genuinely absent from an embedded subset; the same bytes support preview and export.
- `textAppearance.ts`: per-text graphics-state color and spacing; `textGeometry.ts`: shared geometry and original cover bounds.
- `types.ts`: serializable document and text-run models.

## 3. Technology choices

- **React + TypeScript**: predictable component state and compile-time contracts for PDF geometry.
- **PDF.js (`pdfjs-dist`)**: Mozilla's mature browser renderer. It provides page rasterization, text items, font hints, transforms, and worker-based parsing.
- **pdf-lib**: client-side modification that preserves the source document and writes replacement drawing commands.
- **Tesseract.js**: open-source WebAssembly OCR for scanned pages. It runs locally in the browser; language packs are downloaded and cached on first use.
- **HTML contenteditable overlay**: native caret, selection, input methods, and accessibility. A canvas-only editor would require rebuilding text input and selection.
- **Phosphor Icons**: one consistent, accessible icon family.
- **Fabric.js is intentionally omitted**: it is useful for freeform objects, annotations, resizing, and rotation, but adds another scene graph when the first requirement is inline text. Add it when image/shape tools enter scope.

## 4. Data and coordinate model

PDF.js returns a text item's string, transform, width, height, and internal font name. The page viewport maps those PDF coordinates into CSS pixels. Each `TextRun` stores both spaces:

- PDF space for saving: `pdfX`, `pdfY`, `pdfWidth`, `pdfHeight`, angle.
- Viewport space for editing: `left`, `top`, `width`, `height`.
- Typography hints: original text, font size, resolved CSS family.

Zoom regenerates viewport geometry but does not change the edit map. Export reads the original byte array and changed text runs, so raster rendering never degrades the PDF.

## 5. Main flows

### Upload

1. Accept picker or drop input.
2. Validate PDF extension/MIME and the browser limit.
3. Read an `ArrayBuffer` and keep an immutable `Uint8Array`.
4. Give a copy to PDF.js because its worker may transfer the buffer.
5. Surface encrypted, corrupt, or unsupported documents as an inline error.

### Render and edit

1. Load a PDF.js page and a scaled viewport.
2. Render to a high-DPI canvas capped at 2x device pixel ratio.
3. Extract text content and transform each text item into viewport coordinates.
4. Place transparent `contenteditable` spans above the canvas.
5. On focus, reveal the editable text; store input by stable page/item ID.

### Save

1. Reload the original bytes with pdf-lib.
2. For each changed run, cover the old bounds and write replacement text at its baseline.
3. Reuse the source font resource and character codes when supported; use standard fonts for an explicit replacement or an original standard font. Never shrink replacement text to fit the old box. Missing Mulish glyphs use a locally bundled matching family/weight, while the other glyphs stay on the source font. Unsupported glyphs/encodings without a matching supplement require the user to select a replacement font.
4. Save to bytes, create a temporary object URL, and download `*-edited.pdf`.

## 6. Production implementation plan

1. **Baseline editor**: upload, render, extract, inline edit, multi-page export. Implemented here.
2. **Typography fidelity**: source font registry, browser Unicode cmap remapping, original PDF resource reuse, decimal size, weight/italic detection, text matrix and solid fill preservation are implemented. Broader composite encodings, mixed-style runs and paragraph reflow remain future work.
3. **Safe redaction**: parse and rewrite content streams instead of painting white rectangles. This prevents original text from remaining searchable and handles non-white backgrounds.
4. **Layout editing**: group runs into lines and paragraphs; add resize handles, overflow warnings, undo/redo, and optional paragraph reflow.
5. **Complex-document pipeline**: detect image-only pages and offer OCR; offload large files and final content-stream rewriting to a Node worker service.
6. **Hardening**: fuzz malformed PDFs, enforce server upload limits, virus-scan server-bound files, add encrypted-PDF password UI, test assistive technology, and create visual regression fixtures.

## 7. Complex PDF considerations

### Scanned documents

Image-only pages have no editable text items. The editor now detects a page with zero extracted text runs and shows a scanned-page notice. The production OCR flow should:

1. Render the page canvas at 2x or 3x resolution.
2. Run Tesseract.js locally for English or an installed language pack.
3. Convert OCR bounding boxes into `TextRun` overlays, retaining confidence scores and detected angle.
4. Let the user correct OCR text before export.
5. Either draw corrected text over the scan (fast, but leaves original pixels underneath) or use inpainting/content-aware fill to remove source glyphs.

OCR cannot infer the original font with certainty from pixels. Use detected glyph height, estimated weight, and a similarity-ranked font fallback, with a confidence/substitution warning. Searchable-text OCR and visually exact scan editing are separate product modes.

### Embedded and non-standard fonts

PDFs often contain subset fonts whose glyph IDs do not map directly to typed Unicode. The current font adapter retains the original name, maps Unicode to source character codes, validates the renderer's SFNT tables and replaces only its browser cmap. Font outlines and metrics remain intact. Export references the original PDF font dictionary (including nested Form resources) instead of re-embedding the renderer representation. Simple fonts and Type0 Identity-H are supported.

Missing glyphs can be supplied by a bundled full Mulish face of the same name and weight. Original characters retain their source resources and advances. The UI discloses supplementation because the shipped font revision can differ from the subset. Other unavailable glyphs, genuinely ambiguous resources or unsupported encodings stop export with an explanation and require an explicit replacement-font choice. Same-named simple and composite fonts are distinguished by their encoding category. Browser font-load failures are shown as approximate previews. Scans have no original font program; OCR styling remains estimated. More complex glyph shaping/ligatures and mixed-style merged runs still require additional support.

### Multi-page and large files

The sample renders all pages for simplicity. Production should virtualize pages with `IntersectionObserver`, keep only nearby canvas bitmaps mounted, cancel out-of-view render tasks, and cache text geometry separately. Run export in a Web Worker or backend job for very large documents.

### Content-stream complexity

Text may be individually positioned by glyph, clipped, rotated, transparent, placed in forms, or drawn over images. A text item is not necessarily a semantic word or paragraph. Preserve transform matrices, character spacing, render mode, clipping, and marked-content structure when moving from overlay replacement to stream rewriting.

### Security and privacy

- Local-only processing is the safest default and is the current behavior.
- Never evaluate PDF JavaScript or launch embedded attachments.
- Set file/page/pixel limits to avoid memory exhaustion.
- If a backend is added, encrypt transit and storage, isolate parsing workers, delete temporary files, and document retention.

## 8. Testing strategy

- Unit tests for coordinate transforms, font fallback, filename generation, and fitted font size.
- Fixture PDFs for rotated text, multiple page sizes, subset fonts, Unicode, RTL, vertical text, forms, and transparency.
- Visual comparison at multiple zoom levels and device pixel ratios.
- Export checks: reopen the result in PDF.js, confirm page count, confirm new searchable text, and compare unchanged object/page rendering.
- Keyboard checks for upload, focus visibility, inline edit, reset, and save.

## 9. Known fidelity limits of this implementation

The implementation retains PDF-point sizes, text matrices, source ink and reusable embedded font outlines. It covers original text using a sampled solid background, not always white; missing or zero-height metrics receive nonzero coverage bounds. Font supplementation is limited to supported Mulish faces and is disclosed. Patterned/gradient/image backgrounds, arbitrary shaping, mixed-style runs, secure content removal and paragraph reflow are not fully supported. Covered source text still exists underneath and can remain searchable. Exact structural editing requires content-stream rewriting and access to the required font programs.
