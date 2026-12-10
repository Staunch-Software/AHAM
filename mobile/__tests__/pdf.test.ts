import { describe, expect, it } from '@jest/globals'
import { jpegInfo, jpegsToPdf } from '../src/lib/pdf'

/** A JPEG-shaped byte string: SOI, an APP0 segment, then a baseline frame header (SOF0) of the given size. */
function fakeJpeg(width: number, height: number, components = 3): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, components,
    1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, 0xff, 0xda, 0x00, 0x02, 0xab, 0xcd, 0xff, 0xd9])
}

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('')

describe('jpegInfo', () => {
  it('reads the size and channels from the frame header', () => {
    expect(jpegInfo(fakeJpeg(1500, 2000))).toEqual({ width: 1500, height: 2000, components: 3 })
    expect(jpegInfo(fakeJpeg(800, 600, 1)).components).toBe(1)
  })

  it('refuses something that is not a JPEG', () => {
    expect(() => jpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toThrow('Not a JPEG')
  })
})

describe('jpegsToPdf', () => {
  it('makes one page per image, with a cross-reference table that points at each object', () => {
    const pdf = latin1(jpegsToPdf([fakeJpeg(1500, 2000), fakeJpeg(2000, 1500, 1), fakeJpeg(1000, 1000)]))
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    expect(pdf).toContain('/Count 3')
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(3)
    expect(pdf).toContain('/DeviceGray')
    // portrait page keeps A4's long side as its height, landscape as its width
    expect(pdf).toContain('/MediaBox [0 0 631.5 842]')
    expect(pdf).toContain('/MediaBox [0 0 842 631.5]')

    const xrefAt = Number(pdf.match(/startxref\n(\d+)/)![1])
    expect(pdf.slice(xrefAt, xrefAt + 4)).toBe('xref')
    const [, count] = pdf.slice(xrefAt).match(/xref\n0 (\d+)/)!
    const entries = pdf.slice(xrefAt).split('\n').slice(3, 3 + Number(count) - 1)
    entries.forEach((line, k) => {
      const offset = Number(line.slice(0, 10))
      expect(pdf.slice(offset, offset + `${k + 1} 0 obj`.length)).toBe(`${k + 1} 0 obj`)
    })
  })

  it('needs at least one page', () => {
    expect(() => jpegsToPdf([])).toThrow()
  })
})
