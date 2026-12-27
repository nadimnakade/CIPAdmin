import { useEffect, useRef } from 'react';

export type OfferBlockType = 'p' | 'h2' | 'h3' | 'ul' | 'ol';
export type OfferAlign = 'left' | 'center' | 'right';
export interface OfferRun { text: string; bold?: boolean; italic?: boolean; underline?: boolean }
export interface OfferBlock { type: OfferBlockType; align: OfferAlign; runs: OfferRun[] }

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const validTypes = new Set<OfferBlockType>(['p', 'h2', 'h3', 'ul', 'ol']);
const validAligns = new Set<OfferAlign>(['left', 'center', 'right']);

export function parseOfferDocument(json: string | null | undefined): OfferBlock[] {
  try {
    const value: unknown = JSON.parse(json || '[]');
    if (!Array.isArray(value)) return [];
    return value.slice(0, 300).filter((item): item is OfferBlock =>
      item && validTypes.has(item.type) && validAligns.has(item.align) && Array.isArray(item.runs),
    ).map((item) => ({
      type: item.type,
      align: item.align,
      runs: item.runs.slice(0, 500).filter((run): run is OfferRun => run && typeof run.text === 'string')
        .map((run) => ({ text: run.text, bold: !!run.bold, italic: !!run.italic, underline: !!run.underline })),
    }));
  } catch { return []; }
}

export function offerDocumentText(blocks: OfferBlock[]): string {
  return blocks.map((block) => block.runs.map((run) => run.text).join('')).join('\n').trim();
}

function runsFrom(node: Node, marks: Omit<OfferRun, 'text'> = {}): OfferRun[] {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ? [{ text: node.textContent, ...marks }] : [];
  if (!(node instanceof HTMLElement)) return [];
  if (node.tagName === 'BR') return [{ text: '\n', ...marks }];
  const style = node.style;
  const next = {
    bold: marks.bold || ['B', 'STRONG'].includes(node.tagName) || style.fontWeight === 'bold' || Number(style.fontWeight) >= 600,
    italic: marks.italic || ['I', 'EM'].includes(node.tagName) || style.fontStyle === 'italic',
    underline: marks.underline || node.tagName === 'U' || style.textDecoration.includes('underline'),
  };
  return Array.from(node.childNodes).flatMap((child) => runsFrom(child, next));
}

function blockFrom(node: Node, type: OfferBlockType = 'p'): OfferBlock {
  const element = node instanceof HTMLElement ? node : null;
  const align = (element?.style.textAlign || 'left') as OfferAlign;
  return { type, align: validAligns.has(align) ? align : 'left', runs: runsFrom(node) };
}

function readEditor(root: HTMLElement): OfferBlock[] {
  const blocks: OfferBlock[] = [];
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent?.trim()) blocks.push({ type: 'p', align: 'left', runs: runsFrom(node) });
      continue;
    }
    if (!(node instanceof HTMLElement)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'ul' || tag === 'ol') {
      for (const item of Array.from(node.children)) if (item.tagName === 'LI') blocks.push(blockFrom(item, tag));
    } else {
      blocks.push(blockFrom(node, tag === 'h2' || tag === 'h3' ? tag : 'p'));
    }
  }
  return blocks.length ? blocks : [{ type: 'p', align: 'left', runs: [] }];
}

function toEditorHtml(blocks: OfferBlock[]): string {
  return blocks.map((block) => {
    const tag = block.type === 'ul' || block.type === 'ol' ? 'li' : block.type;
    const body = block.runs.map((run) => {
      let text = escapeText(run.text).replace(/\n/g, '<br>');
      if (run.bold) text = `<strong>${text}</strong>`;
      if (run.italic) text = `<em>${text}</em>`;
      if (run.underline) text = `<u>${text}</u>`;
      return text;
    }).join('') || '<br>';
    const element = `<${tag} style="text-align:${block.align}">${body}</${tag}>`;
    return tag === 'li' ? `<${block.type}>${element}</${block.type}>` : element;
  }).join('');
}

export function OfferDocument({ blocks }: { blocks: OfferBlock[] }) {
  return <div className="offer-document">
    {blocks.map((block, index) => {
      const content = block.runs.map((run, runIndex) =>
        <span key={runIndex} style={{ fontWeight: run.bold ? 700 : undefined, fontStyle: run.italic ? 'italic' : undefined,
          textDecoration: run.underline ? 'underline' : undefined, whiteSpace: 'pre-wrap' }}>{run.text}</span>);
      const style = { textAlign: block.align };
      if (block.type === 'h2') return <h2 key={index} style={style}>{content}</h2>;
      if (block.type === 'h3') return <h3 key={index} style={style}>{content}</h3>;
      if (block.type === 'ul') return <ul key={index} style={style}><li>{content}</li></ul>;
      if (block.type === 'ol') return <ol key={index} style={style}><li>{content}</li></ol>;
      return <p key={index} style={style}>{content}</p>;
    })}
  </div>;
}

export default function OfferRichEditor({ value, onChange, resetKey }: {
  value: OfferBlock[]; onChange: (blocks: OfferBlock[]) => void; resetKey: string | number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ref.current) ref.current.innerHTML = toEditorHtml(value); }, [resetKey]);
  const command = (name: string, argument?: string) => {
    ref.current?.focus();
    document.execCommand(name, false, argument);
    if (ref.current) onChange(readEditor(ref.current));
  };
  return <div className="offer-editor-shell">
    <div className="offer-editor-toolbar" aria-label="Formatting tools">
      <button type="button" title="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => command('bold')}><b>B</b></button>
      <button type="button" title="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => command('italic')}><i>I</i></button>
      <button type="button" title="Underline" onMouseDown={(e) => e.preventDefault()} onClick={() => command('underline')}><u>U</u></button>
      <button type="button" title="Heading" onMouseDown={(e) => e.preventDefault()} onClick={() => command('formatBlock', 'h2')}>H2</button>
      <button type="button" title="Paragraph" onMouseDown={(e) => e.preventDefault()} onClick={() => command('formatBlock', 'p')}>P</button>
      <button type="button" title="Bullets" onMouseDown={(e) => e.preventDefault()} onClick={() => command('insertUnorderedList')}>• List</button>
      <button type="button" title="Numbered list" onMouseDown={(e) => e.preventDefault()} onClick={() => command('insertOrderedList')}>1. List</button>
      <button type="button" title="Align left" onMouseDown={(e) => e.preventDefault()} onClick={() => command('justifyLeft')}>Left</button>
      <button type="button" title="Align center" onMouseDown={(e) => e.preventDefault()} onClick={() => command('justifyCenter')}>Center</button>
      <button type="button" title="Align right" onMouseDown={(e) => e.preventDefault()} onClick={() => command('justifyRight')}>Right</button>
    </div>
    <div ref={ref} className="offer-editor" contentEditable role="textbox" aria-label="Offer content" aria-multiline="true"
      suppressContentEditableWarning onInput={(e) => onChange(readEditor(e.currentTarget))}
      onPaste={(e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); }} />
  </div>;
}
