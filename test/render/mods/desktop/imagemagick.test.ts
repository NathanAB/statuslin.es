import { describe, expect, it } from 'vitest'
import {
  changedBoxCommand,
  changedInRegionCommand,
  croppedPngCommand,
  greyRowsCommand,
  parseChangedBox,
  parseGreyRows,
  parsePrintedPng,
  parseProbes,
  parseRowProfile,
  parseRowSignatures,
  printedPngCommand,
  probeCommand,
  quietScreenCommand,
  rowProfileCommand,
  rowSignatureCommand,
  SCREEN_PNG_COMMAND,
  SIGNATURE_CELLS,
  scaledPngCommand,
} from '@/render/mods/desktop/imagemagick'

describe('probeCommand', () => {
  it('screenshots once, then reads each region of that shot at device scale, as a PNG only', () => {
    const command = probeCommand('/tmp/probe.png', [
      { x: 10, y: 20, width: 30, height: 4 },
      { x: 0, y: 0, width: 1, height: 1 },
    ])

    expect(command).toBe(
      [
        'import -window root -strip /tmp/probe.png',
        "convert 'png:/tmp/probe.png[0]' -crop 60x8+20+40 +repage -colorspace Gray -format '%[fx:mean] %[fx:standard_deviation]\\n' info:",
        "convert 'png:/tmp/probe.png[0]' -crop 2x2+0+0 +repage -colorspace Gray -format '%[fx:mean] %[fx:standard_deviation]\\n' info:",
      ].join(' && '),
    )
  })

  it('reads an uploaded shot without taking a new one', () => {
    const command = probeCommand('/tmp/final.png', [{ x: 1, y: 2, width: 3, height: 4 }], {
      capture: false,
    })

    expect(command).not.toContain('import')
    expect(command).toContain("convert 'png:/tmp/final.png[0]' -crop 6x8+2+4")
  })
})

describe('parseProbes', () => {
  it('reads one mean and deviation per region', () => {
    expect(parseProbes('0.857432 0.12\n0.0784314 0\n', 2)).toEqual([
      { mean: 0.857432, deviation: 0.12 },
      { mean: 0.0784314, deviation: 0 },
    ])
  })

  it('reads ImageMagick exponent notation', () => {
    expect(parseProbes('1.5e-05 0\n', 1)).toEqual([{ mean: 0.000015, deviation: 0 }])
  })

  it.each([
    ['too few lines', '0.5 0\n', 2],
    ['a stray word', '0.5 0 rm\n', 1],
    ['a value past 1', '1.5 0\n', 1],
    ['nothing', '', 1],
  ])('refuses %s', (_name, stdout, count) => {
    expect(() => parseProbes(stdout, count)).toThrow(/probe/)
  })
})

describe('changedBoxCommand', () => {
  it('compares the shots as PNGs with each mask blanked, padded so the box is never empty', () => {
    expect(
      changedBoxCommand('/tmp/baseline.png', '/tmp/final.png', [
        { x: 168, y: 563, width: 764, height: 36 },
        { x: 1084, y: 0, width: 16, height: 900 },
      ]),
    ).toBe(
      "convert 'png:/tmp/baseline.png[0]' 'png:/tmp/final.png[0]' -compose difference -composite -compose over -fill black -draw 'rectangle 336,1126 1863,1197' -draw 'rectangle 2168,0 2199,1799' -colorspace Gray -threshold 2% -bordercolor black -border 1 -format '%[fx:maxima] %@' info:",
    )
  })
})

describe('rowProfileCommand', () => {
  it('prints, per CSS row of a column, the share of it that is not page background', () => {
    expect(rowProfileCommand('/tmp/final.png', [{ x: 166, width: 768 }])).toBe(
      "set -o pipefail; convert 'png:/tmp/final.png[0]' \\( -clone 0 -crop 1536x1800+332+0 +repage \\) -delete 0 +append \\( +clone -fill 'gray(25)' -colorize 100% \\) -compose difference -composite -colorspace Gray -threshold 3% -scale 1x900! -depth 8 gray:- | od -An -v -tu1",
    )
  })

  it('reads several strips side by side, so a row is full only when every strip is', () => {
    const command = rowProfileCommand('/tmp/final.png', [
      { x: 168, width: 3 },
      { x: 929, width: 3 },
    ])

    expect(command).toContain(
      '\\( -clone 0 -crop 6x1800+336+0 +repage \\) \\( -clone 0 -crop 6x1800+1858+0 +repage \\) -delete 0 +append',
    )
  })
})

