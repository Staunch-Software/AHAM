import * as Crypto from 'expo-crypto'
import { File } from 'expo-file-system'
import * as ImagePicker from 'expo-image-picker'
import { api } from './api'
import { CameraDenied } from './photos'

/** Same categories as the web dashboard's "Attach Document" dialog, so an entry's documents look the same everywhere. */
export const DOC_CATEGORIES: { value: string; label: string; subTypes: string[] }[] = [
  { value: 'kyc', label: 'KYC Document', subTypes: ['Aadhaar Card', 'PAN Card', 'Voter ID', 'Driving License', 'Passport'] },
  { value: 'income', label: 'Income Proof', subTypes: ['Salary Slip (Last 3 Mo)', 'Bank Statement (6 Mo)', 'ITR / Form 16', 'Cash Flow / P&L'] },
  { value: 'property', label: 'Property Document', subTypes: ['Sale Deed / Agreement', 'Patta / Khata Certificate', 'Encumbrance Certificate (EC)', 'Approved Building Plan', 'Tax Receipt'] },
  { value: 'application', label: 'Application Form', subTypes: ['Signed Application Form', 'Customer Photograph', 'Loan Agreement', 'Cheque / NACH Mandate'] },
  { value: 'other', label: 'Certificate / Other', subTypes: ['Legal Clearance', 'Valuation Report', 'NOC Certificate', 'Other'] },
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

export const listDocuments = (entryId: string) => api<AttachedDoc[]>('GET', `/entries/${entryId}/documents`)

export const deleteDocument = (entryId: string, docId: string) => api('DELETE', `/entries/${entryId}/documents/${docId}`)

/** Opens the camera (no gallery: the document should be photographed now, same rule as entry evidence photos). */
export async function captureDocumentPhoto(): Promise<{ uri: string; mime: string } | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync()
  if (!perm.granted) throw new CameraDenied('Allow camera access to scan documents')
  const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false })
  if (res.canceled || !res.assets?.length) return null
  return { uri: res.assets[0]!.uri, mime: res.assets[0]!.mimeType ?? 'image/jpeg' }
}

/** Uploads the captured photo as a document attachment. The mobile app never sends multipart/form-data: like its
 *  photo sync, it PUTs raw bytes with the metadata in the query string (see POST /documents/raw on the backend). */
export async function uploadDocument(
  entryId: string,
  photo: { uri: string; mime: string },
  meta: { category: string; sub_type?: string; notes?: string },
): Promise<AttachedDoc> {
  const bytes = await new File(photo.uri).bytes()
  const ext = photo.mime.includes('png') ? 'png' : 'jpg'
  const fileName = `${meta.category}_${Crypto.randomUUID()}.${ext}`
  const params = new URLSearchParams({ category: meta.category, file_name: fileName })
  if (meta.sub_type) params.set('sub_type', meta.sub_type)
  if (meta.notes) params.set('notes', meta.notes)
  return api<AttachedDoc>('POST', `/entries/${entryId}/documents/raw?${params.toString()}`, {
    rawBody: bytes, headers: { 'Content-Type': photo.mime },
  })
}
