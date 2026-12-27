import { useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy, PageViewport } from 'pdfjs-dist'
import { estimateBackgroundColor, estimateInkColor } from './textColor'
import { collectTextPaints } from './textAppearance'
import { collectPageSourceFonts, registerSourceFont } from './sourceFonts'
import { prepareFontSupplement } from './fontSupplements'
import { browserMetrics, cssFontWeight, projectRun, sourceCover } from './textGeometry'
import type { TextRun } from './types'
import type { RedactionRect } from './redaction'
import type { RowBackgroundClear } from './rowEditing'

type Props = {
  pdf: PDFDocumentProxy
  pageIndex: number
  scale: number
  ocrRuns?: TextRun[]
  edits: Map<string, string>
  onRuns: (pageIndex: number, runs: TextRun[]) => void
  onEdit: (id: string, value: string) => void
  onScanned: (pageIndex: number, scanned: boolean) => void
  onCanvas: (pageIndex: number, canvas: HTMLCanvasElement) => void
  onMove: (id: string, pdfDx: number, pdfDy: number) => void
  onFocusRun: (id: string) => void
  addTextMode: boolean
  overrides: Map<string, Partial<TextRun>>
  redactionMode?: boolean
  redactions?: RedactionRect[]
  onAddRedaction?: (rect: RedactionRect) => void
  backgroundClears?: RowBackgroundClear[]
}

function BackgroundClearPreview({ clear, viewport, source }: { clear: RowBackgroundClear; viewport: PageViewport; source: HTMLCanvasElement }) {
  const patchRef = useRef<HTMLCanvasElement>(null)
  const [x1, y1] = viewport.convertToViewportPoint(clear.x, clear.y)
  const [x2, y2] = viewport.convertToViewportPoint(clear.x + clear.width, clear.y + clear.height)
  const left = Math.min(x1, x2), top = Math.min(y1, y2)
  const width = Math.abs(x2 - x1), height = Math.abs(y2 - y1)

  useEffect(() => {
    const patch = patchRef.current
    if (!patch || width < 1 || height < 1) return
    const ratio = source.width / viewport.width
    const sx = Math.max(0, Math.floor(left * ratio)), sy = Math.max(0, Math.floor(top * ratio))
    const sw = Math.min(source.width - sx, Math.max(1, Math.ceil(width * ratio)))
    const sh = Math.min(source.height - sy, Math.max(1, Math.ceil(height * ratio)))
    patch.width = sw; patch.height = sh
    const context = patch.getContext('2d', { willReadFrequently: true })
    if (!context) return
    context.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh)
    const image = context.getImageData(0, 0, sw, sh)
    const histogram = new Map<number, number>()
    for (let index = 0; index < image.data.length; index += 4) {
      const r = image.data[index] >> 4, g = image.data[index + 1] >> 4, b = image.data[index + 2] >> 4
      const key = (r << 8) | (g << 4) | b
      histogram.set(key, (histogram.get(key) ?? 0) + 1)
    }
    const dominant = [...histogram].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0xfff
    const background = [((dominant >> 8) & 15) * 17, ((dominant >> 4) & 15) * 17, (dominant & 15) * 17]
    for (let index = 0; index < image.data.length; index += 4) {
      const distance = Math.hypot(image.data[index] - background[0], image.data[index + 1] - background[1], image.data[index + 2] - background[2])
      if (distance < 55) image.data[index] = image.data[index + 1] = image.data[index + 2] = 255
    }
    context.putImageData(image, 0, 0)
  }, [clear, height, left, source, top, viewport, width])

  return <canvas ref={patchRef} className="background-clear-preview" aria-hidden="true" style={{ left, top, width, height }} />
}

