import type { TextRun } from './types'

export type RowDeletionPlan = {
  deleteIds: string[]
  shiftIds: string[]
  shiftPdfY: number
}
export type RowBackgroundClear = { pageIndex: number; x: number; y: number; width: number; height: number; rowIds: string[] }

type RowGroup = { baseline: number; runs: TextRun[] }

function groupRows(runs: TextRun[], tolerance: number): RowGroup[] {
  const groups: RowGroup[] = []
  for (const run of [...runs].sort((a, b) => b.pdfY - a.pdfY)) {
    const group = groups.find(candidate => Math.abs(candidate.baseline - run.pdfY) <= tolerance)
    if (group) {
      group.runs.push(run)
      group.baseline = group.runs.reduce((sum, item) => sum + item.pdfY, 0) / group.runs.length
    } else {
      groups.push({ baseline: run.pdfY, runs: [run] })
    }
  }
  return groups.sort((a, b) => b.baseline - a.baseline)
}

export function getRowDeletionPlan(runs: TextRun[], selectedId: string): RowDeletionPlan | undefined {
  const selected = runs.find(run => run.id === selectedId)
  if (!selected) return undefined
  const tolerance = Math.max(1.25, selected.pdfHeight * 0.32)
  const rows = groupRows(runs.filter(run => run.originalText.trim() || run.modified), tolerance)
  const selectedIndex = rows.findIndex(row => row.runs.some(run => run.id === selectedId))
  if (selectedIndex < 0) return undefined
  const selectedRow = rows[selectedIndex]
  const nextRow = rows[selectedIndex + 1]
  if (!nextRow) return { deleteIds: selectedRow.runs.map(run => run.id), shiftIds: [], shiftPdfY: 0 }
  const rowGap = selectedRow.baseline - nextRow.baseline
  if (rowGap <= tolerance) return { deleteIds: selectedRow.runs.map(run => run.id), shiftIds: [], shiftPdfY: 0 }
  const maximumContiguousGap = Math.max(rowGap * 1.8, selected.pdfHeight * 2.2)
  const shiftRows: RowGroup[] = [nextRow]
  for (let index = selectedIndex + 2; index < rows.length; index += 1) {
    const previous = rows[index - 1]
    const candidate = rows[index]
    if (previous.baseline - candidate.baseline > maximumContiguousGap) break
    shiftRows.push(candidate)
  }
  return { deleteIds: selectedRow.runs.map(run => run.id), shiftIds: shiftRows.flatMap(row => row.runs.map(run => run.id)), shiftPdfY: rowGap }
}

export function getRowBackgroundClear(runs: TextRun[], selectedId: string): RowBackgroundClear | undefined {
  const selected = runs.find(run => run.id === selectedId)
  if (!selected) return undefined
  const tolerance = Math.max(1.25, selected.pdfHeight * 0.32)
  const rows = groupRows(runs.filter(run => run.originalText.trim() || run.modified), tolerance)
  const rowIndex = rows.findIndex(row => row.runs.some(run => run.id === selectedId))
  if (rowIndex < 0) return undefined
  const row = rows[rowIndex]
  const gaps = [rows[rowIndex - 1]?.baseline - row.baseline, row.baseline - rows[rowIndex + 1]?.baseline]
    .filter((gap): gap is number => Number.isFinite(gap) && gap > tolerance && gap < selected.pdfHeight * 3)
  const bandHeight = Math.max(selected.pdfHeight * 1.3, gaps.length ? Math.min(...gaps) : 0)
  const left = Math.min(...row.runs.map(run => run.pdfX)) - 3
  const right = Math.max(...row.runs.map(run => run.pdfX + run.pdfWidth)) + 3
  return { pageIndex: selected.pageIndex, x: left, y: row.baseline - bandHeight * 0.3, width: right - left, height: bandHeight, rowIds: row.runs.map(run => run.id) }
}