describe('greyRowsCommand', () => {
  it('prints every device pixel of a region as one grey byte, reading the shot as a PNG only', () => {
    expect(greyRowsCommand('/tmp/final.png', { x: 166, y: 730, width: 1, height: 130 })).toBe(
      "set -o pipefail; convert 'png:/tmp/final.png[0]' -crop 2x260+332+1460 +repage -colorspace Gray -depth 8 gray:- | od -An -v -tu1",
    )
  })
})

describe('parseGreyRows', () => {
  it("groups the device pixels by CSS row, so a row's texture still shows", () => {
    expect(parseGreyRows(' 0 255 51 0\n 255 255 255 255\n', { width: 1, height: 2 })).toEqual([
      [0, 1, 0.2, 0],
      [1, 1, 1, 1],
    ])
  })

  it.each([
    ['too few pixels', ' 0 255 51\n'],
    ['too many pixels', ' 0 255 51 0 0\n'],
    ['a value past a byte', ' 0 256 0 0\n'],
    ['a stray word', ' 0 x 0 0\n'],
  ])('refuses %s', (_name, stdout) => {
    expect(() => parseGreyRows(stdout, { width: 1, height: 1 })).toThrow(/grey pixels/)
  })
})

describe('changedInRegionCommand', () => {
  it("compares the baseline's region with one of the same size elsewhere in the shot", () => {
    const region = { x: 10, y: 20, width: 30, height: 4 }

    expect(
      changedInRegionCommand('/tmp/a.png', '/tmp/b.png', region, { ...region, y: 15 }),
    ).toContain(
      "convert \\( 'png:/tmp/a.png[0]' -crop 60x8+20+40 +repage \\) \\( 'png:/tmp/b.png[0]' -crop 60x8+20+30 +repage \\) -compose difference -composite",
    )
  })
})

describe('parseRowProfile', () => {
  it('reads one share per row', () => {
    expect(parseRowProfile(' 0 255 51\n 0\n', 4)).toEqual([0, 1, 0.2, 0])
  })

  it.each([
    ['too few rows', ' 0 255\n', 3],
    ['a value past a byte', ' 0 256 0\n', 3],
    ['a stray word', ' 0 x 0\n', 3],
  ])('refuses %s', (_name, stdout, count) => {
    expect(() => parseRowProfile(stdout, count)).toThrow(/row profile/)
  })
})

describe('parseChangedBox', () => {
  it('is null when nothing differs', () => {
    expect(parseChangedBox('0 0x0+2202+1282')).toBeNull()
  })

  it('takes off the padding and rounds outward to CSS pixels', () => {
    expect(parseChangedBox('1 1536x80+333+1031')).toEqual({
      x: 166,
      y: 515,
      width: 768,
      height: 40,
    })
    expect(parseChangedBox('1 3x3+2+2')).toEqual({ x: 0, y: 0, width: 2, height: 2 })
  })

  it.each([
    ['garbage', 'convert: unable to open image'],
    ['a negative offset', '1 10x10+-5+3'],
    ['a fractional maximum', '0.5 10x10+5+3'],
  ])('refuses %s', (_name, stdout) => {
    expect(() => parseChangedBox(stdout)).toThrow(/comparison/)
  })
})

describe('croppedPngCommand', () => {
  it('re-encodes the first frame of the crop from its pixels alone, to stdout', () => {
    expect(croppedPngCommand('/tmp/final.png', { x: 158, y: 507, width: 784, height: 129 })).toBe(
      "convert 'png:/tmp/final.png[0]' -crop 1568x258+316+1014 +repage -strip -define png:exclude-chunks=all png:-",
    )
  })

  it('chops out the cut rows, the lowest first so the higher ones stay where they were', () => {
    const command = croppedPngCommand(
      '/tmp/final.png',
      { x: 158, y: 292, width: 784, height: 604 },
      [
        { from: 366, rows: 349 },
        { from: 760, rows: 20 },
      ],
    )

    expect(command).toBe(
      "convert 'png:/tmp/final.png[0]' -crop 1568x1208+316+584 +repage -chop 0x40+0+936 -chop 0x698+0+148 +repage -strip -define png:exclude-chunks=all png:-",
    )
  })
})

