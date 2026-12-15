import { useQuery } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { AttachmentViewer } from '../../components/AttachmentViewer'
import { Card, ErrorBox, KV, Loading, PageTitle } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { DocumentGallery } from './DocumentGallery'

interface EntryDocDetail {
  entry: {
    id: string
    entry_code: string
    entry_date: string
    category_label: string
    cp_subtype_label: string | null
    person_name: string
    phone: string
    purpose: string | null
    description: string | null
    branch_name: string | null
    so_name: string | null
  }
  photos: { photo_id: string; captured_at: string | null; url: string; thumb_url: string }[]
}

export default function EntryDocumentDetail() {
  const { id = '' } = useParams()
  const { path } = useAuth()
  const [viewIndex, setViewIndex] = useState<number | null>(null)
  const { data, isLoading, error } = useQuery({
    queryKey: ['entry-document-detail', id],
    queryFn: async () => (await api.get<EntryDocDetail>(`/entry-documents/${id}`)).data,
    enabled: !!id,
  })

  if (isLoading) return <Loading />
  if (error || !data) return <ErrorBox error={error ? errorMessage(error) : 'Entry not found'} />
  const e = data.entry

  return (
    <>
      <Link to={path('entry-documents')} className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-700 hover:underline">
        <ArrowLeft size={14} aria-hidden="true" /> Back to entry documents
      </Link>
      <PageTitle subtitle={`Entry ${e.entry_code} · ${e.branch_name ?? 'Branch not set'} · Entry date ${e.entry_date}`}>
        {e.person_name}
      </PageTitle>

      <Card title="Customer" className="mb-4">
        <KV items={[
          ['Name', e.person_name],
          ['Mobile', e.phone],
          ['Category', e.cp_subtype_label ? `${e.category_label} · ${e.cp_subtype_label}` : e.category_label],
          ['Sales Officer', e.so_name],
          ['Purpose of visit', e.purpose],
          ['Notes from the meeting', e.description],
        ]} />
      </Card>

      <Card title="Photos" subtitle="Taken by the Sales Officer at the meeting" className="mb-4">
        {data.photos.length === 0 ? (
          <p className="text-sm text-slate-500">No photos for this entry.</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {data.photos.map((p, i) => (
              <button key={p.photo_id} type="button" onClick={() => setViewIndex(i)} aria-label="View photo">
                <img src={p.thumb_url} alt="Evidence photo" className="aspect-[4/3] w-full rounded-lg bg-slate-100 object-cover" />
              </button>
            ))}
          </div>
        )}
      </Card>
      {viewIndex !== null && (
        <AttachmentViewer
          items={data.photos.map((p, i) => ({ url: p.url, title: `Evidence photo ${i + 1}`, mimeType: 'image/jpeg' }))}
          index={viewIndex}
          onIndexChange={setViewIndex}
          onClose={() => setViewIndex(null)}
        />
      )}

      <DocumentGallery entryId={e.id} entryCode={e.entry_code} readOnly />
    </>
  )
}
