import { describe, expect, it } from 'vitest'
import { analyseShot } from '@/render/mods/desktop/analyse'
import type { AnalysisSandbox } from '@/render/mods/desktop/desktop-sandbox'
import { SIGNATURE_CELLS } from '@/render/mods/desktop/imagemagick'
import {
  PANE_BORDER_GREY,
  PANE_CHAT_LEFT,
  PROMPT_BORDER_COLUMNS,
  PROMPT_BORDER_GREY,
  PROMPT_BOX,
  PROMPT_TEXT,
  type Rect,
  SCALE,
  WINDOW,
} from '@/render/mods/desktop/screen'

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function pngOf(width: number, height: number, types: string[]): Uint8Array {
  const ihdr = new Uint8Array(13)
  new DataView(ihdr.buffer).setUint32(0, width)
  new DataView(ihdr.buffer).setUint32(4, height)
  const chunks = types.map((type) => {
    const data = type === 'IHDR' ? ihdr : new Uint8Array(type === 'IEND' ? 0 : 3)
    const chunk = new Uint8Array(12 + data.length)
    new DataView(chunk.buffer).setUint32(0, data.length)
    chunk.set(new TextEncoder().encode(type), 4)
    chunk.set(data, 8)
    return chunk
  })
  return new Uint8Array(Buffer.concat([Buffer.from(SIGNATURE), ...chunks]))
}

/** od's output for a row profile: 255 on the given rows, 0 elsewhere. */
function profile(...runs: [number, number][]): string {
  const bytes = Array<number>(WINDOW.height).fill(0)
  for (const [from, to] of runs) bytes.fill(255, from, to + 1)
  return ` ${bytes.join(' ')}\n`
}

type Grey = [mean: number, deviation: number]
const PAGE: Grey = [25 / 255, 0]

/** What the layout reads: the pane border and scrollbar foot probes, and the prompt border columns. */
interface Layout {
  pane: Grey
  scrollbarFoot: Grey
  /** The CSS rows a prompt border fills, and its column. */
  border: { x: number; rows: [number, number] }
}

const chatWithPromptUp = (shift: number): Layout => ({
  pane: [0.3, 0.2],
  scrollbarFoot: PAGE,
  border: { x: PROMPT_BOX.x, rows: [830 - shift, 845 - shift] },
})
const CHAT = chatWithPromptUp(0)
const SCROLLED_CHAT: Layout = { ...CHAT, scrollbarFoot: [50 / 255, 0.1] }
const PANE: Layout = {
  pane: [PANE_BORDER_GREY, 0],
  scrollbarFoot: PAGE,
  border: { x: PANE_CHAT_LEFT, rows: [830, 845] },
}

/** What a layout read prints: a border column's device pixels, or the two probes. */
function layoutFor(command: string, { pane, scrollbarFoot, border }: Layout): string {
  if (!command.includes('od -An')) return `${pane.join(' ')}\n${scrollbarFoot.join(' ')}\n`
  const { y: top, height } = PROMPT_BORDER_COLUMNS.prompt
  const here = command.includes(`+${border.x * SCALE}+${top * SCALE} `)
  const [from, to] = border.rows
  const pixels = Array.from({ length: height * SCALE * SCALE }, (_, i) => {
    const y = top + Math.floor(i / (SCALE * SCALE))
    return here && y >= from && y <= to ? PROMPT_BORDER_GREY * 255 : 25
  })
  return ` ${pixels.join(' ')}\n`
}
const BAND = '1 1536x80+333+1551'
const SAME = '0 0x0+2202+1802'
const BAND_ROWS: [number, number] = [775, 814]
const PROMPT_ROWS: [number, number] = [PROMPT_BOX.y, PROMPT_BOX.y + 39]

