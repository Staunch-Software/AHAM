import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { FileText, Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, EmptyState, ErrorBox, Input, PageTitle, Pager, Select, Skeleton, Table, Td } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { useBranches, useMeta } from '../../services/meta'
import type { Page } from '../../types'

export interface EntryDocRow {
  id: string
  entry_code: string
  entry_date: string
  category_label: string
  cp_subtype_label: string | null
  person_name: string
  phone: string
  branch_name: string | null
  so_name: string | null
  photo_count: number
  document_count: number
}

const PAGE_SIZE = 25

export default function EntryDocuments() {
  const { path } = useAuth()
  const { data: meta } = useMeta()
  const { data: branches } = useBranches()
  const [q, setQ] = useState('')
  const [branchId, setBranchId] = useState('')
  const [category, setCategory] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [page, setPage] = useState(1)

  const params = {
    q: q.trim() || undefined, branch_id: branchId || undefined, category: category || undefined,
    date_from: dateFrom || undefined, date_to: dateTo || undefined, page, page_size: PAGE_SIZE,
  }
  const { data, isLoading, error } = useQuery({
    queryKey: ['entry-documents-list', params],
    queryFn: async () => (await api.get<Page<EntryDocRow>>('/entry-documents', { params })).data,
    placeholderData: keepPreviousData,
  })

  const changed = (set: (v: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setPage(1) }

  return (
    <>
      <PageTitle subtitle="Open an entry to see the customer's details, photos and documents. Only entries from your branch are listed.">
        Entry documents
      </PageTitle>
      <ErrorBox error={error ? errorMessage(error) : null} />

      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block text-xs text-slate-500">
            Name, mobile or Entry ID
            <span className="relative mt-1 block">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
              <Input className="!py-1.5 !pl-8 !text-sm" value={q} onChange={changed(setQ)} placeholder="Search…" />
            </span>
          </label>
          <label className="block text-xs text-slate-500">
            Branch
            <Select aria-label="Branch" className="mt-1 !py-1.5 !text-sm" value={branchId} onChange={changed(setBranchId)}>
              <option value="">All branches</option>
              {branches?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </label>
          <label className="block text-xs text-slate-500">
            Category
            <Select aria-label="Category" className="mt-1 !py-1.5 !text-sm" value={category} onChange={changed(setCategory)}>
              <option value="">All categories</option>
              {meta?.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </Select>
          </label>
          <label className="block text-xs text-slate-500">
            Entry date from
            <Input type="date" className="mt-1 !py-1.5 !text-sm" value={dateFrom} onChange={changed(setDateFrom)} />
          </label>
          <label className="block text-xs text-slate-500">
            Entry date to
            <Input type="date" className="mt-1 !py-1.5 !text-sm" value={dateTo} onChange={changed(setDateTo)} />
          </label>
        </div>
      </Card>

      <Card flush>
        {isLoading ? (
          <div className="space-y-2 p-4">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : !data?.items.length ? (
          <EmptyState icon={<FileText size={20} />} title="No entries match" hint="Try another name, mobile number, category or date." />
        ) : (
          <Table head={['Entry ID', 'Entry date', 'Customer', 'Mobile', 'Category', 'Branch', 'Photos', 'Documents']}>
            {data.items.map((r) => (
              <tr key={r.id}>
                <Td>
                  <Link to={path(`entry-documents/${r.id}`)} className="font-mono text-xs font-semibold text-brand-700 hover:underline">
                    {r.entry_code}
                  </Link>
                </Td>
                <Td className="whitespace-nowrap">{r.entry_date}</Td>
                <Td>{r.person_name}</Td>
                <Td className="whitespace-nowrap font-mono text-xs">{r.phone}</Td>
                <Td>
                  {r.category_label}
                  {r.cp_subtype_label && <div className="text-xs text-slate-500">{r.cp_subtype_label}</div>}
                </Td>
                <Td>{r.branch_name ?? '—'}</Td>
                <Td className="tabular">{r.photo_count}</Td>
                <Td className="tabular">{r.document_count}</Td>
              </tr>
            ))}
          </Table>
        )}
        {data && <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onChange={setPage} />}
      </Card>
    </>
  )
}
