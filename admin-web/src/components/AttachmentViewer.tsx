import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { useCallback, useEffect } from 'react'

export interface ViewerItem {
  /** URL to display inline. */
  url: string
  title: string
  /** e.g. application/pdf, image/jpeg. Defaults to image when missing. */
  mimeType?: string
  /** Optional download link. */
  downloadUrl?: string
  subtitle?: string
}

interface Props {
  items: ViewerItem[]
  index: number
  onIndexChange: (i: number) => void
  onClose: () => void
}

/** Pop-up viewer for attachments with previous / next arrows (also ← → keys, Esc to close). */
export function AttachmentViewer({ items, index, onIndexChange, onClose }: Props) {
  const item = items[index]
  const hasPrev = index > 0
  const hasNext = index < items.length - 1

  const prev = useCallback(() => { if (hasPrev) onIndexChange(index - 1) }, [hasPrev, index, onIndexChange])
  const next = useCallback(() => { if (hasNext) onIndexChange(index + 1) }, [hasNext, index, onIndexChange])

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose()
      else if (ev.key === 'ArrowLeft') prev()
      else if (ev.key === 'ArrowRight') next()
    }
    window.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [onClose, prev, next])

  if (!item) return null
  const isPdf = (item.mimeType ?? '').includes('pdf')
  const isImage = !item.mimeType || item.mimeType.startsWith('image/')

  const navBtn = 'absolute top-1/2 z-10 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-lg hover:bg-white disabled:cursor-not-allowed disabled:opacity-30'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Viewing ${item.title}`}
      onClick={onClose}
    >
      <div
        className="relative flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-800" title={item.title}>{item.title}</p>
            <p className="text-xs text-slate-500">
              {index + 1} of {items.length}{item.subtitle ? ` · ${item.subtitle}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-1">
            {item.downloadUrl && (
              <a
                href={item.downloadUrl}
                download={item.title}
                className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                title="Download"
              >
                <Download size={18} aria-hidden="true" />
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              aria-label="Close"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="relative flex min-h-0 flex-1 items-center justify-center bg-slate-100">
          {items.length > 1 && (
            <>
              <button type="button" className={`${navBtn} left-3`} onClick={prev} disabled={!hasPrev} aria-label="Previous attachment">
                <ChevronLeft size={24} aria-hidden="true" />
              </button>
              <button type="button" className={`${navBtn} right-3`} onClick={next} disabled={!hasNext} aria-label="Next attachment">
                <ChevronRight size={24} aria-hidden="true" />
              </button>
            </>
          )}
          {isPdf ? (
            <iframe key={item.url} src={item.url} title={item.title} className="h-full w-full border-0 bg-white" />
          ) : isImage ? (
            <img key={item.url} src={item.url} alt={item.title} className="max-h-full max-w-full object-contain" />
          ) : (
            <p className="text-sm text-slate-600">
              This file type can’t be previewed. Use the download button above.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
