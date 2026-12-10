/**
 * Joins JPEG pages into one PDF, on the phone, with no native module: a PDF can hold a JPEG's bytes as they are
 * (DCTDecode), so each page is just the photo plus a one-line drawing instruction. Used for multi-page document scans
 * (a 6-month bank statement, Aadhaar front and back) so they are attached as one document.
 *
 * The same file lives in admin-web/src/utils/pdf.ts; keep the two in step.
 */

export interface JpegInfo { width: number; height: number; components: number }

/** Reads the size and colour channels from a JPEG's frame header (SOFn marker). */
export function jpegInfo(b: Uint8Array): JpegInfo {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) throw new Error('Not a JPEG image')
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue }
    const marker = b[i + 1]!
    if (marker === 0xff) { i++; continue } // fill byte
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue } // no length
    const len = (b[i + 2]! << 8) | b[i + 3]!
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      return { height: (b[i + 5]! << 8) | b[i + 6]!, width: (b[i + 7]! << 8) | b[i + 8]!, components: b[i + 9]! }
    }
    if (marker === 0xda) break // start of scan: no frame header found before the image data
    i += 2 + len
  }
  throw new Error('Could not read the JPEG image size')
}

const ascii = (s: string) => {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}

const COLOR_SPACE: Record<number, string> = { 1: '/DeviceGray', 3: '/DeviceRGB', 4: '/DeviceCMYK' }
/** The long side of every page, in points: A4's long side, so pages print and zoom like paper. */
const PAGE_LONG_SIDE = 842

/** One PDF with a page per JPEG, each page the image's own shape (long side the length of A4). */
export function jpegsToPdf(pages: Uint8Array[]): Uint8Array {
  if (!pages.length) throw new Error('No pages to put in the PDF')
  const chunks: Uint8Array[] = []
  const offsets: number[] = [] // byte offset of object n at offsets[n - 1]
  let size = 0
  const push = (c: Uint8Array) => { chunks.push(c); size += c.length }
  const text = (s: string) => push(ascii(s))

  // object numbers: 1 catalog, 2 page tree, then per page: page, image, drawing
  const n = pages.length
  const pageObj = (k: number) => 3 + k * 3
  const kids = Array.from({ length: n }, (_, k) => `${pageObj(k)} 0 R`).join(' ')

  text('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  offsets[0] = size
  text('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  offsets[1] = size
  text(`2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${n} >>\nendobj\n`)

  pages.forEach((jpeg, k) => {
    const info = jpegInfo(jpeg)
    const scale = PAGE_LONG_SIDE / Math.max(info.width, info.height)
    const w = +(info.width * scale).toFixed(2)
    const h = +(info.height * scale).toFixed(2)
    const p = pageObj(k)
    const cs = COLOR_SPACE[info.components] ?? '/DeviceRGB'
    const decode = info.components === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : '' // Adobe CMYK JPEGs are stored inverted

    offsets[p - 1] = size
    text(`${p} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] `
      + `/Resources << /XObject << /Im0 ${p + 1} 0 R >> >> /Contents ${p + 2} 0 R >>\nendobj\n`)

    offsets[p] = size
    text(`${p + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} `
      + `/ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode${decode} /Length ${jpeg.length} >>\nstream\n`)
    push(jpeg)
    text('\nendstream\nendobj\n')

    const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`
    offsets[p + 1] = size
    text(`${p + 2} 0 obj\n<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`)
  })

  const count = offsets.length + 1
  const xrefAt = size
  text(`xref\n0 ${count}\n0000000000 65535 f \n`)
  text(offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join(''))
  text(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`)

  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}