interface FakeShots {
  baseline?: Layout
  shot?: Layout
  compare?: string
  /** Where the shot differs from the baseline: the comparison answers with what its masks leave. */
  changes?: Rect[]
  content?: string
  plate?: string
  /** The shot across the pane's body. */
  pane?: string
  /** The shot across the whole crop. */
  cropContent?: string
  /** What the shot and the baseline draw, as [from, to, element] runs: an element is its own look. */
  shotRows?: Drawn[]
  baselineRows?: Drawn[]
  /** Rows a message the user sent fills, in the shot, and in the baseline when it differs. */
  bubbles?: [number, number][]
  baselineBubbles?: [number, number][]
  crop?: (width: number, height: number) => Uint8Array
}

type Drawn = [number, number, number]

/** What a row-signature command prints: each element fills its own eight cells of its rows. */
function signatures(...runs: Drawn[]): string {
  const bytesPerRow = SIGNATURE_CELLS / 8
  const bytes = new Uint8Array(WINDOW.height * bytesPerRow)
  for (const [from, to, element] of runs) {
    for (let y = from; y <= to; y++) bytes[y * bytesPerRow + element] = 0xff
  }
  return Buffer.from(bytes).toString('base64')
}

/** What a row-signature command prints, for the shot or the baseline. */
function signaturesFor(command: string, opts: FakeShots): string {
  const drawn = command.includes('baseline.png') ? opts.baselineRows : opts.shotRows
  return signatures(...(drawn ?? []))
}

/** What a row-profile command prints: across the crop, plate, pane or column. */
function profileFor(command: string, opts: FakeShots): string {
  const strips = [...command.matchAll(/-crop 6x\d+\+(\d+)\+0 /g)]
  if (strips.length === 1) {
    const inBaseline = command.includes('baseline.png')
    const bubbles = (inBaseline && opts.baselineBubbles) || opts.bubbles || []
    // A bubble ends at x 918, inside the prompt box's edge: it fills the strip just inside that
    // end and leaves the strip at the replies' left edge blank.
    return strips[0]?.[1] === String((918 - 5) * SCALE) ? profile(...bubbles) : profile()
  }
  if (command.includes('-crop 1142x')) return opts.pane ?? profile()
  if (command.includes('-crop 1568x'))
    return opts.cropContent ?? opts.content ?? profile(PROMPT_ROWS)
  if (command.includes('-crop 6x')) return opts.plate ?? profile()
  return opts.content ?? profile(PROMPT_ROWS)
}

/** What the comparison prints for `changes` outside the command's masks, in device pixels. */
function comparisonOf(command: string, changes: readonly Rect[]): string {
  const masks = [...command.matchAll(/rectangle (\d+),(\d+) (\d+),(\d+)/g)].map((m) =>
    m.slice(1).map((n) => Number(n) / SCALE),
  )
  const masked = ({ x, y, width, height }: Rect) =>
    masks.some(
      ([x0 = 0, y0 = 0, x1 = 0, y1 = 0]) =>
        x >= x0 && y >= y0 && x + width <= x1 + 1 && y + height <= y1 + 1,
    )
  const left = changes.filter((change) => !masked(change))
  if (left.length === 0) return SAME
  const x = Math.min(...left.map((c) => c.x))
  const y = Math.min(...left.map((c) => c.y))
  const right = Math.max(...left.map((c) => c.x + c.width))
  const bottom = Math.max(...left.map((c) => c.y + c.height))
  return `1 ${(right - x) * SCALE}x${(bottom - y) * SCALE}+${x * SCALE + 1}+${y * SCALE + 1}`
}

/** What a comparison inside one region prints: whether any of `changes` reaches into it. */
function regionComparisonOf(region: RegExpExecArray, changes: readonly Rect[]): string {
  const [width = 0, height = 0, x = 0, y = 0] = region.slice(1).map((n) => Number(n) / SCALE)
  const reaches = (c: Rect) =>
    c.x < x + width && c.x + c.width > x && c.y < y + height && c.y + c.height > y
  return changes.some(reaches) ? '1 2x2+1+1' : SAME
}

