import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Card, Dialog, EmptyState, ErrorBox, Field, Input, PageTitle, Pager, Select, Table, Td } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { fmtServer } from '../../services/format'
import type { Page, RepeatOf } from '../../types'

interface Request {
  id: string; status: 'requested' | 'accepted' | 'rejected'; person_name: string; phone: string; category_label: string
  purpose: string | null; description: string; submitted_at_device: string; so_name: string; so_employee_code: string
  branch_name: string | null; request_note: string | null; requested_at: string; decision_note: string | null
  decided_at: string | null; existing: RepeatOf; entry_id: string | null; entry_code: string | null
}

function Decide({ request, accept, onClose }: { request: Request; accept: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => api.post(`/duplicate-requests/${request.id}/${accept ? 'accept' : 'reject'}`, { note: note || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['duplicate-requests'] }); qc.invalidateQueries({ queryKey: ['entries'] }); onClose() },
  })
  return (
    <Dialog title={accept ? 'Accept this entry?' : 'Reject this entry?'} onClose={onClose}>
      <p className="mb-4 text-sm text-slate-600">
        {request.person_name}, mobile {request.phone}, from {request.so_name}. {accept
          ? 'It is saved as a new entry with the date and time the Sales Officer made it, linked to the earlier entry.'
          : 'It is not saved. The Sales Officer sees that it was rejected, with your note.'}
      </p>
      <ErrorBox error={m.error ? errorMessage(m.error) : null} />
      <Field label={accept ? 'Note (optional)' : 'Why it is rejected (optional)'}><Input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} /></Field>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant={accept ? 'primary' : 'danger'} disabled={m.isPending} onClick={() => m.mutate()}>{accept ? 'Accept' : 'Reject'}</Button>
      </div>
    </Dialog>
  )
}

/** Entries refused for a repeated mobile number, which the Sales Officer asked the admin to accept. */
export default function DuplicateRequests() {
  const { path } = useAuth()
  const [status, setStatus] = useState<Request['status']>('requested')
  const [page, setPage] = useState(1)
  const [deciding, setDeciding] = useState<{ request: Request; accept: boolean } | null>(null)
  const { data, error } = useQuery({
    queryKey: ['duplicate-requests', status, page], refetchInterval: 30_000,
    queryFn: async () => (await api.get<Page<Request>>('/duplicate-requests', { params: { status, page, page_size: 25 } })).data,
  })
  const entry = (id: string, code: string) => <Link className="font-mono text-xs font-semibold text-brand-700 hover:underline" to={path(`entries/${id}`)}>{code}</Link>
  return (
    <>
      <PageTitle subtitle="A Sales Officer asks you to accept an entry whose mobile number was entered too recently.">Repeat number requests</PageTitle>
      <ErrorBox error={error ? errorMessage(error) : null} />
      <div className="mb-3 max-w-xs">
        <Select aria-label="Show" value={status} onChange={(e) => { setStatus(e.target.value as Request['status']); setPage(1) }}>
          <option value="requested">Waiting for your decision</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option>
        </Select>
      </div>
      <Card flush>
        {!data?.items.length ? <EmptyState icon={<Copy size={20} />} title="No requests here." /> : (
          <Table head={['Person met and why they ask', 'Sales Officer and time', 'Earlier entry with this number', ...(status === 'requested' ? [] : ['Decision'])]}>
            {data.items.map((r) => (
              <tr key={r.id}>
                <Td><div className="font-medium text-slate-900">{r.person_name}</div><div className="tabular text-xs text-slate-500">Mobile: {r.phone}</div><div className="text-xs text-slate-500">{r.category_label} · {r.description}</div>{r.request_note && <div className="mt-1 text-xs font-medium text-gold-800">Why: {r.request_note}</div>}
                  {r.status === 'requested' && (
                    <div className="mt-2 flex gap-2">
                      <Button small onClick={() => setDeciding({ request: r, accept: true })}>Accept</Button>
                      <Button small variant="danger" onClick={() => setDeciding({ request: r, accept: false })}>Reject</Button>
                    </div>
                  )}</Td>
                <Td>{r.so_name}<div className="text-xs text-slate-500">{r.so_employee_code} · {r.branch_name}</div><div className="text-xs text-slate-500">{fmtServer(r.submitted_at_device)}</div></Td>
                <Td>{entry(r.existing.id, r.existing.entry_code)}<div className="text-xs text-slate-500">{r.existing.so_name} · {r.existing.entry_date}</div><div className="text-xs text-slate-700">{r.existing.status}</div></Td>
                {status !== 'requested' && <Td><div className="text-xs">{r.entry_id && entry(r.entry_id, r.entry_code!)}<div className="text-slate-500">{r.decided_at && fmtServer(r.decided_at)}{r.decision_note && ` · ${r.decision_note}`}</div></div></Td>}
              </tr>
            ))}
          </Table>
        )}
        {!!data?.items.length && <Pager page={page} pageSize={25} total={data.total} onChange={setPage} />}
      </Card>
      {deciding && <Decide {...deciding} onClose={() => setDeciding(null)} />}
    </>
  )
}
