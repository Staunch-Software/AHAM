import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Camera, FileText, Image as ImageIcon, Plus, Sliders, Trash2, Upload, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button, Dialog, ErrorBox, Field, Input, Select, Textarea } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { type DocumentFilter, formatBytes, processDocumentImage, type ProcessedImage } from '../../utils/imageProcessing'
import { jpegsToPdf } from '../../utils/pdf'

/** Same list as the mobile app (mobile/src/lib/docTypes.ts). Every group ends with Others: the user then types the
 *  document's name, which is stored as its type. */
const OTHERS = 'Others'
const MAX_DOC_NAME = 100
const CATEGORIES = [
  { value: 'kyc', label: 'KYC Document', subTypes: ['Aadhaar Card', 'PAN Card', 'Voter ID', 'Driving License', 'Passport', OTHERS] },
  { value: 'income', label: 'Income Proof', subTypes: ['Salary Slip (Last 3 Mo)', 'Salary Certificate', 'Bank Statement (1 Yr)', 'Bank Statement (6 Mo)', 'ITR / Form 16', 'Cash Flow / P&L', 'MSME Certificate', 'Business Bills', 'SOA', OTHERS] },
  { value: 'property', label: 'Property Document', subTypes: ['Property Documents', 'Sale Deed / Agreement', 'Sale Agreement', 'Patta / Khata Certificate', 'Encumbrance Certificate (EC)', 'Approved Building Plan', 'Estimation', 'Tax Receipt', 'EB Bill', 'MODTD', OTHERS] },
  { value: 'application', label: 'Application Form', subTypes: ['Signed Application Form', 'Customer Photograph', OTHERS] },
  { value: 'other', label: 'Others', subTypes: [OTHERS] },
]

/** The server's per-file limit (MAX_UPLOAD_BYTES). */
const MAX_BYTES = 15 * 1024 * 1024
/** Scanned pages joined into one PDF (~0.3–0.8 MB a page, so this stays under the limit). */
const MAX_PAGES = 15
const ACCEPT = 'application/pdf,image/*,.doc,.docx,.xls,.xlsx'
/** Photos that are re-encoded (downsized JPEG) before upload; anything else is sent as it is. */
const COMPRESSIBLE = /^image\/(jpeg|png|webp|bmp)$/

interface ScanPage { id: string; raw: string; processed: ProcessedImage }
interface PickedFile { id: string; file: File }

/** A checklist item's upload: the type and person are already known. */
export interface AttachPreset { category: string; subType: string; applicant: 'applicant' | 'co_applicant' }

interface Props {
  preset?: AttachPreset
  entryId: string
  entryCode: string
  onClose: () => void
  onSuccess?: () => void
}

const newId = () => Math.random().toString(36).slice(2)

const loadImage = async (src: string) => {
  const img = new Image()
  img.src = src
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('Could not read the image')) })
  return img
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9 ._-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Document'

