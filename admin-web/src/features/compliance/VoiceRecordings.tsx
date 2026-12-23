import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Mic, Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Card, cx, EmptyState, ErrorBox, Input, PageTitle, Segmented, Select, Skeleton, StatCard, Table, Td } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { useBranches, useRegions } from '../../services/meta'

interface Counts { entries: number; recorded: number; declined: number; missing: number; poor: number; failed: number }
interface Row extends Counts { so_user_id: string; emp_code: string; name: string; designation: string | null; branch: string | null; region: string | null; phone_reported_at: string | null; app_version: string | null; phone_problems: string[] }
interface Data { summary: Counts & { sos: number; phone_problems: number }; items: Row[] }

const isoToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
const when = (iso: string) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const Count = ({ n }: { n: number }) => <Td className={cx('tabular font-semibold', n ? 'text-roof-600' : 'text-slate-400')}>{n}</Td>

/** Which Sales Officers have entries without a voice recording, poor or failed ones, or a phone with something off. */
export default function VoiceRecordings() {
  const { path } = useAuth()
  const { data: branches } = useBranches()
  const { data: regions } = useRegions()
  const [from, setFrom] = useState(isoToday())
  const [to, setTo] = useState(isoToday())
  const [branch, setBranch] = useState('')
  const [region, setRegion] = useState('')
  const [q, setQ] = useState('')
  const [state, setState] = useState<'attention' | 'all'>('attention')
  const { data, isLoading, error } = useQuery({
    queryKey: ['recording-report', from, to, branch, region, q, state],
    queryFn: async () => (await api.get<Data>('/compliance/recordings', { params: { date_from: from, date_to: to, state, branch_id: branch || undefined, region_id: region || undefined, q: q.trim() || undefined } })).data,
    placeholderData: keepPreviousData,
  })
  const s = data?.summary
  const shownBranches = branches?.filter((b) => !region || b.region_id === region)
  return (
    <>
      <PageTitle subtitle="Entries counted on the chosen days (up to 31). The phone's state is what the app last reported, not a history.">
        Voice recordings
      </PageTitle>

      <div className="mb-4 flex flex-wrap items-center gap-2.5 rounded-2xl border border-slate-200/80 bg-white p-2.5 shadow-card sm:p-3.5 shrink-0">
        <label className="relative min-w-[160px] flex-1">
          <span className="sr-only">Search</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <Input className="pl-9" aria-label="Search Sales Officer" placeholder="Name or Emp ID" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <Segmented label="Show" value={state} onChange={setState} options={[{ value: 'attention', label: 'Needs attention' }, { value: 'all', label: 'Everyone' }]} />
        {(regions?.length ?? 0) > 1 && (
          <div className="w-36 shrink-0 sm:w-44">
            <Select aria-label="Region" value={region} onChange={(e) => { setRegion(e.target.value); setBranch('') }}>
              <option value="">All regions</option>
              {regions?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
          </div>
        )}
        <div className="w-40 shrink-0 sm:w-52">
          <Select aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">All my branches</option>
            {shownBranches?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </div>
        <div className="w-36 shrink-0 sm:w-40"><Input type="date" aria-label="From" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-36 shrink-0 sm:w-40"><Input type="date" aria-label="To" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></div>
      </div>

      <ErrorBox error={error ? errorMessage(error) : null} />
      {s && (
        <div className="mb-4 grid gap-3 sm:mb-5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4 shrink-0">
          <StatCard label="Entries" value={s.entries} tone="gold" hint={`${s.recorded} recorded · ${s.declined} customer declined`} />
          <StatCard label="No recording" value={s.missing} testId="kpi-missing" hint="Customer did not decline" />
          <StatCard label="Poor or failed" value={s.poor + s.failed} tone="blue" hint={`${s.poor} low or no voice · ${s.failed} not transcribed`} />
          <StatCard label="Phones with a problem" value={s.phone_problems} tone="green" hint={`of ${s.sos} Sales Officers`} />
        </div>
      )}
      <Card flush className="overflow-hidden">
        {isLoading || !data ? <div className="space-y-2 p-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
          : data.items.length === 0 ? <EmptyState icon={<Mic size={20} />} title={state === 'attention' ? 'Nothing needs attention for these days.' : 'No Sales Officers in your scope.'} />
            : (
              <Table head={['Sales Officer', 'Branch', 'Entries', 'No recording', 'Declined', 'Poor voice', 'Failed', 'Phone']}
                exportName="Voice recordings" maxHeight="max-h-[min(420px,55vh)]">
                {data.items.map((r) => (
                  <tr key={r.so_user_id}>
                    <Td><Link className="font-medium text-brand-800 hover:underline" to={path(`team/${r.so_user_id}`)}>{r.name}</Link><div className="text-xs text-slate-500">{r.emp_code}{r.designation && ` · ${r.designation}`}</div></Td>
                    <Td>{r.branch ?? '—'}{r.region && <div className="text-xs text-slate-500">{r.region}</div>}</Td>
                    <Td className="tabular font-semibold">{r.entries}</Td>
                    <Count n={r.missing} />
                    <Td className="tabular">{r.declined}</Td>
                    <Count n={r.poor} />
                    <Count n={r.failed} />
                    <Td>
                      {r.phone_reported_at === null ? <span className="text-slate-400">Not reported (older app)</span>
                        : <>
                          {r.phone_problems.length ? <span className="font-medium text-roof-600">{r.phone_problems.join(', ')}</span> : <span className="text-emerald-700">OK</span>}
                          <div className="text-xs text-slate-500">{when(r.phone_reported_at)}{r.app_version && ` · v${r.app_version}`}</div>
                        </>}
                    </Td>
                  </tr>
                ))}
              </Table>
            )}
      </Card>
    </>
  )
}
