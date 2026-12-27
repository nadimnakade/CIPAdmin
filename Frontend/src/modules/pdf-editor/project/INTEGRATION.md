# Integrating the PDF editor into an existing React app

## 1. Install the runtime dependencies

From the existing React project:

```bash
npm install pdfjs-dist pdf-lib @pdf-lib/fontkit tesseract.js @phosphor-icons/react
```

Copy these module files into a feature folder, for example `src/features/pdf-editor/`:

```text
App.tsx
PdfPage.tsx
pdf.ts
ocr.ts
textColor.ts
textAppearance.ts
textGeometry.ts
sourceFonts.ts
fontSupplements.ts
assets/fonts/
types.ts
styles.css
```

The module entry point is `src/index.ts`:

```ts
export { default as PdfEditor } from './App'
```

## 2. Render it inside an existing route

```tsx
import { PdfEditor } from './features/pdf-editor'
import './features/pdf-editor/styles.css'

export function EditPdfRoute() {
  return <PdfEditor />
}
```

With React Router:

```tsx
<Route path="/pdf/edit" element={<EditPdfRoute />} />
```

The editor owns its upload, PDF.js document, edit map, OCR state, zoom, and download state. It does not require Redux, Zustand, a database, or an API server.

The existing CIPAdmin integration already aliases `@pdf-editor` to this repository's `src` directory. It shares these files directly; no separate copy is needed. Rebuild both applications when deploying the update. Keep `fontExtraProperties: true` in PDF.js initialization: exact source-font registration and export depend on it.

Include `public/licenses/Mulish-OFL.txt` in the host's distribution. Keep the local TTF assets referenced by `fontSupplements.ts`; Vite fingerprints them automatically. The optional matching-face loader only fetches the application's own assets, never a third-party font service.

## 3. Vite and worker setup

The existing `App.tsx` imports the PDF.js worker as a Vite asset:

```ts
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
GlobalWorkerOptions.workerSrc = workerUrl
```

Keep that import in the feature bundle. Do not import the worker from a CDN. For a different bundler, copy `pdf.worker.min.mjs` to the public assets directory and set `GlobalWorkerOptions.workerSrc` to its public URL.

## 4. CSS isolation

The current stylesheet uses feature class names such as `.pdf-page`, `.text-run`, `.toolbar`, and `.workspace`. In a host application with global CSS, prefix them with `.pdf-editor` or load the editor in a CSS module. The simplest safe wrapper is:

```tsx
<div className="pdf-editor">
  <PdfEditor />
</div>
```

Then prefix the selectors in `styles.css` if the host application has conflicting `.toolbar`, `.button`, or `.error` rules.

## 5. OCR behavior

OCR runs in the browser with Tesseract.js. The first OCR action downloads and caches the English worker and language data. No PDF is uploaded to a service. If the host app has a Content Security Policy, allow the worker and cached language assets used by Tesseract.js.

To add another language, change the worker initialization in `ocr.ts`:

```ts
const worker = await createWorker('hin')
```

For a multi-language worker, use a language combination supported by the installed Tesseract language data.

## 6. Existing app state and authentication

The module does not read cookies, localStorage, authentication state, or host routing. The host app can place it behind an authenticated route without changes. If the host app needs to receive the exported bytes instead of downloading them, extract `exportEditedPdf` from `pdf.ts` and call it from the host action:

```ts
const editedBytes = await exportEditedPdf(originalBytes, runs)
```

## 7. Production checklist

- Keep the PDF size limit and add an application-specific memory limit.
- Test the PDF.js worker path in the host build and production deployment.
- Add `pdf.worker.min.mjs` to any CSP and static asset allowlist.
- Use a feature-specific CSS prefix or CSS modules.
- Virtualize pages for very large documents.
- Run OCR one page at a time and show progress.
- Treat OCR font, color, and background values as estimates.
- Do not use the whiteout export path as secure redaction; use content-stream removal for sensitive data.