export function DocumentAttachModal({ entryId, entryCode, preset, onClose, onSuccess }: Props) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<'upload' | 'camera'>('upload')

  // Form State
  // an item the company added has no listed type: it goes in as a typed name
  const listed = !preset || CATEGORIES.find((c) => c.value === preset.category)?.subTypes.includes(preset.subType)
  const [category, setCategory] = useState(preset?.category ?? 'kyc')
  const [subType, setSubType] = useState(preset ? (listed ? preset.subType : OTHERS) : 'Aadhaar Card')
  const [customSubType, setCustomSubType] = useState(preset && !listed ? preset.subType : '')
  const [applicant, setApplicant] = useState<string>(preset?.applicant ?? 'applicant')
  const [notes, setNotes] = useState('')

  // Files chosen from the computer (each becomes its own document) and scanned pages (joined into one document)
  const [files, setFiles] = useState<PickedFile[]>([])
  const [pages, setPages] = useState<ScanPage[]>([])
  const [dragging, setDragging] = useState(false)
  const [cameraActive, setCameraActive] = useState(false)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [filter, setFilter] = useState<DocumentFilter>('original')
  const [processing, setProcessing] = useState(false)
  const [progress, setProgress] = useState<string | null>(null)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const currentCategory = CATEGORIES.find((c) => c.value === category) || CATEGORIES[0]
  const finalSubType = subType === OTHERS ? customSubType.replace(/\s+/g, ' ').trim() : subType
  const nameMissing = subType === OTHERS && !finalSubType
  const pendingCount = (pages.length ? 1 : 0) + files.length

  // Cleanup camera stream on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop())
      }
    }
  }, [])

  // The <video> exists only while the camera is on: hand it the stream once it is rendered
  useEffect(() => {
    const v = videoRef.current
    if (cameraActive && v && streamRef.current && v.srcObject !== streamRef.current) {
      v.srcObject = streamRef.current
      v.play().catch(() => {})
    }
  }, [cameraActive])

  const startCamera = async () => {
    setCameraError(null)
    if (pages.length >= MAX_PAGES) {
      setCameraError(`A scan can have up to ${MAX_PAGES} pages. Attach these, then scan the rest.`)
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      })
      streamRef.current = stream
      setCameraActive(true)
    } catch (err: any) {
      setCameraError(err?.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow the camera for this site in the browser, or use File Upload.'
        : err?.message || 'Cannot access the camera. Use File Upload instead.')
      setCameraActive(false)
    }
  }

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    setCameraActive(false)
  }

  const switchTab = (nextTab: 'upload' | 'camera') => {
    setTab(nextTab)
    if (nextTab === 'camera') {
      if (!pages.length) startCamera()
    } else {
      stopCamera()
    }
  }

  /** Takes the current camera frame as the next page; the camera stays on for the following page. */
  const captureFrame = async () => {
    if (!videoRef.current) return
    setProcessing(true)
    try {
      const raw = await processDocumentImage(videoRef.current, 'original')
      const processed = filter === 'original' ? raw : await processDocumentImage(await loadImage(raw.dataUrl), filter)
      const next = [...pages, { id: newId(), raw: raw.dataUrl, processed }]
      setPages(next)
      if (next.length >= MAX_PAGES) stopCamera()
    } catch (e: any) {
      setCameraError(e?.message || 'Failed to capture the page')
    } finally {
      setProcessing(false)
    }
  }

  /** The scanner filter applies to every page, so the document looks the same throughout. */
  const applyFilter = async (nextFilter: DocumentFilter) => {
    setFilter(nextFilter)
    if (!pages.length) return
    setProcessing(true)
    try {
      const redone = await Promise.all(pages.map(async (p) => ({ ...p, processed: await processDocumentImage(await loadImage(p.raw), nextFilter) })))
      setPages(redone)
    } finally {
      setProcessing(false)
    }
  }

  const addFiles = (list: FileList | File[] | null) => {
    if (!list) return
    const chosen = Array.from(list)
    const tooBig = chosen.filter((f) => f.size > MAX_BYTES)
    if (tooBig.length) setCameraError(`${tooBig.map((f) => f.name).join(', ')}: larger than ${MAX_BYTES / 1024 / 1024} MB`)
    else setCameraError(null)
    setFiles((cur) => [...cur, ...chosen.filter((f) => f.size <= MAX_BYTES).map((file) => ({ id: newId(), file }))])
  }

  const uploadOne = (blob: Blob, fileName: string) => {
    const fd = new FormData()
    fd.append('category', category)
    fd.append('applicant', applicant)
    if (finalSubType) fd.append('sub_type', finalSubType)
    if (notes.trim()) fd.append('notes', notes.trim())
    fd.append('file', blob, fileName)
    return api.post(`/entries/${entryId}/documents`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  }

  /** The scan goes up as one document (a JPEG, or a PDF of all pages) and each file as its own document. What fails
   *  stays in the list to try again. */
  const m = useMutation({
    mutationFn: async () => {
      if (!pendingCount) throw new Error('Choose files or scan a document first')
      if (nameMissing) throw new Error('Type the name of the document, for example Ration card')
      const title = safeName(finalSubType || category)
      const total = pendingCount
      let n = 0
      const failed: string[] = []
      try {
        if (pages.length) {
          setProgress(`Uploading ${++n} of ${total}…`)
          try {
            if (pages.length === 1) {
              await uploadOne(pages[0].processed.blob, `${title} ${Date.now()}.jpg`)
            } else {
              const jpegs = await Promise.all(pages.map(async (p) => new Uint8Array(await p.processed.blob.arrayBuffer())))
              const pdf = new Blob([jpegsToPdf(jpegs) as BlobPart], { type: 'application/pdf' })
              await uploadOne(pdf, `${title} ${Date.now()} - ${pages.length} pages.pdf`)
            }
            setPages([])
          } catch (e) {
            failed.push(`Scan: ${errorMessage(e)}`)
          }
        }
        for (const { id, file } of files) {
          setProgress(`Uploading ${++n} of ${total}…`)
          try {
            if (COMPRESSIBLE.test(file.type)) {
              const url = URL.createObjectURL(file)
              try {
                const img = await processDocumentImage(await loadImage(url), 'original')
                await uploadOne(img.blob, file.name.replace(/\.[^/.]+$/, '') + '.jpg')
              } finally {
                URL.revokeObjectURL(url)
              }
            } else {
              await uploadOne(file, file.name)
            }
            setFiles((cur) => cur.filter((f) => f.id !== id))
          } catch (e) {
            failed.push(`${file.name}: ${errorMessage(e)}`)
          }
        }
      } finally {
        setProgress(null)
        qc.invalidateQueries({ queryKey: ['entry-documents', entryId] })
        qc.invalidateQueries({ queryKey: ['checklist', entryId] })
        qc.invalidateQueries({ queryKey: ['entries'] })
        qc.invalidateQueries({ queryKey: ['branch-leads'] })
      }
      if (failed.length) throw new Error(failed.join(' · '))
    },
    onSuccess: () => {
      stopCamera()
      onSuccess?.()
      onClose()
    },
  })

  const tabClass = (on: boolean) => `flex items-center gap-2 px-4 py-2.5 text-sm font-semibold border-b-2 transition-colors ${
    on ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`

  return (
    <Dialog title={`Attach Document · ${entryCode}`} onClose={() => { stopCamera(); onClose() }} wide>
      <ErrorBox error={m.error ? errorMessage(m.error) : cameraError} />

      {/* Mode Navigation */}
      <div className="flex border-b border-slate-200 mb-4">
        <button type="button" onClick={() => switchTab('upload')} className={tabClass(tab === 'upload')}>
          <Upload size={16} /> File Upload{files.length ? ` (${files.length})` : ''}
        </button>
        <button type="button" onClick={() => switchTab('camera')} className={tabClass(tab === 'camera')}>
          <Camera size={16} /> Camera / Document Scanner{pages.length ? ` (${pages.length} pages)` : ''}
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Left Column: Capture / File Area */}
        <div className="space-y-3">
          {tab === 'upload' && (
            <>
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files) }}
                className={`flex flex-col items-center justify-center p-6 border-2 border-dashed rounded-xl cursor-pointer transition-all text-center min-h-[160px] ${
                  dragging ? 'border-brand-500 bg-brand-50' : 'border-slate-300 bg-slate-50 hover:border-brand-500 hover:bg-white'}`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className="hidden"
                  onChange={(e) => { addFiles(e.target.files); e.target.value = '' }}
                />
                <div className="space-y-2">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                    <Upload size={24} />
                  </div>
                  <div className="text-sm font-medium text-slate-800">
                    {files.length ? 'Add more files' : 'Click to choose files, or drag & drop'}
                  </div>
                  <div className="text-xs text-slate-500">PDF, photos, Word or Excel · several at once · up to 15 MB each</div>
                </div>
              </div>

              {files.length > 0 && (
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
                  {files.map(({ id, file }) => (
                    <li key={id} className="flex items-center gap-3 px-3 py-2">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
                        {file.type.startsWith('image/') ? <ImageIcon size={16} /> : <FileText size={16} />}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-900">{file.name}</span>
                        <span className="block text-xs text-slate-500">{formatBytes(file.size)}</span>
                      </span>
                      <button type="button" aria-label={`Remove ${file.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-roof-600"
                        onClick={() => setFiles((cur) => cur.filter((f) => f.id !== id))}>
                        <X size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}

          {tab === 'camera' && (
            <>
              <div className="relative rounded-xl overflow-hidden bg-slate-900 min-h-[240px] flex items-center justify-center">
                {cameraActive ? (
                  <>
                    <video ref={videoRef} autoPlay playsInline muted className="w-full h-64 object-cover" />
                    <div className="absolute bottom-3 inset-x-0 flex justify-center gap-3">
                      <Button variant="gold" onClick={captureFrame} disabled={processing}>
                        <Camera size={16} />
                        {processing ? 'Processing…' : pages.length ? `Capture page ${pages.length + 1}` : 'Capture page'}
                      </Button>
                      {pages.length > 0 && (
                        <Button variant="secondary" onClick={stopCamera}>Done</Button>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="p-6 text-center space-y-3">
                    <p className="text-sm text-slate-300">
                      {pages.length ? `${pages.length} page${pages.length > 1 ? 's' : ''} scanned.` : 'Camera preview is stopped.'}
                    </p>
                    <Button variant="gold" onClick={startCamera} disabled={pages.length >= MAX_PAGES}>
                      {pages.length ? <Plus size={16} /> : <Camera size={16} />}
                      {pages.length ? 'Add page' : 'Open Camera'}
                    </Button>
                  </div>
                )}
              </div>

              {pages.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                    <span>Scanned pages ({pages.length}){pages.length > 1 ? ' · attached as one PDF' : ''}</span>
                    <button type="button" className="flex items-center gap-1 text-slate-500 hover:text-roof-600" onClick={() => setPages([])}>
                      <Trash2 size={12} /> Clear
                    </button>
                  </div>
                  <div className="flex gap-2 overflow-x-auto pb-1">
                    {pages.map((p, i) => (
                      <div key={p.id} className="relative shrink-0">
                        <img src={p.processed.dataUrl} alt={`Page ${i + 1}`} className="h-28 w-20 rounded-md border border-slate-200 object-cover bg-slate-100" />
                        <span className="absolute bottom-1 left-1 rounded bg-slate-900/75 px-1 text-[10px] font-semibold text-white">{i + 1}</span>
                        <button type="button" aria-label={`Remove page ${i + 1}`}
                          className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-slate-900/75 text-white hover:bg-roof-600"
                          onClick={() => setPages((cur) => cur.filter((x) => x.id !== p.id))}>
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Scanner Enhancement Filters: applied to every scanned page */}
              <div className="rounded-xl border border-slate-200 p-3 bg-white space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                  <span className="flex items-center gap-1.5"><Sliders size={14} /> Document Scanner Filter</span>
                  {pages.length > 0 && (
                    <span className="font-mono text-slate-500">{formatBytes(pages.reduce((s, p) => s + p.processed.sizeBytes, 0))}</span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    ['original', 'Original'],
                    ['bw', 'Sharp B&W'],
                    ['grayscale', 'Grayscale'],
                    ['enhanced', 'Color Boost'],
                  ].map(([f, label]) => (
                    <button
                      key={f}
                      type="button"
                      disabled={processing}
                      onClick={() => applyFilter(f as DocumentFilter)}
                      className={`py-1.5 text-xs font-medium rounded-lg border text-center transition-colors ${
                        filter === f
                          ? 'border-brand-600 bg-brand-50 text-brand-700 font-semibold'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Right Column: Document Metadata */}
        <div className="space-y-3">
          <Field label="Whose document">
            <Select value={applicant} onChange={(e) => setApplicant(e.target.value)}>
              <option value="applicant">Applicant</option>
              <option value="co_applicant">Co-applicant</option>
            </Select>
          </Field>

          <Field label="Document Category">
            <Select
              value={category}
              onChange={(e) => {
                const cat = e.target.value
                setCategory(cat)
                const c = CATEGORIES.find((x) => x.value === cat)
                if (c && c.subTypes.length > 0) setSubType(c.subTypes[0])
              }}
            >
              {CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>{c.label}</option>
              ))}
            </Select>
          </Field>

          <Field label="Document Type">
            <Select value={subType} onChange={(e) => setSubType(e.target.value)}>
              {currentCategory.subTypes.map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </Select>
          </Field>

          {subType === OTHERS && (
            <Field label="Document name">
              <Input
                placeholder="e.g. Ration card, Salary certificate"
                value={customSubType}
                maxLength={MAX_DOC_NAME}
                onChange={(e) => setCustomSubType(e.target.value)}
              />
            </Field>
          )}

          <Field label="Notes (optional)">
            <Textarea
              rows={3}
              placeholder="e.g. Validated with original; verified by BM"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>

          <div className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600 space-y-1">
            <div className="font-semibold text-slate-700">How it is attached:</div>
            <div>• Scanned pages are joined into one PDF, in page order</div>
            <div>• Each uploaded file is attached as its own document under this type</div>
            <div>• Photos are scaled to ~1800px, keeping stamps, seals and signatures readable</div>
          </div>
        </div>
      </div>

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
        {pendingCount > 0 && (
          <span className="mr-auto text-xs text-slate-500">
            {[pages.length ? `1 scan (${pages.length} page${pages.length > 1 ? 's' : ''})` : '', files.length ? `${files.length} file${files.length > 1 ? 's' : ''}` : '']
              .filter(Boolean).join(' + ')} ready
          </span>
        )}
        <Button variant="secondary" onClick={() => { stopCamera(); onClose() }}>
          Cancel
        </Button>
        <Button disabled={!pendingCount || m.isPending || processing} onClick={() => m.mutate()}>
          {m.isPending ? progress ?? 'Uploading…' : `Attach ${pendingCount > 1 ? `${pendingCount} documents` : 'Document'}`}
        </Button>
      </div>
    </Dialog>
  )
}