/** What a comparison command prints; null for any other command. */
function comparisonFor(command: string, opts: FakeShots): string | null {
  const region =
    /-crop (\d+)x(\d+)\+(\d+)\+(\d+) \+repage \\\) -compose difference -composite -colorspace/.exec(
      command,
    )
  if (region) return regionComparisonOf(region, opts.changes ?? [])
  if (!command.includes('-compose difference -composite -compose over')) return null
  return opts.changes ? comparisonOf(command, opts.changes) : (opts.compare ?? SAME)
}

/** Answers the analysis commands as ImageMagick would for the given layouts and comparison. */
function fakeAnalysis(opts: FakeShots) {
  const uploaded: string[] = []
  const ran: string[] = []
  const analysis: AnalysisSandbox = {
    writeFiles: async (files) => {
      uploaded.push(...files.map((f) => f.path))
    },
    run: async (command) => {
      ran.push(command)
      const answer = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' })
      const comparison = comparisonFor(command, opts)
      if (comparison) return answer(comparison)
      const layout = command.includes('baseline.png') ? opts.baseline : opts.shot
      if (/-crop 2x\d+\+/.test(command)) return answer(layoutFor(command, layout ?? CHAT))
      if (command.includes('od -An')) return answer(profileFor(command, opts))
      if (command.includes('| base64')) return answer(signaturesFor(command, opts))
      throw new Error(`unexpected command: ${command}`)
    },
    readPng: async (command) => {
      ran.push(command)
      const [, w, h] = /-crop (\d+)x(\d+)/.exec(command) ?? []
      const make = opts.crop ?? ((width, height) => pngOf(width, height, ['IHDR', 'IDAT', 'IEND']))
      const chopped = [...command.matchAll(/-chop 0x(\d+)/g)].reduce((n, m) => n + Number(m[1]), 0)
      return make(Number(w), Number(h) - chopped)
    },
  }
  return { analysis, uploaded, ran }
}

const SHOT = new Uint8Array([1])
const BASELINE = new Uint8Array([2])
/**
 * A step's message and the spinner its slash command leaves, as leitstand's `/stand` showed them,
 * and a command's reply whose first glyph's antialiasing reaches past the column, as `/flow 8`'s did.
 */
const STEP_TURNS: Rect[] = [
  { x: 864, y: 275, width: 70, height: 30 },
  { x: 166, y: 359, width: 18, height: 18 },
  { x: 165, y: 394, width: 400, height: 40 },
]
const BAND_SHOT: FakeShots = {
  compare: BAND,
  content: profile(BAND_ROWS, PROMPT_ROWS),
  plate: profile(BAND_ROWS),
  shotRows: [[...BAND_ROWS, 1]],
}
const PROMPT_BOTTOM = PROMPT_BOX.y + PROMPT_BOX.height
/** Typed text the mod underlined, inside the prompt box. */
const RESTYLED_TEXT: Rect = { x: PROMPT_TEXT.x + 40, y: PROMPT_TEXT.y + 8, width: 300, height: 20 }
/** A crop of the band alone: its rows and the crop margin above and below. */
const BAND_HEIGHT = BAND_ROWS[1] + 1 - BAND_ROWS[0] + 2 * 8

