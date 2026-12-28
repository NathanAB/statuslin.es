import { type CSSProperties, createElement } from 'react'
import satori from 'satori'
import { describe, expect, it } from 'vitest'
import { cellWidth, fitFontSize, fitRowsFontSize, fitWithin, lineHeight } from '@/og/fit'
import { cardSatoriOptions } from '@/og/render'

describe('cellWidth', () => {
  it('counts one cell per character of ASCII, box drawing and blocks', () => {
    expect(cellWidth('ctx 22%')).toBe(7)
    expect(cellWidth('╭──╮ █░')).toBe(7)
  })

  it('counts two cells for wide CJK characters and for pictographs satori draws as emoji', () => {
    expect(cellWidth('日本')).toBe(4)
    expect(cellWidth('☀ 44k')).toBe(6)
  })

  it('counts nothing for combining marks and joiners', () => {
    expect(cellWidth('é')).toBe(1)
    expect(cellWidth('☀️')).toBe(2)
  })
})

describe('fitFontSize', () => {
  it('keeps the largest size when every line fits', () => {
    expect(fitFontSize([['short'], ['lines']], 19, 1016)).toBe(19)
  })

  it('shrinks the size until the widest line fits the width, at 0.6em a cell', () => {
    const size = fitFontSize([['x'.repeat(40)], ['x'.repeat(100)]], 19, 1016)

    expect(size).toBeLessThan(19)
    expect(100 * 0.6 * size + 1).toBeLessThanOrEqual(1016)
    expect(100 * 0.6 * (size + 0.01) + 1).toBeGreaterThan(1016)
  })

  // satori rounds each span's width up to a whole pixel, so a line of many colored spans draws
  // wider than its cells alone.
  it('leaves a pixel per span of the line', () => {
    const spans = Array.from({ length: 16 }, () => 'x'.repeat(6))
    const size = fitFontSize([spans], 19, 1016)

    expect(96 * 0.6 * size + 16).toBeLessThanOrEqual(1016)
    expect(96 * 0.6 * (size + 0.01) + 16).toBeGreaterThan(1016)
  })

  it('keeps the largest size for no lines at all', () => {
    expect(fitFontSize([], 19, 1016)).toBe(19)
  })
})

describe('fitRowsFontSize', () => {
  it('keeps the largest size when every row fits the height', () => {
    expect(fitRowsFontSize(3, 19, 300)).toBe(19)
  })

  // 280px over 20 rows leaves 14px a row: 14 / 1.32 = 10.606…, which satori lays out 14px tall.
  it('shrinks the size until the rows fit the height, each row a whole pixel tall', () => {
    expect(fitRowsFontSize(20, 19, 280)).toBe(10.6)
    expect(20 * lineHeight(10.6)).toBe(280)
  })

  it('never lays a row out taller than its share, up to the largest size a card draws', () => {
    for (let share = 1; share <= 25; share++) {
      expect(lineHeight(fitRowsFontSize(1, 19, share))).toBeLessThanOrEqual(share)
    }
  })

  it('keeps the largest size for no rows at all', () => {
    expect(fitRowsFontSize(0, 19, 280)).toBe(19)
  })
})

describe('fitWithin', () => {
  it('scales a wide image to the width of the box, keeping its aspect ratio', () => {
    expect(fitWithin({ width: 784, height: 129 }, { width: 1056, height: 250 })).toEqual({
      width: 1056,
      height: 173,
    })
  })

  it('scales a tall image to the height of the box, keeping its aspect ratio', () => {
    expect(fitWithin({ width: 356, height: 800 }, { width: 1056, height: 250 })).toEqual({
      width: 111,
      height: 250,
    })
  })
})

/** The height satori lays out a line of text at. */
async function laidOutHeight(style: CSSProperties): Promise<number | undefined> {
  const heights: number[] = []
  const line = createElement(
    'div',
    { style: { display: 'flex', fontFamily: 'StatuslineNerd', ...style } },
    'ctx 22%',
  )
  await satori(line, {
    ...cardSatoriOptions(),
    onNodeDetected: (node) => heights.push(node.height),
  })
  return heights[0]
}

describe('lineHeight', () => {
  // 24 is a size where rounding the ascent and descent apart gives a pixel less than rounding
  // their sum, and 25 one where it gives a pixel more.
  it.each([10, 17.43, 19, 24, 25, 30, 54])(
    'matches the height satori lays out a line of %spx text at',
    async (fontSize) => {
      expect(lineHeight(fontSize)).toBe(await laidOutHeight({ fontSize }))
    },
  )

  it.each([
    [60, 1],
    [26, 1.3],
    [17.43, 1.45],
  ])(
    'matches the height satori lays out a line of %spx text at with a line height of %sem',
    async (fontSize, lineHeightEm) => {
      expect(lineHeight(fontSize, lineHeightEm)).toBe(
        await laidOutHeight({ fontSize, lineHeight: lineHeightEm }),
      )
    },
  )
})
