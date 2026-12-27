/** Callers sample the whole original glyph box from the unedited page canvas.
 * A bottom strip can consist entirely of glyphs or a neighboring table border.
 * The dominant opaque color of a full box is the uniform cell/banner fill,
 * regardless of whether the lettering is lighter or darker than that fill.
 */
function opaqueColors(pixels: Uint8ClampedArray): [number, number][] {
  const counts = new Map<number, number>()
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 250) continue
    const key = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2]
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])
}

const channels = (key: number) => [key >> 16, (key >> 8) & 255, key & 255]
const rgb = (color: number[]) => `rgb(${color.join(', ')})`

/** Estimate solid ink rather than averaging ink with antialiased edges.
 * Assumes a mostly uniform background; gradients and overlapping artwork
 * require PDF graphics-state extraction instead. Exact PDF text color, when
 * available, should take precedence over this rendered-pixel estimate.
 */
export function estimateInkColor(pixels: Uint8ClampedArray): string {
  const colors = opaqueColors(pixels)
  if (!colors.length) return 'rgb(0, 0, 0)'
  const background = channels(colors[0][0])
  let ink = background
  let greatestDistance = 0
  for (const [key] of colors) {
    const candidate = channels(key)
    const distance = candidate.reduce((sum, channel, index) => sum + (channel - background[index]) ** 2, 0)
    // Antialiased edges are mixtures of ink and fill, so the fully covered
    // stroke is farthest from the background. Do not discard single pixels:
    // tiny glyphs may have just one solid pixel surrounded by blended edges.
    if (distance > greatestDistance) { greatestDistance = distance; ink = candidate }
  }
  return rgb(ink)
}

/** Return the most common opaque pixel, useful for covering text in a table cell. */
export function estimateBackgroundColor(pixels: Uint8ClampedArray): string {
  const [key] = opaqueColors(pixels)[0] ?? []
  if (key === undefined) return 'rgb(255, 255, 255)'
  return rgb(channels(key))
}
