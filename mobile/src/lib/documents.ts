import * as DocumentPicker from 'expo-document-picker'
import { File } from 'expo-file-system'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import { api } from './api'
import { UPLOAD_TIMEOUT_MS } from './config'
import { jpegsToPdf } from './pdf'
import { CameraDenied } from './photos'

/** Same categories as the web dashboard's "Attach Document" dialog, so an entry's documents look the same everywhere. */
export const DOC_CATEGORIES: { value: string; label: string; subTypes: string[] }[] = [
  { value: 'kyc', label: 'KYC Document', subTypes: ['Aadhaar Card', 'PAN Card', 'Voter ID', 'Driving License', 'Passport'] },
  { value: 'income', label: 'Income Proof', subTypes: ['Salary Slip (Last 3 Mo)', 'Bank Statement (6 Mo)', 'ITR / Form 16', 'Cash Flow / P&L'] },
  { value: 'property', label: 'Property Document', subTypes: ['Sale Deed / Agreement', 'Patta / Khata Certificate', 'Encumbrance Certificate (EC)', 'Approved Building Plan', 'Tax Receipt'] },
  { value: 'application', label: 'Application Form', subTypes: ['Signed Application Form', 'Customer Photograph', 'Loan Agreement', 'Cheque / NACH Mandate'] },
  { value: 'other', label: 'Certificate / Other', subTypes: ['Legal Clearance', 'Valuation Report', 'NOC Certificate', 'Other'] },
]

/** The server's per-file limit (MAX_UPLOAD_BYTES): checked here first so the user gets a clear message. */
export const MAX_DOC_BYTES = 15 * 1024 * 1024
/** Scanned pages joined into one PDF; each page is ~0.3–0.8 MB after compression, so this stays under the limit. */
export const MAX_SCAN_PAGES = 15
/** Long side of a scanned or picked photo after compression: sharp enough to read small print and stamps. */
const MAX_IMAGE_SIDE = 2000
const JPEG_QUALITY = 0.7

/** File types the Upload button offers: PDFs, photos and the usual office documents. */
const PICKABLE = [
  'application/pdf',
  'image/*',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]

export interface AttachedDoc {
  id: string
  entry_id: string
  category: string
  sub_type: string | null
  file_name: string
  mime_type: string
  size_bytes: number
  notes: string | null
  created_at: string | null
  uploaded_by: string
  uploaded_by_name: string | null
  url: string
}

/** One photographed page of a document scan, already compressed. */
export interface ScanPage { uri: string; width: number; height: number }
/** A file chosen from the phone (PDF, photo, Word/Excel), ready to upload as its own document. */
export interface PickedFile { uri: string; name: string; mime: string; size: number }

export interface DocMeta { category: string; sub_type?: string; notes?: string }

export const listDocuments = (entryId: string) => api<AttachedDoc[]>('GET', `/entries/${entryId}/documents`)

export const deleteDocument = (entryId: string, docId: string) => api('DELETE', `/entries/${entryId}/documents/${docId}`)

/** Downsizes and re-encodes a photo as JPEG: a 12 MP camera shot (3–6 MB) becomes ~0.3–0.8 MB, still readable. */
async function compressImage(uri: string): Promise<ScanPage> {
  const ctx = ImageManipulator.manipulate(uri)
  const loaded = await ctx.renderAsync()
  const long = Math.max(loaded.width, loaded.height)
  let ref = loaded
  if (long > MAX_IMAGE_SIDE) {
    ctx.resize(loaded.width >= loaded.height ? { width: MAX_IMAGE_SIDE } : { height: MAX_IMAGE_SIDE })
    ref = await ctx.renderAsync()
  }
  const out = await ref.saveAsync({ format: SaveFormat.JPEG, compress: JPEG_QUALITY })
  return { uri: out.uri, width: out.width, height: out.height }
}

