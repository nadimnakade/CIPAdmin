# CIP_PDF_EDITOR font-preservation update

Public application URL: `https://1up.co.in/CIP_PDF_EDITOR/`

Upload the contents of the supplied publish folder to the IIS physical directory mapped to `/CIP_PDF_EDITOR/`. The parent IIS website name or physical disk folder does not add a segment to the public URL. Put `index.html`, `web.config`, and `assets/` directly in that application directory, without an extra publish-folder nesting level.

Upload the new assets first and replace `index.html` last. Keep older hashed assets during the upload for already-open browser sessions. Then reload the editor with Ctrl+F5. This update is not live until uploaded to the server.

The build uses `VITE_BASE=/CIP_PDF_EDITOR/`. It includes the PDF.js worker and Mulish font supplements locally. Preserve the supplied `.mjs` and `.ttf` MIME mappings in `web.config` (or the equivalent existing server configuration). Upload the entire `assets/` and `licenses/` directories, including the dynamically loaded fontkit JavaScript chunk and all eight TTF files.

Check that the JavaScript and stylesheet URLs named in the new `index.html`, and the worker URL requested when opening a PDF, all return HTTP 200 with the correct content type. They must begin `/CIP_PDF_EDITOR/assets/`.

This update fixes zero-height font metrics that left old white amounts visible on colored panels. It retains existing embedded glyphs and supplies missing Mulish characters (including 7 and 9 in the tested Black subset) from the same named full face and weight. The size remains unchanged. A different font revision can have small outline differences for newly supplied glyphs; other unavailable families still require an explicit replacement choice. OCR font styling remains estimated; existing edits already baked into an input PDF cannot be reconstructed.