describe('analyseShot', () => {
  it('uploads the shot and the baseline into the fresh sandbox', async () => {
    const { analysis, uploaded } = fakeAnalysis(BAND_SHOT)

    await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(uploaded).toEqual([
      '/home/user/.statuslines/shot.png',
      '/home/user/.statuslines/baseline.png',
    ])
  })

  it('crops and cards the band alone, leaving out the prompt box and toolbar, both re-encoded', async () => {
    const { analysis, ran } = fakeAnalysis(BAND_SHOT)

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({
      kind: 'shot',
      width: 784,
      height: BAND_HEIGHT,
      card: { width: 784, height: PROMPT_BOX.y - 769 },
    })
    const crops = ran.filter((c) => c.includes('png:-'))
    expect(crops).toHaveLength(2)
    for (const crop of crops) expect(crop).toContain('-strip -define png:exclude-chunks=all')
  })

  it('keeps a change in the chat and the band, cutting the stretch between them', async () => {
    const chat = profile([300, 340], BAND_ROWS, PROMPT_ROWS)
    const { analysis, ran } = fakeAnalysis({
      compare: '1 1536x1030+333+601',
      content: chat,
      plate: profile(BAND_ROWS),
      cropContent: chat,
      shotRows: [
        [300, 340, 2],
        [...BAND_ROWS, 1],
      ],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    const between = 775 - 341 - 16
    expect(result).toMatchObject({
      kind: 'shot',
      height: 341 + 8 - 292 + BAND_HEIGHT,
      card: { height: PROMPT_BOX.y - 769 },
    })
    expect(ran.find((c) => c.includes('-chop'))).toContain(`-chop 0x${between * 2}+0+`)
  })

  it("leaves out a turn the mod's drawing only pushed down, as the turn marker", async () => {
    const chat = profile([300, 340], [400, 420], BAND_ROWS, PROMPT_ROWS)
    const { analysis, ran } = fakeAnalysis({
      compare: '1 1536x1030+333+601',
      content: chat,
      plate: profile(BAND_ROWS),
      cropContent: chat,
      shotRows: [
        [300, 340, 2],
        [400, 420, 3],
        [...BAND_ROWS, 1],
      ],
      baselineRows: [[320, 340, 3]],
    })

    await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(ran.find((c) => c.includes('-chop'))).toContain(`-chop 0x${(775 - 341 - 16) * 2}+0+`)
  })

  it('leaves the prompt text and the scrollbar gutter out of the comparison', async () => {
    const { analysis, ran } = fakeAnalysis(BAND_SHOT)

    await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    const compare = ran.find((c) => c.includes('-compose difference -composite -compose over'))
    expect(compare?.match(/-draw 'rectangle/g)).toHaveLength(2)
  })

  it('crops the band down through the prompt box when the mod restyled its text', async () => {
    const { analysis } = fakeAnalysis({
      changes: [{ x: 166, y: 775, width: 768, height: 40 }, RESTYLED_TEXT],
      content: profile(BAND_ROWS, PROMPT_ROWS),
      plate: profile(BAND_ROWS),
      shotRows: [[...BAND_ROWS, 1]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot', height: PROMPT_BOTTOM + 8 - 767 })
  })

  it("counts restyled prompt text as the mod's drawing when nothing else changed", async () => {
    const { analysis } = fakeAnalysis({
      changes: [...STEP_TURNS, RESTYLED_TEXT],
      content: profile([275, 433], PROMPT_ROWS),
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot', height: PROMPT_BOTTOM + 8 - (PROMPT_BOX.y - 8) })
  })

  it('finds nothing when the shot matches the baseline', async () => {
    const { analysis } = fakeAnalysis({ compare: SAME })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toEqual({ kind: 'nothing' })
  })

  it("finds nothing when only the input steps' own turns changed", async () => {
    const { analysis } = fakeAnalysis({
      changes: STEP_TURNS,
      content: profile([275, 433], PROMPT_ROWS),
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toEqual({ kind: 'nothing' })
  })

  it("crops only the band drawn after input steps, leaving out the steps' turns", async () => {
    const chat = profile([275, 433], BAND_ROWS, PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      changes: [...STEP_TURNS, { x: 166, y: 775, width: 768, height: 40 }],
      content: chat,
      cropContent: chat,
      plate: profile(BAND_ROWS),
      shotRows: [[...BAND_ROWS, 1]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({
      kind: 'shot',
      height: BAND_HEIGHT,
      card: { height: PROMPT_BOX.y - 769 },
    })
  })

  it('crops the band above a draft an input step left wrapped onto two lines', async () => {
    const band: [number, number] = [763, 794]
    const chat = profile([275, 433], band, [805, 864])
    const { analysis } = fakeAnalysis({
      changes: [...STEP_TURNS, { x: 166, y: 763, width: 768, height: 32 }],
      content: chat,
      cropContent: chat,
      plate: profile(band, [810, 859]),
      shotRows: [[...band, 1]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot' })
  })

  it('leaves out a message the user sent, though its slash command differs from the baseline', async () => {
    const bubble: [number, number] = [275, 305]
    const chat = profile(bubble, BAND_ROWS, PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      changes: [
        { x: 864, y: 275, width: 70, height: 30 },
        { x: 166, y: 775, width: 768, height: 40 },
      ],
      content: chat,
      cropContent: chat,
      plate: profile(BAND_ROWS),
      shotRows: [
        [...bubble, 2],
        [...BAND_ROWS, 1],
      ],
      baselineRows: [[...bubble, 3]],
      bubbles: [bubble],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: true,
    })

    expect(result).toMatchObject({ kind: 'shot', height: BAND_HEIGHT })
  })

  it('keeps what the mod writes in the toolbar after a slash command, though the toolbar ends where a message does', async () => {
    const toolbar: [number, number] = [876, 892]
    const chat = profile(PROMPT_ROWS, toolbar)
    const { analysis } = fakeAnalysis({
      changes: [{ x: 444, y: 876, width: 280, height: 16 }],
      content: chat,
      cropContent: chat,
      shotRows: [[...toolbar, 1]],
      baselineRows: [[...toolbar, 2]],
      bubbles: [toolbar],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: true,
    })

    expect(result).toMatchObject({ kind: 'shot', height: 900 - (876 - 8) })
  })

  it("leaves out the whole message, though its rounded corners miss the column's edge", async () => {
    const bubble: [number, number] = [275, 310]
    const chat = profile(bubble, BAND_ROWS, PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      changes: [
        { x: 864, y: 275, width: 70, height: 35 },
        { x: 166, y: 775, width: 768, height: 40 },
      ],
      content: chat,
      cropContent: chat,
      plate: profile(BAND_ROWS),
      shotRows: [
        [...bubble, 2],
        [...BAND_ROWS, 1],
      ],
      baselineRows: [[...bubble, 3]],
      bubbles: [[281, 304]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: true,
    })

    expect(result).toMatchObject({ kind: 'shot', height: BAND_HEIGHT })
  })

  it('keeps a message the mod changed, when no slash command was typed', async () => {
    const message: [number, number] = [275, 305]
    const chat = profile(message, BAND_ROWS, PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      changes: [
        { x: 864, y: 275, width: 70, height: 30 },
        { x: 166, y: 775, width: 768, height: 40 },
      ],
      content: chat,
      cropContent: chat,
      plate: profile(BAND_ROWS),
      shotRows: [
        [...message, 2],
        [...BAND_ROWS, 1],
      ],
      baselineRows: [[...message, 3]],
      bubbles: [message],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect((result as { height: number }).height).toBeGreaterThan(BAND_HEIGHT)
  })

  it('keeps what the mod draws on the right where the baseline has no message', async () => {
    const drawn: [number, number] = [275, 305]
    const chat = profile(drawn, BAND_ROWS, PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      changes: [
        { x: 864, y: 275, width: 70, height: 30 },
        { x: 166, y: 775, width: 768, height: 40 },
      ],
      content: chat,
      cropContent: chat,
      plate: profile(BAND_ROWS),
      shotRows: [
        [...drawn, 2],
        [...BAND_ROWS, 1],
      ],
      bubbles: [drawn],
      baselineBubbles: [[0, 0]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot' })
    expect((result as { height: number }).height).toBeGreaterThan(BAND_HEIGHT)
  })

  it('starts the crop below the element a scrolled chat cuts at its top', async () => {
    const chat = profile([57, 68], [100, 140], PROMPT_ROWS)
    const { analysis } = fakeAnalysis({
      shot: SCROLLED_CHAT,
      changes: [{ x: 186, y: 57, width: 400, height: 84 }],
      content: chat,
      cropContent: chat,
      shotRows: [
        [57, 68, 1],
        [100, 140, 2],
      ],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot', height: 140 + 1 + 8 - (100 - 8) })
  })

  it('counts a toast beside the chat after input steps', async () => {
    const { analysis } = fakeAnalysis({
      changes: [...STEP_TURNS, { x: 950, y: 90, width: 120, height: 40 }],
      content: profile([275, 433], PROMPT_ROWS),
      shotRows: [[90, 129, 5]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot' })
  })

  it('counts a change in the chat when no input steps were typed', async () => {
    const { analysis } = fakeAnalysis({
      changes: STEP_TURNS,
      content: profile([275, 433], PROMPT_ROWS),
      shotRows: [[275, 433, 2]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot' })
  })

  it('crops the pane alone, without a comparison, when a pane is open', async () => {
    const { analysis, ran } = fakeAnalysis({ shot: PANE })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({
      kind: 'shot',
      width: 576,
      height: 859,
      card: { width: 576, height: 150 },
    })
    expect(ran.some((c) => c.includes('-compose difference -composite -compose over'))).toBe(false)
  })

  it("cards what the mod draws in its pane, from inside the pane's border", async () => {
    const { analysis, ran } = fakeAnalysis({
      shot: PANE,
      pane: profile([10, 44], [93, 361]),
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: false,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot', card: { width: 571, height: 370 - 85 } })
    expect(ran.some((c) => c.includes('-crop 1142x570+1058+170'))).toBe(true)
  })

  // Measured on Desktop 19.39161.1: a one-line PromptHint moves the prompt box up 25 rows.
  describe('with a hint under the toolbar, which moves the prompt box up', () => {
    const TURN: [number, number] = [633, 647]
    const BOX: [number, number] = [791, 834]
    const TOOLBAR: [number, number] = [848, 862]
    const HINT: [number, number] = [873, 892]
    const chat = profile(TURN, BOX, TOOLBAR, HINT)
    const HINT_SHOT: FakeShots = {
      shot: chatWithPromptUp(25),
      changes: [{ x: 166, y: 791, width: 768, height: 101 }],
      content: chat,
      cropContent: chat,
      plate: profile([798, 828]),
      shotRows: [
        [...TURN, 2],
        [...BOX, 4],
        [...TOOLBAR, 5],
        [...HINT, 1],
      ],
      // The unmoved box's rows 816 to 834 look the same as the moved one's.
      baselineRows: [
        [...TURN, 2],
        [816, 859, 4],
        [873, 887, 5],
      ],
    }
    const analyse = (shots: FakeShots, typedSlashCommand = false) => {
      const fake = fakeAnalysis(shots)
      const request = { shot: SHOT, baseline: BASELINE, typedSteps: true, typedSlashCommand }
      return { ...fake, result: analyseShot(fake.analysis, request) }
    }

    it('crops and cards the whole prompt box, toolbar and hint, leaving out the unchanged chat', async () => {
      const { result, ran } = analyse(HINT_SHOT)

      expect(await result).toMatchObject({
        kind: 'shot',
        width: 784,
        height: 117,
        card: { width: 784, height: 117 },
      })
      expect(ran.some((c) => c.includes('-chop'))).toBe(false)
    })

    it('leaves out a changed turn far above it', async () => {
      const { result } = analyse({
        ...HINT_SHOT,
        changes: [...STEP_TURNS, { x: 166, y: 791, width: 768, height: 101 }],
      })

      expect(await result).toMatchObject({ kind: 'shot', height: 117 })
    })

    it('keeps the band above it', async () => {
      const band: [number, number] = [721, 776]
      const { result } = analyse({
        ...HINT_SHOT,
        changes: [{ x: 166, y: 721, width: 768, height: 171 }],
        content: profile(TURN, band, BOX, TOOLBAR, HINT),
        plate: profile(band, [798, 828]),
        shotRows: [...(HINT_SHOT.shotRows ?? []), [...band, 3]],
      })

      expect(await result).toMatchObject({
        kind: 'shot',
        height: 900 - (721 - 8),
        card: { height: 900 - (721 - 6) },
      })
    })

    it('leaves out a sent slash command that moved up with the box', async () => {
      const bubble: [number, number] = [575, 605]
      const { result } = analyse(
        {
          ...HINT_SHOT,
          shot: chatWithPromptUp(50),
          changes: [
            { x: 864, y: 575, width: 70, height: 81 },
            { x: 166, y: 766, width: 768, height: 126 },
          ],
          content: profile(bubble, [766, 809], [823, 837], [848, 892]),
          plate: profile([773, 803]),
          shotRows: [
            [...bubble, 6],
            [766, 809, 4],
            [823, 837, 5],
            [848, 892, 1],
          ],
          baselineRows: [
            [625, 655, 7],
            [816, 859, 4],
          ],
          bubbles: [bubble],
          baselineBubbles: [[625, 655]],
        },
        true,
      )

      expect(await result).toMatchObject({ kind: 'shot', height: 900 - (766 - 8) })
    })

    it("compares the draft with the baseline's where each box is", async () => {
      const { result, ran } = analyse(HINT_SHOT)
      await result

      const compared = ran.find((c) => c.includes('+repage \\) -compose difference -composite'))
      const at = (y: number) => `-crop 1528x80+336+${y * SCALE} `
      expect(compared).toContain(at(PROMPT_TEXT.y))
      expect(compared).toContain(at(PROMPT_TEXT.y - 25))
    })
  })

  // Measured on Desktop 19.39161.1, where 14 rows separate cache-tax's plate from the prompt box.
  it("finds a band as far above the prompt box as Desktop's rounder corners leave it", async () => {
    const band: [number, number] = [746, 801]
    const { analysis } = fakeAnalysis({
      changes: [...STEP_TURNS, { x: 166, y: 740, width: 768, height: 68 }],
      content: profile([275, 433], [740, 807], PROMPT_ROWS),
      plate: profile(band, [823, 853]),
      shotRows: [[740, 807, 1]],
    })

    const result = await analyseShot(analysis, {
      shot: SHOT,
      baseline: BASELINE,
      typedSteps: true,
      typedSlashCommand: false,
    })

    expect(result).toMatchObject({ kind: 'shot', card: { height: PROMPT_BOX.y - (746 - 6) } })
  })

  it('refuses a baseline whose prompt box moved, as after a Desktop upgrade', async () => {
    const { analysis } = fakeAnalysis({ baseline: chatWithPromptUp(25) })

    await expect(
      analyseShot(analysis, {
        shot: SHOT,
        baseline: BASELINE,
        typedSteps: false,
        typedSlashCommand: false,
      }),
    ).rejects.toThrow(/screen\.ts/)
  })

  it('refuses a baseline that shows a pane', async () => {
    const { analysis } = fakeAnalysis({ baseline: PANE })

    await expect(
      analyseShot(analysis, {
        shot: SHOT,
        baseline: BASELINE,
        typedSteps: false,
        typedSlashCommand: false,
      }),
    ).rejects.toThrow(/baseline/)
  })

  it('refuses a crop that carries more than pixels', async () => {
    const { analysis } = fakeAnalysis({
      ...BAND_SHOT,
      crop: (w, h) => pngOf(w, h, ['IHDR', 'tEXt', 'IDAT', 'IEND']),
    })

    await expect(
      analyseShot(analysis, {
        shot: SHOT,
        baseline: BASELINE,
        typedSteps: false,
        typedSlashCommand: false,
      }),
    ).rejects.toThrow(/pixels/)
  })
})
