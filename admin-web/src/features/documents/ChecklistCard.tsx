import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Circle, Upload } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button, Card, ErrorBox, Field, Input, Select, Toggle } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { DocumentAttachModal, type AttachPreset } from './DocumentAttachModal'

export interface Checklist {
  loan_type: string | null; loan_type_set: string | null; income: string | null; income_set: string | null
  has_co_applicant: boolean
  imd: { amount: number | null; recorded_amount: number | null; paid_on: string | null; receipt_no: string | null }
  items: { key: string; label: string; applicant: 'applicant' | 'co_applicant'; done: boolean; payment: boolean; category: string | null; types: string[] }[]
  done: number; total: number; complete: boolean; missing: string[]; logged_in_incomplete: boolean
  loan_types: string[]; incomes: string[]
}

export const useChecklist = (entryId: string, enabled: boolean) => useQuery({
  queryKey: ['checklist', entryId], enabled,
  queryFn: async () => (await api.get<Checklist>(`/entries/${entryId}/checklist`)).data,
})

/** The loan checklist of an entry: what is collected, what is missing. The branch manager's login waits for all of it. */
export function ChecklistCard({ entryId, entryCode }: { entryId: string; entryCode: string }) {
  const qc = useQueryClient()
  const { can } = useAuth()
  const canView = can('documents.view')
  const canManage = can('documents.manage')
  const { data } = useChecklist(entryId, canView)
  const [attach, setAttach] = useState<AttachPreset | null>(null)
  const [imd, setImd] = useState({ paid_on: '', receipt_no: '' })
  useEffect(() => { if (data) setImd({ paid_on: data.imd.paid_on ?? '', receipt_no: data.imd.receipt_no ?? '' }) }, [data])

  const save = useMutation({
    mutationFn: async (patch: Record<string, unknown>) => (await api.put<Checklist>(`/entries/${entryId}/checklist`, {
      loan_type: data!.loan_type_set, income: data!.income_set, has_co_applicant: data!.has_co_applicant,
      imd_paid_on: data!.imd.paid_on, imd_receipt_no: data!.imd.receipt_no, ...patch,
    })).data,
    onSuccess: (d) => qc.setQueryData(['checklist', entryId], d),
  })
  if (!canView || !data) return null

  return (
    <Card title="Loan checklist" subtitle={data.complete ? 'Everything is collected.' : `${data.done} of ${data.total} collected. The loan cannot be marked logged in until all are.`}>
      <ErrorBox error={save.error ? errorMessage(save.error) : null} />
      {data.logged_in_incomplete && <p role="alert" className="mb-3 rounded-lg bg-gold-50 px-3 py-2 text-sm text-slate-700">Logged in, documents missing: {data.missing.join(', ')}.</p>}
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label="Loan type">
          <Select aria-label="Loan type" disabled={!canManage || save.isPending} value={data.loan_type ?? ''} onChange={(e) => save.mutate({ loan_type: e.target.value || null })}>
            <option value="">Choose…</option>
            {data.loan_types.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="Income type">
          <Select aria-label="Income type" disabled={!canManage || save.isPending} value={data.income ?? ''} onChange={(e) => save.mutate({ income: e.target.value || null })}>
            <option value="">Choose…</option>
            {data.incomes.map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
        </Field>
        <div className="flex items-end pb-2">
          <Toggle label="Has a co-applicant" disabled={!canManage || save.isPending} checked={data.has_co_applicant} onChange={(v) => save.mutate({ has_co_applicant: v })} />
        </div>
      </div>
      <ul className="divide-y divide-slate-100">
        {data.items.map((x) => (
          <li key={`${x.key}-${x.applicant}`} className="flex flex-wrap items-center gap-2 py-2 text-sm">
            {x.done ? <CheckCircle2 size={16} className="text-emerald-600" aria-label="Collected" /> : <Circle size={16} className="text-slate-300" aria-label="Missing" />}
            <span className="min-w-0 flex-1">{x.label}{x.payment && data.imd.amount != null && ` · ₹${data.imd.amount.toLocaleString('en-IN')}`}
              {x.types.length > 1 && <span className="block text-xs text-slate-500">Any one of: {x.types.join(', ')}</span>}
            </span>
            {x.payment && canManage && (
              <span className="flex flex-wrap items-center gap-2">
                <Input type="date" aria-label="IMD date paid" className="!w-auto" value={imd.paid_on} onChange={(e) => setImd({ ...imd, paid_on: e.target.value })} />
                <Input aria-label="IMD receipt number" placeholder="Receipt no." className="!w-36" maxLength={50} value={imd.receipt_no} onChange={(e) => setImd({ ...imd, receipt_no: e.target.value })} />
                <Button small variant="secondary" disabled={!imd.paid_on !== !imd.receipt_no.trim() || save.isPending}
                  onClick={() => save.mutate({ imd_paid_on: imd.paid_on || null, imd_receipt_no: imd.receipt_no.trim() || null })}>Save IMD</Button>
              </span>
            )}
            {!x.payment && canManage && (
              <Button small variant="secondary" onClick={() => setAttach({ category: x.category!, subType: x.types[0]!, applicant: x.applicant })}>
                <Upload size={14} aria-hidden="true" />{x.done ? 'Add more' : 'Scan / upload'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {attach && <DocumentAttachModal entryId={entryId} entryCode={entryCode} preset={attach} onClose={() => setAttach(null)} />}
    </Card>
  )
}