describe('scaledPngCommand', () => {
  it('re-encodes the first frame scaled to exactly the given device size, from its pixels alone', () => {
    expect(scaledPngCommand('/tmp/final.png', { width: 1100, height: 900 })).toBe(
      "convert 'png:/tmp/final.png[0]' -resize '1100x900!' -strip -define png:exclude-chunks=all png:-",
    )
  })
})

describe('rowSignatureCommand', () => {
  it('prints, per CSS row of a column, which of its cells hold anything but page background, one bit each', () => {
    expect(rowSignatureCommand('/tmp/final.png', { x: 158, width: 784 })).toBe(
      `set -o pipefail; convert 'png:/tmp/final.png[0]' -crop 1568x1800+316+0 +repage \\( +clone -fill 'gray(25)' -colorize 100% \\) -compose difference -composite -colorspace Gray -threshold 3% -scale ${SIGNATURE_CELLS}x900! -threshold 0 -depth 1 gray:- | base64 -w0`,
    )
  })
})

describe('parseRowSignatures', () => {
  const bytesPerRow = SIGNATURE_CELLS / 8

  it('reads one signature per row', () => {
    const bytes = new Uint8Array(2 * bytesPerRow)
    bytes[bytesPerRow] = 0x80
    const [first, second] = parseRowSignatures(Buffer.from(bytes).toString('base64'), 2)

    expect(first).toEqual(new Uint8Array(bytesPerRow))
    expect(second?.[0]).toBe(0x80)
  })

  it.each([
    ['too few rows', Buffer.from(new Uint8Array(bytesPerRow)).toString('base64'), 2],
    ['anything but base64', 'not base64!', 1],
  ])('refuses %s', (_name, stdout, rows) => {
    expect(() => parseRowSignatures(stdout, rows)).toThrow(/row signatures/)
  })
})

describe('SCREEN_PNG_COMMAND', () => {
  it('prints the whole virtual display as a PNG', () => {
    expect(SCREEN_PNG_COMMAND).toBe('import -window root -strip png:-')
  })
})

describe('printed PNGs', () => {
  it('come out base64-encoded, failing if any stage fails', () => {
    expect(printedPngCommand('import -window root -strip png:-')).toBe(
      'set -o pipefail; import -window root -strip png:- | base64 -w0',
    )
  })

  it('decode back to the bytes', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255])

    expect(parsePrintedPng(`${Buffer.from(bytes).toString('base64')}\n`)).toEqual(bytes)
  })

  it.each([
    ['not base64', 'iVBOR w0K!'],
    ['nothing', ''],
  ])('refuses %s', (_name, stdout) => {
    expect(() => parsePrintedPng(stdout)).toThrow(/printed PNG/)
  })
})

describe('quietScreenCommand', () => {
  it('stops once the screen has not changed for the quiet time, or at the limit', () => {
    const command = quietScreenCommand('/tmp/quiet.png', {
      quietMs: 2000,
      maxMs: 10_000,
      pollMs: 500,
    })

    expect(command).toContain('import -window root -strip /tmp/quiet.png')
    expect(command).toContain('sleep 0.5')
  })

  it('counts wall-clock time, so slow screenshots cannot stretch it past its limit', () => {
    const command = quietScreenCommand('/tmp/quiet.png', {
      quietMs: 2000,
      maxMs: 10_000,
      pollMs: 500,
    })

    expect(command).toContain('end=$(( $(date +%s%3N) + 10000 ))')
    expect(command).toContain('while [ "$(date +%s%3N)" -lt "$end" ]')
    expect(command).toContain('[ $((now - since)) -ge 2000 ] && exit 0')
  })
})
