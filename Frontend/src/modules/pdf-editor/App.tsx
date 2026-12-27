import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowCounterClockwise, DownloadSimple, FilePdf, FileText, Minus, Plus, UploadSimple } from '@phosphor-icons/react'
import { GlobalWorkerOptions, getDocument, type PDFDocumentProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { PdfPage } from './PdfPage'
import { downloadBytes, exportEditedPdf, exportRasterizedPdf, FontPreservationError } from './pdf'
import { cssColorToHex } from './textAppearance'
import { sourceFontMayCover, sourceFontMissingCharacters } from './sourceFonts'
import { getFontSupplement } from './fontSupplements'
import { StandardFonts } from 'pdf-lib'
import { recognizePdfPage } from './ocr'
import { secureFlattenPdf } from './secureFlatten'
import { exportPdfToWord } from './wordExport'
import type { RedactionRect } from './redaction'
import { auditEvent, isPdfPasswordException, MAX_PDF_BYTES, MAX_PDF_PAGES, safeDownloadName, safePdfName, validatePdfHeader, type AuditEvent } from './security'
import type { EditorDocument, TextRun } from './types'
import { getRowBackgroundClear, getRowDeletionPlan, type RowBackgroundClear } from './rowEditing'

GlobalWorkerOptions.workerSrc = workerUrl

export default function App() {
  const inputRef = useRef<HTMLInputElement>(null)
  const allRuns = useRef(new Map<number, TextRun[]>())
  const runOverrides = useRef(new Map<string, Partial<TextRun>>())
  const canvases = useRef(new Map<number, HTMLCanvasElement>())
  const [document, setDocument] = useState<EditorDocument | null>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [edits, setEdits] = useState(new Map<string, string>())
  const [pastEdits, setPastEdits] = useState<Map<string, string>[]>([])
  const [futureEdits, setFutureEdits] = useState<Map<string, string>[]>([])
  const [scale, setScale] = useState(1.25)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState('')
  const [scannedPages, setScannedPages] = useState<number[]>([])
  const [ocrBusy, setOcrBusy] = useState(false)
  const [ocrMessage, setOcrMessage] = useState('')
  const [activeTool, setActiveTool] = useState<'text' | 'whiteout' | 'annotate'>('text')
  const [ocrRuns, setOcrRuns] = useState(new Map<number, TextRun[]>())
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null)
  const [addTextMode, setAddTextMode] = useState(false)
  const [redactions, setRedactions] = useState<RedactionRect[]>([])
  const [backgroundClears, setBackgroundClears] = useState<RowBackgroundClear[]>([])
  const [passwordDialog, setPasswordDialog] = useState<{ message: string; value: string } | null>(null)
  const passwordResolver = useRef<((password?: string) => void) | null>(null)
  const auditRef = useRef<AuditEvent[]>([])
  const [, refreshStyles] = useState(0)

  const changedCount = useMemo(() => {
    let count = 0
    edits.forEach((value, id) => {
      const original = [...allRuns.current.values()].flat().find((run) => run.id === id)
      if (original && value !== original.originalText) count += 1
    })
    return count + backgroundClears.length
  }, [edits, backgroundClears])

  const requestPdfPassword = useCallback((message: string) => new Promise<string | undefined>((resolve) => {
    passwordResolver.current = resolve
    setPasswordDialog({ message, value: '' })
  }), [])

  const closePasswordDialog = (password?: string) => {
    const resolve = passwordResolver.current
    passwordResolver.current = null
    setPasswordDialog(null)
    resolve?.(password)
  }

  const openFile = useCallback(async (file?: File) => {
    if (!file) return
    setError('')
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Choose a PDF file to continue.')
      return
    }
    if (file.size > MAX_PDF_BYTES) {
      setError('This file is larger than the 50 MB browser editing limit.')
      auditRef.current.push(auditEvent({ action: 'reject', documentName: file.name, documentSize: file.size, reason: 'file-too-large' }))
      return
    }

    setBusy(true)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      if (!validatePdfHeader(bytes)) throw new Error('The file does not contain a valid PDF header.')
      let password: string | undefined
      let nextPdf: PDFDocumentProxy
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          nextPdf = await getDocument({ data: bytes.slice(), fontExtraProperties: true, ...(password ? { password } : {}) }).promise
          break
        } catch (loadError) {
          if (!isPdfPasswordException(loadError)) throw loadError
          password = await requestPdfPassword(attempt === 0
            ? 'This PDF is password protected. Enter its password to open it.'
            : 'That password was incorrect. Check it and try again.')
          if (!password) throw new Error('PDF password entry was cancelled.')
        }
      }
      if (!nextPdf!) throw new Error('The password was incorrect.')
      if (nextPdf.numPages > MAX_PDF_PAGES) {
        await nextPdf.loadingTask.destroy()
        throw new Error(`This PDF contains ${nextPdf.numPages} pages. The enterprise browser limit is ${MAX_PDF_PAGES} pages.`)
      }
      auditRef.current.push(auditEvent({ action: 'open', documentName: file.name, documentSize: file.size, pageCount: nextPdf.numPages }))
      setDocument({ name: file.name, bytes, pageCount: nextPdf.numPages })
      setPdf(nextPdf)
      setEdits(new Map())
      setPastEdits([])
      setFutureEdits([])
      allRuns.current.clear()
      runOverrides.current.clear()
      setScannedPages([])
      setOcrMessage('')
      setOcrRuns(new Map())
      setSelectedRunId(null)
      setRedactions([])
      setBackgroundClears([])
    } catch (openError) {
      const workerFailed = openError instanceof Error && /worker|dynamically imported module|module script/i.test(openError.message)
      setError(workerFailed
        ? 'The PDF engine could not load. Refresh the page; if this continues, the deployed PDF worker asset must be restored. Your file may be valid.'
        : openError instanceof Error && /password entry|password was incorrect/i.test(openError.message)
        ? openError.message
        : 'The PDF could not be opened. The password may be incorrect, or the file may be damaged or unsupported.')
    } finally {
      setBusy(false)
    }
  }, [pdf, requestPdfPassword])

  const save = async () => {
    if (!document) return
    setBusy(true)
    setError('')
    try {
      const runs = [...allRuns.current.values()].flat().map((run) => ({
        ...run,
        text: edits.get(run.id) ?? run.originalText,
      }))
      let bytes: Uint8Array
      try {
        bytes = await exportEditedPdf(document.bytes, runs, backgroundClears)
      } catch (exportError) {
        // PDF.js can render permission-encrypted PDFs that pdf-lib cannot
        // open. Export a visual copy from the rendered canvases in that case.
        if (exportError instanceof FontPreservationError) throw exportError
        const pages = []
        for (let index = 0; index < document.pageCount; index += 1) {
          const page = await pdf?.getPage(index + 1)
          if (!page) throw new Error('The PDF page is no longer available.')
          const viewport = page.getViewport({ scale: 1 })
          // Do not reuse the 125% preview canvas: permission-encrypted PDFs
          // are exported as images, so render a fresh 3x canvas to avoid blur.
          const renderScale = 3
          const highResViewport = page.getViewport({ scale: renderScale })
          const canvas = globalThis.document.createElement('canvas')
          canvas.width = Math.ceil(highResViewport.width)
          canvas.height = Math.ceil(highResViewport.height)
          const context = canvas.getContext('2d')
          if (!context) throw new Error('Could not create a high-resolution export canvas.')
          await page.render({ canvas, canvasContext: context, viewport: highResViewport }).promise
          pages.push({ canvas, width: viewport.width, height: viewport.height })
        }
        bytes = await exportRasterizedPdf(pages, runs, backgroundClears)
      }
      const basename = document.name.replace(/\.pdf$/i, '')
      const outputName = safePdfName(`${basename}-edited.pdf`)
      auditRef.current.push(auditEvent({ action: 'export', documentName: outputName, documentSize: bytes.byteLength, pageCount: document.pageCount }))
      downloadBytes(bytes, outputName)
    } catch (saveError) {
      setError(saveError instanceof FontPreservationError ? saveError.message : saveError instanceof Error && /encrypted|password/i.test(saveError.message)
        ? 'This PDF is encrypted and could not be exported in the browser. Unlock it first, then try again.'
        : 'The edited PDF could not be exported. Your changes are still in the editor.')
    } finally {
      setBusy(false)
    }
  }

  const secureFlatten = async () => {
    if (!document || !pdf || !window.confirm('Create a secure flattened copy? This removes all selectable text, links, annotations and embedded fonts.')) return
    setBusy(true); setError('')
    try {
      if (!redactions.length) { setError('Choose Whiteout and place at least one redaction area first.'); setBusy(false); return }
      const bytes = await secureFlattenPdf(pdf, { redactions })
      const outputName = safePdfName(`${document.name.replace(/\.pdf$/i, '')}-secure-flattened.pdf`)
      auditRef.current.push(auditEvent({ action: 'export', documentName: outputName, documentSize: bytes.byteLength, pageCount: document.pageCount }))
      downloadBytes(bytes, outputName)
    } catch (flattenError) { setError(flattenError instanceof Error ? flattenError.message : 'Secure flattening failed.') }
    finally { setBusy(false) }
  }

  const exportWord = async () => {
    if (!document || !pdf) return
    setBusy(true); setError('')
    try {
      const runs = [...allRuns.current.values()].flat().map((run) => ({ ...run, text: edits.get(run.id) ?? run.originalText }))
      const blob = await exportPdfToWord(pdf, runs)
      const outputName = safeDownloadName(`${document.name.replace(/\.pdf$/i, '')}-editable.docx`, '.docx')
      const url = URL.createObjectURL(blob)
      const anchor = window.document.createElement('a')
      anchor.href = url; anchor.download = outputName; anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      auditRef.current.push(auditEvent({ action: 'export', documentName: outputName, documentSize: blob.size, pageCount: document.pageCount }))
    } catch (wordError) { setError(wordError instanceof Error ? wordError.message : 'The Word document could not be created.') }
    finally { setBusy(false) }
  }

  const commitEdits = (next: Map<string, string>) => {
    setEdits(current => {
      setPastEdits(history => [...history.slice(-49), current])
      setFutureEdits([])
      return next
    })
  }
  const undo = () => setPastEdits(history => {
    const previous = history[history.length - 1]
    if (!previous) return history
    setEdits(current => { setFutureEdits(future => [current, ...future].slice(0, 50)); return previous })
    return history.slice(0, -1)
  })
  const redo = () => setFutureEdits(history => {
    const next = history[0]
    if (!next) return history
    setEdits(current => { setPastEdits(past => [...past, current].slice(-50)); return next })
    return history.slice(1)
  })
  const reset = () => {
    commitEdits(new Map())
    setBackgroundClears([])
    setSelectedRunId(null)
    refreshStyles(value => value + 1)
  }
  const onEdit = (id: string, value: string) => setEdits((current) => {
    const next = new Map(current).set(id, value)
    setPastEdits(history => [...history.slice(-49), current])
    setFutureEdits([])
    return next
  })
  const onMove = (id: string, pdfDx: number, pdfDy: number) => {
    for (const [pageIndex, runs] of allRuns.current) {
      const run = runs.find((item) => item.id === id)
      if (!run) continue
      run.pdfX += pdfDx
      run.pdfY += pdfDy
      run.modified = true
      runOverrides.current.set(id, { ...runOverrides.current.get(id), pdfX: run.pdfX, pdfY: run.pdfY, modified: true })
      allRuns.current.set(pageIndex, [...runs])
      refreshStyles(value => value + 1)
      return
    }
  }
  const onStyle = (id: string, patch: Partial<TextRun>) => {
    if (('fontFamily' in patch || 'fontWeight' in patch || 'fontStyle' in patch) && !patch.sourceFont) {
      // A deliberate face/weight change selects a standard replacement. Size,
      // color, alignment and position changes keep the embedded original.
      const current = [...allRuns.current.values()].flat().find(run => run.id === id)
      const family = current?.sourceFont?.fallbackFamily ?? current?.fontFamily ?? 'sans-serif'
      const replacement = /courier|mono/i.test(family) ? 'Courier' : /serif|times/i.test(family) && !/sans/i.test(family) ? 'Times New Roman' : 'Helvetica'
      patch = { fontFamily: replacement, ...patch, sourceFont: undefined, browserFontFamily: undefined }
    }
    for (const [pageIndex, runs] of allRuns.current) {
      const index = runs.findIndex((item) => item.id === id)
      if (index < 0) continue
      const next = runs.map((run, runIndex) => runIndex === index ? { ...run, ...patch, modified: true } : run)
      allRuns.current.set(pageIndex, next)
      runOverrides.current.set(id, { ...runOverrides.current.get(id), ...patch, modified: true })
      setOcrRuns(current => current.has(pageIndex) ? new Map(current).set(pageIndex, next) : current)
      refreshStyles(value => value + 1)
      return
    }
  }
  const onFontChange = (id: string, value: string) => {
    if (value.startsWith('standard:')) {
      onStyle(id, { fontFamily: value.slice('standard:'.length), sourcePageIndex: undefined })
      return
    }
    if (!value.startsWith('pdf:')) return
    const candidate = [...allRuns.current.values()].flat().find(run => `pdf:${run.pageIndex}:${run.fontName}` === value && run.sourceFont)
    if (!candidate?.sourceFont) return
    onStyle(id, {
      fontFamily: candidate.sourceFont.name,
      fontName: candidate.fontName,
      sourceFont: candidate.sourceFont,
      sourcePageIndex: candidate.pageIndex,
      browserFontFamily: candidate.sourceFont.browserFamily,
      fontWeight: candidate.sourceFont.fontWeight,
      fontStyle: candidate.sourceFont.fontStyle,
    })
  }
  const deleteSelectedRow = () => {
    if (!selectedRunId) return
    const selected = [...allRuns.current.values()].flat().find(run => run.id === selectedRunId)
    if (!selected) return
    const pageRuns = allRuns.current.get(selected.pageIndex) ?? []
    const plan = getRowDeletionPlan(pageRuns, selectedRunId)
    if (!plan) return

    setEdits(current => {
      const next = new Map(current)
      plan.deleteIds.forEach(id => next.set(id, ''))
      setPastEdits(history => [...history.slice(-49), current])
      setFutureEdits([])
      return next
    })

    const shifted = new Set(plan.shiftIds)
    const nextRuns = pageRuns.map(run => {
      if (!shifted.has(run.id)) return run
      const next = { ...run, pdfY: run.pdfY + plan.shiftPdfY, modified: true }
      runOverrides.current.set(run.id, { ...runOverrides.current.get(run.id), pdfY: next.pdfY, modified: true })
      return next
    })
    allRuns.current.set(selected.pageIndex, nextRuns)
    setSelectedRunId(null)
    refreshStyles(value => value + 1)
  }
  const clearSelectedRowBackground = () => {
    if (!selectedRunId) return
    const selected = [...allRuns.current.values()].flat().find(run => run.id === selectedRunId)
    if (!selected) return
    const pageRuns = allRuns.current.get(selected.pageIndex) ?? []
    const clear = getRowBackgroundClear(pageRuns, selectedRunId)
    if (!clear) return
    setBackgroundClears(current => [...current.filter(item => !(item.pageIndex === clear.pageIndex && Math.abs(item.y - clear.y) < 1)), clear])
    // This is a background-only edit. Do not mark the text runs modified:
    // doing so would make the browser repaint them with an approximate font.
    setSelectedRunId(null)
    refreshStyles(value => value + 1)
  }
  const selectedRun = selectedRunId ? [...allRuns.current.values()].flat().find((run) => run.id === selectedRunId) : undefined
  const pageFonts = selectedRun
    ? [...new Map((allRuns.current.get(selectedRun.pageIndex) ?? []).filter(run => run.sourceFont && (run.sourcePageIndex ?? run.pageIndex) === selectedRun.pageIndex).map(run => [run.fontName, run])).values()]
    : []
  const otherPageFonts = selectedRun
    ? [...new Map([...allRuns.current.entries()].filter(([index]) => index !== selectedRun.pageIndex)
      .flatMap(([index, runs]) => runs.filter(run => run.sourceFont && (run.sourcePageIndex ?? run.pageIndex) === index).map(run => [`${index}:${run.fontName}`, run] as const))).entries()]
    : []
  const selectedFontValue = selectedRun?.sourceFont ? `pdf:${selectedRun.sourcePageIndex ?? selectedRun.pageIndex}:${selectedRun.fontName}` : `standard:${selectedRun?.fontFamily ?? 'Helvetica'}`
  const selectedText = selectedRun ? edits.get(selectedRun.id) ?? selectedRun.originalText : ''
  const selectedTextChanged = Boolean(selectedRun && selectedText !== selectedRun.originalText)
  const missingGlyphs = selectedTextChanged && selectedRun?.sourceFont?.data ? sourceFontMissingCharacters(selectedRun.sourceFont, selectedText)
    .filter(char => !sourceFontMayCover(selectedRun.sourceFont!, char) && !getFontSupplement(selectedRun.sourceFont!)?.hasCharacter(char)) : []
  const approximatePreview = Boolean(selectedTextChanged && selectedRun?.sourceFont && !selectedRun.browserFontFamily && !Object.values(StandardFonts).includes(selectedRun.sourceFont.name as StandardFonts))
  const supplementedGlyphs = selectedTextChanged && selectedRun?.sourceFont ? sourceFontMissingCharacters(selectedRun.sourceFont, selectedText)
    .filter(char => getFontSupplement(selectedRun.sourceFont!)?.hasCharacter(char)) : []
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setSelectedRunId(null); setAddTextMode(false); return }
      if (!(event.ctrlKey || event.metaKey)) return
      if (event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? redo() : undo() }
      if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo() }
      if (event.key.toLowerCase() === 's' && document) { event.preventDefault(); void save() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })
  const runOcr = async () => {
    if (!document || !pdf) return
    setOcrBusy(true)
    setOcrMessage('Loading local OCR…')
    try {
      let count = 0
      for (const index of [...scannedPages].sort((a, b) => a - b)) {
        if (ocrRuns.has(index)) continue
        const page = await pdf.getPage(index + 1)
        const runs = await recognizePdfPage(page, index, progress => setOcrMessage(`Reading page ${index + 1}: ${Math.round(progress * 100)}%`))
        if (runs.length) {
          allRuns.current.set(index, runs)
          setOcrRuns(current => new Map(current).set(index, runs))
        }
        count += runs.length
      }
      setOcrMessage(count ? `${count} lines ready. Click a line to edit, then Save PDF. Font and color are estimated; review your changes.` : 'No additional text found. Try a clearer scan.')
    } catch (ocrError) {
      setOcrMessage(ocrError instanceof Error ? ocrError.message : 'OCR failed.')
    } finally {
      setOcrBusy(false)
    }
  }

  return (
    <div className="app">
      <header className="toolbar">
        <div className="brand"><FilePdf size={23} weight="fill" /><span>Paperwork</span></div>
        {document ? (
          <>
            <div className="document-meta">
              <strong title={document.name}>{document.name}</strong>
              <span>{document.pageCount} {document.pageCount === 1 ? 'page' : 'pages'} · {changedCount} edits</span>
            </div>
            <div className="toolbar-actions">
              <div className="zoom-control" aria-label="Zoom controls">
                <button aria-label="Zoom out" onClick={() => setScale((value) => Math.max(.6, value - .15))}><Minus /></button>
                <output>{Math.round(scale * 100)}%</output>
                <button aria-label="Zoom in" onClick={() => setScale((value) => Math.min(2.5, value + .15))}><Plus /></button>
              </div>
              <button className="button secondary" onClick={reset} disabled={!changedCount || busy}><ArrowCounterClockwise />Reset</button>
              <button className="button primary" onClick={save} disabled={busy || ocrBusy}><DownloadSimple />Save PDF</button>
              <button className="button secondary" onClick={() => void exportWord()} disabled={busy || ocrBusy || !pdf} title="Export selectable PDF text as an editable Word document"><FileText />Word</button>
              <button className="button secondary" onClick={() => void secureFlatten()} disabled={busy || ocrBusy} title="Create a flattened non-searchable copy">Secure copy</button>
            </div>
          </>
        ) : <><nav className="top-nav" aria-label="Primary"><button className="active">All tools</button><button>Edit PDF</button><button>OCR</button></nav><span className="brand-note">Private, open-source PDF tools</span></>}
      </header>

      <main className={document ? 'workspace' : 'welcome'}>
        {error && <div className="error" role="alert">{error}</div>}
        {!document ? (
          <div
            className={`drop-zone ${dragging ? 'is-dragging' : ''}`}
            onDragEnter={(event) => { event.preventDefault(); setDragging(true) }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => { if (event.currentTarget === event.target) setDragging(false) }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              void openFile(event.dataTransfer.files[0])
            }}
          >
            <div className="upload-icon"><UploadSimple size={30} /></div>
            <h1>Your PDF, your way.</h1>
            <p>Choose a focused tool, keep your files on this device, and finish without a cloud upload.</p>
            <button className="button primary large" onClick={() => inputRef.current?.click()} disabled={busy}>
              <UploadSimple />{busy ? 'Opening PDF…' : 'Choose PDF'}
            </button>
            <span>or drop a file here · PDF up to 50 MB</span>
            <div className="tool-grid" aria-label="PDF tools">
              <button className="tool-card selected" onClick={() => inputRef.current?.click()}><strong>Edit PDF</strong><span>Edit existing text and add content</span></button>
              <button className="tool-card" onClick={() => inputRef.current?.click()}><strong>OCR</strong><span>Make scanned pages searchable</span></button>
              <button className="tool-card disabled" disabled><strong>Merge</strong><span>Combine multiple PDF files</span></button>
              <button className="tool-card disabled" disabled><strong>Fill & sign</strong><span>Complete forms and signatures</span></button>
            </div>
          </div>
        ) : (
          <>
            <div className="editor-tools" role="toolbar" aria-label="PDF editing tools">
              <div className="toolbox-title"><strong>Tools</strong><span>PDF editor</span></div>
              <div className="toolbox-primary">
                {(['Text', 'Links', 'Forms', 'Images', 'Sign', 'Whiteout', 'Annotate', 'Shapes'] as const).map((tool) => <button key={tool} title={`${tool} tool`} className={activeTool === tool.toLowerCase() ? 'active' : ''} onClick={() => { if (tool === 'Text' || tool === 'Whiteout' || tool === 'Annotate') setActiveTool(tool.toLowerCase() as typeof activeTool) }}><span>{tool === 'Text' ? 'T' : tool === 'Whiteout' ? '⌫' : tool === 'Sign' ? '✎' : '◌'}</span>{tool}</button>)}
              </div>
              <div className="toolbox-history">
                <button onClick={undo} disabled={!pastEdits.length}>Undo</button>
                <button onClick={redo} disabled={!futureEdits.length}>Redo</button>
              </div>
              <button className={`toolbox-add ${addTextMode ? 'active' : ''}`} onClick={() => setAddTextMode(value => !value)}>＋ Add text</button>
              {selectedRun && <>
                <div className="toolbox-section-label">Text properties</div>
                <label className="style-control">Font <select value={selectedFontValue} onChange={(event) => onFontChange(selectedRun.id, event.target.value)}>
                  {pageFonts.length > 0 && <optgroup label="PDF fonts on this page">{pageFonts.map(run => <option key={run.fontName} value={`pdf:${run.pageIndex}:${run.fontName}`}>{run.sourceFont!.name.replace(/^[A-Z]{6}\+/, '')} (PDF)</option>)}</optgroup>}
                  <optgroup label="Replacement fonts"><option value="standard:Helvetica">Helvetica</option><option value="standard:Times New Roman">Times New Roman</option><option value="standard:Courier">Courier</option></optgroup>
                  {otherPageFonts.length > 0 && <optgroup label="PDF fonts on other pages">{otherPageFonts.map(([key, run]) => <option key={key} value={`pdf:${key}`}>{run.sourceFont!.name.replace(/^[A-Z]{6}\+/, '')} · page {run.pageIndex + 1}</option>)}</optgroup>}
                </select></label>
                <label className="style-control">Size <input type="number" min="1" max="200" step="0.1" value={Number(selectedRun.fontSize.toFixed(3))} onChange={(event) => { const size = Number(event.target.value); if (Number.isFinite(size) && size >= 1 && size <= 200) onStyle(selectedRun.id, { fontSize: size }) }} /></label>
                <label className="style-control">Width <input type="number" min="8" max="2000" value={Math.round(selectedRun.width)} onChange={(event) => { const width = Number(event.target.value); onStyle(selectedRun.id, { width, pdfWidth: width / scale }) }} /></label>
                <div className="toolbox-format-row">
                  <button title="Bold" className={selectedRun.fontWeight === 'bold' ? 'active' : ''} onClick={() => onStyle(selectedRun.id, { fontWeight: selectedRun.fontWeight === 'bold' ? 'normal' : 'bold' })}>B</button>
                  <button title="Italic" className={selectedRun.fontStyle === 'italic' ? 'active' : ''} onClick={() => onStyle(selectedRun.id, { fontStyle: selectedRun.fontStyle === 'italic' ? 'normal' : 'italic' })}>I</button>
                  <button title="Align left" className={selectedRun.textAlign === 'left' ? 'active' : ''} onClick={() => onStyle(selectedRun.id, { textAlign: 'left' })}>L</button>
                  <button title="Align center" className={selectedRun.textAlign === 'center' ? 'active' : ''} onClick={() => onStyle(selectedRun.id, { textAlign: 'center' })}>C</button>
                  <button title="Align right" className={selectedRun.textAlign === 'right' ? 'active' : ''} onClick={() => onStyle(selectedRun.id, { textAlign: 'right' })}>R</button>
                </div>
                <label className="style-control">Color <input type="color" value={cssColorToHex(selectedRun.color)} onChange={(event) => onStyle(selectedRun.id, { color: event.target.value })} /></label>
                <div className="toolbox-section-label">Selection</div>
                <div className="toolbox-actions">
                  <button onClick={() => { onEdit(selectedRun.id, ''); setSelectedRunId(null) }}>Delete text</button>
                  <button onClick={clearSelectedRowBackground} title="Remove the background color across this complete row">Remove background</button>
                  <button onClick={deleteSelectedRow} title="Delete every text item on this row and close the gap">Delete row</button>
                </div>
              </>}
            </div>
            {missingGlyphs.length > 0 && <div className="font-notice" role="status">Some replacement characters are outside this PDF’s embedded font subset. Existing characters keep the original face; missing characters use a locally bundled fallback on export. The fallback may look different—review the saved PDF.</div>}
            {supplementedGlyphs.length > 0 && <div className="font-supplement-info" role="status">New characters absent from the PDF use a bundled {getFontSupplement(selectedRun!.sourceFont!)!.name} face at the original size. Existing characters keep the embedded font. Font revisions can differ slightly; review the result.</div>}
            {approximatePreview && <div className="font-notice" role="status">This original font cannot be loaded for browser editing. The preview uses an approximate face; export will try to keep the PDF’s original font. Choose another Font if you prefer matching preview and export.</div>}
            <aside className="hint"><strong>{activeTool === 'text' ? 'Text tool' : activeTool === 'whiteout' ? 'Whiteout tool' : 'Annotate tool'}</strong><span>{activeTool === 'text' ? 'Click a text line on the page to edit it.' : activeTool === 'whiteout' ? 'Double-click on the page to place a secure redaction area.' : 'Annotation placement is the next enabled editing action.'}</span></aside>
            {redactions.length > 0 && <div className="font-supplement-info" role="status">{redactions.length} secure redaction area{redactions.length === 1 ? '' : 's'} marked. Use Secure copy to permanently flatten them.</div>}
            {scannedPages.length > 0 && <div className="scan-notice" role="status"><strong>Scanned page{scannedPages.length > 1 ? 's' : ''} detected</strong><span>Page {scannedPages.map((page) => page + 1).join(', ')} contains an image instead of selectable text.</span><button className="button primary" onClick={() => void runOcr()} disabled={ocrBusy || scannedPages.every(page => ocrRuns.has(page))}>{ocrBusy ? 'Running OCR…' : 'Run Local OCR'}</button>{ocrMessage && <small>{ocrMessage}</small>}</div>}
            <div className="pages">
              {pdf && Array.from({ length: document.pageCount }, (_, pageIndex) => (
                <PdfPage
                  key={pageIndex}
                  pdf={pdf}
                  pageIndex={pageIndex}
                  scale={scale}
                  ocrRuns={ocrRuns.get(pageIndex)}
                  edits={edits}
                  onEdit={onEdit}
                  onScanned={(index, scanned) => setScannedPages((current) => scanned ? [...new Set([...current, index])] : current.filter((page) => page !== index))}
                  onCanvas={(index, canvas) => canvases.current.set(index, canvas)}
                  onMove={onMove}
                  redactionMode={activeTool === 'whiteout'} redactions={redactions}
                  backgroundClears={backgroundClears}
                  onAddRedaction={rect => setRedactions(current => [...current, rect])}
                  onFocusRun={setSelectedRunId}
                  addTextMode={addTextMode}
                  overrides={runOverrides.current}
                  onRuns={(index, runs) => { allRuns.current.set(index, runs.map(run => ({ ...run, ...runOverrides.current.get(run.id) }))); refreshStyles(value => value + 1) }}
                />
              ))}
            </div>
          </>
        )}
      </main>
      {busy && document && <div className="busy-bar" role="status">Working on your PDF…</div>}
      {passwordDialog && <div className="dialog-backdrop">
        <form className="password-dialog" role="dialog" aria-modal="true" aria-labelledby="pdf-password-title" onSubmit={(event) => {
          event.preventDefault()
          if (passwordDialog.value) closePasswordDialog(passwordDialog.value)
        }}>
          <div className="password-lock" aria-hidden="true">PDF</div>
          <h2 id="pdf-password-title">Unlock PDF</h2>
          <p>{passwordDialog.message}</p>
          <label htmlFor="pdf-password">PDF password</label>
          <input id="pdf-password" type="password" autoFocus autoComplete="current-password" value={passwordDialog.value}
            onChange={event => setPasswordDialog(current => current ? { ...current, value: event.target.value } : current)} />
          <div className="password-actions">
            <button className="button dialog-cancel" type="button" onClick={() => closePasswordDialog()}>Cancel</button>
            <button className="button primary" type="submit" disabled={!passwordDialog.value}>Unlock PDF</button>
          </div>
          <small>The password is used only in this browser and is not stored or uploaded.</small>
        </form>
      </div>}
      <input ref={inputRef} className="visually-hidden" type="file" accept="application/pdf,.pdf" onChange={(event) => void openFile(event.target.files?.[0])} />
    </div>
  )
}
