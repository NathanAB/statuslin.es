/** A terminal cell is 0.6em wide: the Nerd Font's advance, which its fallback fonts match (font.ts). */
const CELL_EM = 0.6
/** The Nerd Font's ascent and descent. It has no line gap, so together they are satori's normal line
 * height. */
const ASCENT_EM = 1.02
const DESCENT_EM = 0.3
const LINE_EM = ASCENT_EM + DESCENT_EM

/** How many pixels tall satori lays out one line of text at `fontSize`: in the Nerd Font, unless the
 * text sets its own `lineHeight` in em. Like Chrome, satori rounds the font's ascent and descent to
 * whole pixels each on its own, and a line height the text sets to 1/64 of a pixel. */
export function lineHeight(fontSize: number, lineHeightEm?: number): number {
  if (lineHeightEm !== undefined) return Math.round(fontSize * lineHeightEm * 64) / 64
  return Math.round(fontSize * ASCENT_EM) + Math.round(fontSize * DESCENT_EM)
}

// A terminal gives East Asian wide and fullwidth characters two cells. satori draws pictographs
// like ☀ as 1em twemoji, wider than one cell, so they count as two as well.
const WIDE =
  /[\p{Extended_Pictographic}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿！-｠￠-￦]/u
const ZERO_WIDTH = /[\p{M}‍]/u

/** How many terminal cells a line of text takes. */
export function cellWidth(text: string): number {
  let cells = 0
  for (const char of text) cells += ZERO_WIDTH.test(char) ? 0 : WIDE.test(char) ? 2 : 1
  return cells
}

/** The largest font size, up to `max`, at which every line fits in `width` pixels. A line is the
 * text of its spans: satori rounds each span's width up to a whole pixel, so each takes one more. */
export function fitFontSize(lines: string[][], max: number, width: number): number {
  const sizes = lines.map((spans) => {
    const cells = cellWidth(spans.join(''))
    return cells === 0 ? max : (width - spans.length) / (cells * CELL_EM)
  })
  // Rounded down to a hundredth, so the widest line never lands a fraction of a pixel too wide.
  return Math.floor(Math.min(max, ...sizes) * 100) / 100
}

type Size = { width: number; height: number }

/** `size` scaled up or down to fill as much of `box` as it can, keeping its aspect ratio. */
export function fitWithin(size: Size, box: Size): Size {
  const scale = Math.min(box.width / size.width, box.height / size.height)
  return { width: Math.floor(size.width * scale), height: Math.floor(size.height * scale) }
}

/** The largest font size, up to `max`, at which `rows` lines stack within `height` pixels. */
export function fitRowsFontSize(rows: number, max: number, height: number): number {
  if (rows === 0) return max
  const rowHeight = Math.floor(height / rows)
  // Rounded down to a hundredth, so a row never lays out a pixel taller than its share.
  return Math.min(max, Math.floor((rowHeight / LINE_EM) * 100) / 100)
}
