import type { SourceFont } from './sourceFonts'

export type TextRun = {
  id: string
  pageIndex: number
  originalText: string
  text: string
  pdfX: number
  pdfY: number
  originalPdfX?: number
  originalPdfY?: number
  modified?: boolean
  pdfWidth: number
  originalPdfWidth?: number
  pdfHeight: number
  left: number
  top: number
  width: number
  height: number
  fontSize: number
  fontFamily: string
  fontName: string
  /** Real source font, shared by runs; never inferred from the generated PDF.js id. */
  sourceFont?: SourceFont
  /** Page whose PDF resources contain sourceFont; may differ after font selection. */
  sourcePageIndex?: number
  browserFontFamily?: string
  ascent?: number
  descent?: number
  /** PDF text axes normalized by fontSize, preserving horizontal scale/skew. */
  textMatrix?: [number, number, number, number]
  charSpacing?: number
  wordSpacing?: number
  opacity?: number
  fontWeight: 'normal' | 'medium' | 'bold'
  fontStyle: 'normal' | 'italic'
  textAlign: 'left' | 'center' | 'right'
  color: string
  angle: number
  background?: string
  cover?: { x: number; y: number; width: number; height: number }
  confidence?: number
}

export type EditorDocument = {
  name: string
  bytes: Uint8Array
  pageCount: number
}
