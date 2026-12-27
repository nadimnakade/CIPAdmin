import assert from 'node:assert/strict'
import { estimateBackgroundColor, estimateInkColor } from '../../textColor.ts'

const rgb = (color) => `rgb(${color.join(', ')})`

// These are full glyph-box samples: the flat cell/banner fill dominates,
// while the strokes include both solid and antialiased pixels.
for (const { name, background, ink } of [
  { name: 'white text on dark red', background: [145, 30, 30], ink: [255, 255, 255] },
  { name: 'black text on pale yellow', background: [255, 245, 204], ink: [0, 0, 0] },
  { name: 'black text on gray', background: [192, 192, 192], ink: [0, 0, 0] },
  { name: 'white text on black', background: [0, 0, 0], ink: [255, 255, 255] },
]) {
  const pixels = []
  for (let i = 0; i < 160; i++) pixels.push(...background, 255)
  for (let i = 0; i < 20; i++) pixels.push(...ink, 255)
  for (let opacity = .1; opacity < 1; opacity += .1) {
    for (let i = 0; i < 5; i++) {
      pixels.push(...ink.map((v, c) => Math.round(v * opacity + background[c] * (1 - opacity))), 255)
    }
  }
  const sample = new Uint8ClampedArray(pixels)
  assert.equal(estimateBackgroundColor(sample), rgb(background), `${name}: background`)
  assert.equal(estimateInkColor(sample), rgb(ink), `${name}: ink`)
}

// A small character can have only one fully covered stroke pixel. Requiring
// duplicate ink pixels used to select the gray antialiased edge instead.
for (const { background, ink } of [
  { background: [255, 245, 204], ink: [0, 0, 0] },
  { background: [145, 30, 30], ink: [255, 255, 255] },
]) {
  const pixels = []
  for (let i = 0; i < 30; i++) pixels.push(...background, 255)
  pixels.push(...ink, 255)
  for (const opacity of [.2, .4, .6, .8]) {
    for (let i = 0; i < 2; i++) {
      pixels.push(...ink.map((v, c) => Math.round(v * opacity + background[c] * (1 - opacity))), 255)
    }
  }
  const sample = new Uint8ClampedArray(pixels)
  assert.equal(estimateBackgroundColor(sample), rgb(background), 'sparse glyph background')
  assert.equal(estimateInkColor(sample), rgb(ink), 'single solid stroke pixel')
}

const transparent = new Uint8ClampedArray([
  ...Array.from({ length: 100 }, () => [0, 0, 0, 0]).flat(),
  255, 245, 204, 255, 255, 245, 204, 255, 0, 0, 0, 255,
])
assert.equal(estimateBackgroundColor(transparent), 'rgb(255, 245, 204)')
assert.equal(estimateInkColor(transparent), 'rgb(0, 0, 0)')
assert.equal(estimateBackgroundColor(new Uint8ClampedArray()), 'rgb(255, 255, 255)')
assert.equal(estimateInkColor(new Uint8ClampedArray()), 'rgb(0, 0, 0)')

for (const ink of [[0, 0, 0], [170, 20, 50], [0, 180, 230], [100, 100, 100], [255, 255, 255]]) {
  const background = ink[0] === 255 ? [40, 90, 60] : [255, 255, 255]
  const pixels = []
  for (let i = 0; i < 100; i++) pixels.push(...background, 255)
  for (let i = 0; i < 10; i++) pixels.push(...ink, 255)
  for (let opacity = .1; opacity < 1; opacity += .1) {
    for (let i = 0; i < 10; i++) pixels.push(...ink.map((v, c) => Math.round(v * opacity + background[c] * (1 - opacity))), 255)
  }
  assert.equal(estimateInkColor(new Uint8ClampedArray(pixels)), `rgb(${ink.join(', ')})`)
}
console.log('PASS: colored backgrounds, white/colored/black ink, sparse glyphs and transparent samples')