export function PdfPage({ pdf, pageIndex, scale, ocrRuns, edits, onRuns, onEdit, onScanned, onCanvas, onMove, onFocusRun, addTextMode, overrides, redactionMode, redactions = [], onAddRedaction, backgroundClears = [] }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [runs, setRuns] = useState<TextRun[]>([])
  const [viewport, setViewport] = useState<PageViewport>()
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [renderError, setRenderError] = useState('')

  useEffect(() => {
    let cancelled = false
    let renderTask: { cancel: () => void; promise: Promise<unknown> } | undefined
    setRenderError('')
    setRuns([])
    async function render() {
      const page = await pdf.getPage(pageIndex + 1)
      const nextViewport = page.getViewport({ scale })
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      const canvas = canvasRef.current
      if (!canvas || cancelled) return
      onCanvas(pageIndex, canvas)
      canvas.width = Math.floor(nextViewport.width * ratio)
      canvas.height = Math.floor(nextViewport.height * ratio)
      canvas.style.width = `${nextViewport.width}px`
      canvas.style.height = `${nextViewport.height}px`
      setViewport(nextViewport)
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      renderTask = page.render({ canvas, canvasContext: context, viewport: nextViewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      const [textContent, sourceFonts, paintFor] = await Promise.all([page.getTextContent(), collectPageSourceFonts(page), collectTextPaints(page), renderTask.promise])
      if (cancelled) return
      await Promise.all([...sourceFonts.values()].map(async font => {
        await registerSourceFont(font)
        await prepareFontSupplement(font)
      }))
      if (cancelled) return
      const nextRuns: TextRun[] = []
      textContent.items.forEach((item, index) => {
        if (!('str' in item) || !item.str.trim()) return
        const fontSize = Math.hypot(item.transform[2], item.transform[3])
        if (!fontSize) return
        const style = textContent.styles[item.fontName]
        const font = sourceFonts.get(item.fontName)
        const paint = paintFor(item.fontName, item.str)
        const run: TextRun = {
          id: `${pageIndex}-${index}`, pageIndex, originalText: item.str, text: item.str,
          pdfX: item.transform[4], pdfY: item.transform[5],
          originalPdfX: item.transform[4], originalPdfY: item.transform[5],
          pdfWidth: item.width, originalPdfWidth: item.width, pdfHeight: fontSize,
          left: 0, top: 0, width: item.width * scale, height: fontSize * scale,
          fontSize, fontFamily: font?.name ?? style?.fontFamily ?? 'sans-serif', fontName: item.fontName,
          sourceFont: font, browserFontFamily: font?.browserFamily,
          fontWeight: font?.fontWeight ?? 'normal', fontStyle: font?.fontStyle ?? 'normal',
          ascent: style?.ascent ?? .85, descent: style?.descent ?? -.2,
          textAlign: 'left', color: '#000000',
          angle: Math.atan2(item.transform[1], item.transform[0]) * 180 / Math.PI,
          textMatrix: item.transform.slice(0, 4).map(value => value / fontSize) as [number, number, number, number],
          charSpacing: paint?.fontSize ? paint.charSpacing * fontSize / paint.fontSize : 0,
          wordSpacing: paint?.fontSize ? paint.wordSpacing * fontSize / paint.fontSize : 0,
          opacity: paint?.opacity ?? 1,
        }
        // Sample the whole original glyph box: a baseline strip can be
        // dominated by letter stems or a table border in small text.
        const geometry = projectRun(run, nextViewport)
        const cover = sourceCover(run)
        const [a, b, c, d] = geometry.matrix
        const corners = [[cover.x, -cover.y], [cover.x + cover.width, -cover.y], [cover.x, -cover.y - cover.height], [cover.x + cover.width, -cover.y - cover.height]]
          .map(([x, y]) => [geometry.left + (a * x + c * y) * geometry.scale, geometry.baseline + (b * x + d * y) * geometry.scale])
        const left = Math.max(0, Math.floor(Math.min(...corners.map(([x]) => x)) * ratio))
        const top = Math.max(0, Math.floor(Math.min(...corners.map(([, y]) => y)) * ratio))
        const right = Math.min(canvas.width, Math.ceil(Math.max(...corners.map(([x]) => x)) * ratio))
        const bottom = Math.min(canvas.height, Math.ceil(Math.max(...corners.map(([, y]) => y)) * ratio))
        if (right > left && bottom > top) {
          const pixels = context.getImageData(left, top, right - left, bottom - top).data
          run.background = estimateBackgroundColor(pixels)
          run.color = estimateInkColor(pixels)
        }
        if (paint?.color) run.color = paint.color
        const metrics = browserMetrics(run, geometry.scale)
        run.left = geometry.left
        run.top = geometry.baseline - metrics.ascent
        nextRuns.push(run)
      })
      const displayed = ocrRuns ?? nextRuns
      setRuns(displayed)
      onRuns(pageIndex, displayed)
      onScanned(pageIndex, nextRuns.length === 0)
    }
    void render().catch(error => { if (!cancelled) { console.error('Page rendering failed', error); setRenderError('This page could not be rendered. Try reopening the PDF.') } })
    return () => { cancelled = true; renderTask?.cancel() }
  }, [pdf, pageIndex, scale, ocrRuns])

  return (
    <section className="page-shell" aria-label={`Page ${pageIndex + 1}`}>
      <div className="page-number">{pageIndex + 1}</div>
      {renderError && <div className="page-error" role="alert">{renderError}</div>}
      <div className="pdf-page" style={{ width: viewport?.width ?? 0, height: viewport?.height ?? 0 }}>
        <canvas ref={canvasRef} />
        {viewport && canvasRef.current && backgroundClears.filter(clear => clear.pageIndex === pageIndex).map((clear, index) =>
          <BackgroundClearPreview key={`background-clear-${index}`} clear={clear} viewport={viewport} source={canvasRef.current!} />)}
        <div className={`text-overlay ${draggingId ? 'is-dragging' : ''}`} aria-label={`Editable text on page ${pageIndex + 1}`} onDoubleClick={(event) => {
          if (redactionMode && event.target === event.currentTarget && viewport && onAddRedaction) {
            const bounds = event.currentTarget.getBoundingClientRect()
            const left = event.clientX - bounds.left, top = event.clientY - bounds.top
            const [x, y] = viewport.convertToPdfPoint(left, top)
            onAddRedaction({ pageIndex, x: Math.max(0, x), y: Math.max(0, y - 24), width: 100, height: 24 })
            return
          }
          if (!addTextMode || event.target !== event.currentTarget || !viewport) return
          const bounds = event.currentTarget.getBoundingClientRect()
          const left = event.clientX - bounds.left, top = event.clientY - bounds.top
          const [pdfX, pdfY] = viewport.convertToPdfPoint(left, top)
          const id = `${pageIndex}-new-${Date.now()}`
          const run: TextRun = { id, pageIndex, originalText: '', text: 'New text', pdfX, pdfY, pdfWidth: 80, pdfHeight: 14, left, top, width: 80 * scale, height: 14 * scale, fontSize: 14, fontFamily: 'Helvetica', fontName: 'Helvetica', fontWeight: 'normal', fontStyle: 'normal', textAlign: 'left', color: '#000000', background: 'rgb(255, 255, 255)', angle: 0 }
          setRuns(current => [...current, run])
          onRuns(pageIndex, [...runs, run])
          onEdit(id, 'New text')
          onFocusRun(id)
        }}>
          {viewport && runs.map((sourceRun) => {
            const run = { ...sourceRun, ...overrides.get(sourceRun.id) }
            const backgroundCleared = backgroundClears.some(clear => clear.pageIndex === pageIndex && clear.rowIds.includes(run.id))
            const value = edits.get(run.id) ?? run.originalText
            const changed = value !== run.originalText || run.modified
            const geometry = projectRun(run, viewport)
            const metrics = browserMetrics(run, geometry.scale)
            const original = projectRun(sourceRun, viewport)
            const moved = Math.abs(run.pdfX - (run.originalPdfX ?? run.pdfX)) > .01 || Math.abs(run.pdfY - (run.originalPdfY ?? run.pdfY)) > .01
            const cover = sourceCover(sourceRun, moved ? .9 : .3)
            const ocrCoverRect = sourceRun.cover && [...viewport.convertToViewportPoint(sourceRun.cover.x, sourceRun.cover.y), ...viewport.convertToViewportPoint(sourceRun.cover.x + sourceRun.cover.width, sourceRun.cover.y + sourceRun.cover.height)]
            const horizontalScale = Math.hypot(...(run.textMatrix?.slice(0, 2) ?? [1, 0]) as [number, number])
            return <span className="run-container" key={run.id}>
              {run.originalText && !backgroundCleared && changed && <span aria-hidden="true" className="text-cover" style={ocrCoverRect ? {
                left: Math.min(ocrCoverRect[0], ocrCoverRect[2]), top: Math.min(ocrCoverRect[1], ocrCoverRect[3]),
                width: Math.abs(ocrCoverRect[2] - ocrCoverRect[0]), height: Math.abs(ocrCoverRect[3] - ocrCoverRect[1]), background: sourceRun.background,
              } : {
                left: original.left, top: original.baseline,
                width: cover.width * geometry.scale, height: cover.height * geometry.scale,
                transform: `matrix(${original.matrix.join(',')},0,0) translate(${cover.x * geometry.scale}px,${-(cover.y + cover.height) * geometry.scale}px)`,
                transformOrigin: '0 0', background: sourceRun.background ?? 'white',
              }} />}
              <EditableRun
                className={`text-run ${changed ? 'is-edited' : ''}`}
                contentEditable suppressContentEditableWarning role="textbox"
                aria-label={`Edit text: ${run.originalText}`} spellCheck={false}
                title={run.confidence === undefined ? undefined : `OCR confidence: ${Math.round(run.confidence)}%. Font is estimated.`}
                value={value}
                style={{
                  left: geometry.left, top: geometry.baseline,
                  width: Math.max(run.pdfWidth * geometry.scale / Math.max(.01, horizontalScale), 4),
                  minHeight: metrics.lineHeight,
                  fontSize: metrics.size, fontFamily: metrics.family,
                  fontWeight: cssFontWeight(run.fontWeight), fontStyle: run.fontStyle,
                  textAlign: run.textAlign, lineHeight: `${metrics.lineHeight}px`,
                  letterSpacing: (run.charSpacing ?? 0) * geometry.scale,
                  wordSpacing: (run.wordSpacing ?? 0) * geometry.scale,
                  '--text-color': run.color, '--text-background': run.background ?? 'white',
                  '--text-opacity': run.opacity ?? 1,
                  transform: `matrix(${geometry.matrix.join(',')},0,0) translateY(-${metrics.ascent}px)`, transformOrigin: '0 0',
                } as React.CSSProperties}
                onInput={(event) => onEdit(run.id, event.currentTarget.textContent ?? '')}
                onFocus={() => { setFocusedId(run.id); onFocusRun(run.id) }}
                onBlur={() => setFocusedId(null)}
                onPointerDown={(event) => {
                  if (event.button !== 0) return
                  let previousX = event.clientX, previousY = event.clientY
                  const target = event.currentTarget
                  setDraggingId(run.id)
                  target.setPointerCapture(event.pointerId)
                  const move = (moveEvent: PointerEvent) => {
                    const dx = moveEvent.clientX - previousX, dy = moveEvent.clientY - previousY
                    previousX = moveEvent.clientX; previousY = moveEvent.clientY
                    if (!dx && !dy) return
                    const [x0, y0] = viewport.convertToPdfPoint(0, 0)
                    const [x1, y1] = viewport.convertToPdfPoint(dx, dy)
                    onMove(run.id, x1 - x0, y1 - y0)
                  }
                  const up = () => { setDraggingId(null); target.removeEventListener('pointermove', move); target.removeEventListener('pointercancel', up); target.removeEventListener('pointerup', up) }
                  target.addEventListener('pointermove', move)
                  target.addEventListener('pointerup', up, { once: true })
                  target.addEventListener('pointercancel', up, { once: true })
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter') event.preventDefault()
                  if (!event.altKey || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
                  event.preventDefault()
                  const step = event.shiftKey ? 10 : 1
                  const [dx, dy] = event.key === 'ArrowLeft' ? [-step, 0] : event.key === 'ArrowRight' ? [step, 0] : event.key === 'ArrowUp' ? [0, step] : [0, -step]
                  onMove(run.id, dx, dy)
                }}
              />
            </span>
          })}
          {viewport && redactions.filter(rect => rect.pageIndex === pageIndex).map((rect, index) => {
            const [x1, y1] = viewport.convertToViewportPoint(rect.x, rect.y)
            const [x2, y2] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height)
            return <span key={`redaction-${index}`} className="redaction-preview" style={{ left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) }} />
          })}
        </div>
      </div>
    </section>
  )
}

function EditableRun({ value, ...props }: React.HTMLAttributes<HTMLSpanElement> & { value: string }) {
  const element = useRef<HTMLSpanElement>(null)
  useEffect(() => { if (element.current && element.current.textContent !== value) element.current.textContent = value }, [value])
  return <span {...props} ref={element} />
}