/** Photographs one page with the camera; null if the user backs out. */
export async function scanDocumentPage(): Promise<ScanPage | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  if (!perm.granted) throw new CameraDenied('Allow camera access to scan documents')
  const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9, exif: false })
  if (res.canceled || !res.assets?.length) return null
  try {
    return await compressImage(res.assets[0]!.uri)
  } catch {
    throw new Error('Could not read the photo. Please scan the page again')
  }
}

const extOf = (name: string) => (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

/** Lets the user choose one or more files from the phone (Files, Downloads, Gallery, Drive). Photos are compressed. */
export async function pickDocumentFiles(): Promise<PickedFile[]> {
  const res = await DocumentPicker.getDocumentAsync({ type: PICKABLE, multiple: true, copyToCacheDirectory: true })
  if (res.canceled || !res.assets?.length) return []
  const out: PickedFile[] = []
  for (const a of res.assets) {
    const mime = a.mimeType || MIME_BY_EXT[extOf(a.name)] || 'application/octet-stream'
    if (mime.startsWith('image/') && mime !== 'image/gif') {
      try {
        const img = await compressImage(a.uri)
        const base = a.name.replace(/\.[^.]+$/, '') || 'photo'
        out.push({ uri: img.uri, name: `${base}.jpg`, mime: 'image/jpeg', size: new File(img.uri).size ?? 0 })
        continue
      } catch { /* a format the phone cannot decode: upload it as it is */ }
    }
    out.push({ uri: a.uri, name: a.name, mime, size: a.size ?? new File(a.uri).size ?? 0 })
  }
  return out
}

const tooBig = (bytes: number) =>
  new Error(`This file is ${(bytes / 1024 / 1024).toFixed(1)} MB; the limit is ${MAX_DOC_BYTES / 1024 / 1024} MB`)

/** Sends one file. The mobile app never sends multipart/form-data: like its photo sync, it POSTs raw bytes with the
 *  metadata in the query string (see POST /documents/raw on the backend). */
async function sendDocument(entryId: string, bytes: Uint8Array<ArrayBuffer>, fileName: string, mime: string, meta: DocMeta) {
  if (bytes.byteLength > MAX_DOC_BYTES) throw tooBig(bytes.byteLength)
  const params = new URLSearchParams({ category: meta.category, file_name: fileName })
  if (meta.sub_type) params.set('sub_type', meta.sub_type)
  if (meta.notes) params.set('notes', meta.notes)
  return api<AttachedDoc>('POST', `/entries/${entryId}/documents/raw?${params.toString()}`, {
    rawBody: bytes, headers: { 'Content-Type': mime }, timeoutMs: UPLOAD_TIMEOUT_MS,
  })
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Document'

/** Uploads a scan: one page as a JPEG, several pages joined into one PDF (one document, in page order). */
export async function uploadScan(entryId: string, pages: ScanPage[], meta: DocMeta): Promise<AttachedDoc> {
  if (!pages.length) throw new Error('Scan at least one page')
  const title = safeName(meta.sub_type || meta.category)
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  const jpegs = await Promise.all(pages.map((p) => new File(p.uri).bytes()))
  if (jpegs.length === 1) return sendDocument(entryId, jpegs[0]!, `${title} ${stamp}.jpg`, 'image/jpeg', meta)
  const pdf = jpegsToPdf(jpegs) as Uint8Array<ArrayBuffer>
  return sendDocument(entryId, pdf, `${title} ${stamp} - ${pages.length} pages.pdf`, 'application/pdf', meta)
}

/** Uploads one chosen file as its own document under the selected type. */
export async function uploadPickedFile(entryId: string, file: PickedFile, meta: DocMeta): Promise<AttachedDoc> {
  if (file.size > MAX_DOC_BYTES) throw tooBig(file.size)
  const bytes = await new File(file.uri).bytes()
  return sendDocument(entryId, bytes, safeName(file.name), file.mime, meta)
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}
