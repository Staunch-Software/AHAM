import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Card, cx, EmptyState, ErrorBox, PageTitle, Segmented, Skeleton, StatCard, Table, Td } from '../../components/ui'
import { api, errorMessage } from '../../services/api'
import { useAuth } from '../../services/auth'
import { fmtServer } from '../../services/format'

interface Day { day: string; off: boolean; state: string; attendance: string | null; entries: number; lead_prospect: number; entry_target: number; lead_target: number; met_target: boolean; met_lead_target: boolean; first_entry_at: string | null; last_entry_at: string | null }
interface Entry { id: string; entry_code: string; person_name: string; category_label: string; current_status: string; submitted_at_device: string; place_name: string | null }
interface Data {
  officer: { emp_code: string; name: string; designation: string | null; branch: string | null; region: string | null; spoke: string | null; joining_date: string | null }
  totals: { entries: number; lead_prospect: number; validated: number; logged_in: number; sankalp_success: number; awaiting_call: number; open_actions: number }
  targets: { working_days: number; met_days: number; met_lead_days: number }
  recording: { recorded: number; declined: number; missing: number; poor: number; failed: number; phone_problems: string[]; phone_reported_at: string | null; app_version: string | null } | null
  days: Day[]; entries: Entry[]
}

const RANGES = [{ value: '1', label: 'Today' }, { value: '7', label: '7 days' }, { value: '31', label: '31 days' }] as const
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10) }
const dayName = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
const time = (t: string | null) => (t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—')
const STATE: Record<string, string> = { present: 'Present', absent: 'Absent', 'N/A': 'Not joined yet', 'no attendance': 'Not marked', left: 'Left' }
const Fact = ({ label, value, bad }: { label: string; value: string | number; bad?: boolean }) => (
  <div className="flex justify-between gap-3 border-b border-slate-100 py-2 text-sm last:border-0">
    <dt className="text-slate-500">{label}</dt><dd className={cx('tabular text-right font-semibold', bad ? 'text-roof-600' : 'text-brand-900')}>{value}</dd>
  </div>
)

/** One Sales Officer: how the days went against the targets, what became of the entries, recordings and phone. */
export default function OfficerProgress() {
  const { id } = useParams()
  const { path } = useAuth()
  const navigate = useNavigate()
  const [range, setRange] = useState<'1' | '7' | '31'>('7')
  const { data, isLoading, error } = useQuery({
    queryKey: ['officer-progress', id, range],
    queryFn: async () => (await api.get<Data>(`/team/${id}/progress`, { params: { date_from: daysAgo(Number(range) - 1), date_to: daysAgo(0) } })).data,
    placeholderData: keepPreviousData,
  })
  const o = data?.officer
  const rec = data?.recording
  return (
    <>
      <button type="button" onClick={() => navigate(-1)} className="mb-2 inline-flex items-center gap-1 self-start text-sm font-medium text-brand-700 hover:underline">
        <ArrowLeft size={15} aria-hidden="true" /> Back
      </button>
      <PageTitle subtitle={o && [o.emp_code, o.designation, o.branch, o.region, o.spoke, o.joining_date && `joined ${o.joining_date}`].filter(Boolean).join(' · ')}>
        {o?.name ?? 'Sales Officer'}
      </PageTitle>
      <div className="mb-4"><Segmented label="Period" value={range} onChange={setRange} options={[...RANGES]} /></div>
      <ErrorBox error={error ? errorMessage(error) : null} />
      {isLoading && <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>}
      {data && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4 shrink-0">
            <StatCard label="Entries" value={data.totals.entries} tone="gold" testId="progress-entries" hint={`${data.totals.lead_prospect} Lead / Prospect`} />
            <StatCard label="Target met" value={`${data.targets.met_days} / ${data.targets.working_days}`} hint={`working days · Lead target met on ${data.targets.met_lead_days}`} />
            <StatCard label="Customers validated" value={data.totals.validated} tone="green" hint={`${data.totals.awaiting_call} awaiting first call`} />
            <StatCard label="Logged in" value={data.totals.logged_in} tone="blue" hint={`${data.totals.sankalp_success} Sankalp success · ${data.totals.open_actions} open actions`} />
          </div>
          <div className="mb-4 space-y-4 shrink-0">
            <Card flush className="overflow-hidden">
              <Table head={['Day', 'Attendance', 'Entries', 'Lead / Prospect', 'First entry', 'Last entry']} exportName={`Progress ${o?.emp_code}`} maxHeight="max-h-72">
                {data.days.map((d) => (
                  <tr key={d.day} className={d.off ? 'text-slate-400' : undefined}>
                    <Td>{dayName(d.day)}{d.off && ' (off)'}</Td>
                    <Td>{d.off && !d.entries ? '—' : d.attendance ?? STATE[d.state] ?? d.state}</Td>
                    <Td className={cx('tabular font-semibold', !d.off && (d.met_target ? 'text-emerald-700' : 'text-roof-600'))}>{d.entries} / {d.entry_target}</Td>
                    <Td className="tabular">{d.lead_prospect} / {d.lead_target}</Td>
                    <Td>{time(d.first_entry_at)}</Td><Td>{time(d.last_entry_at)}</Td>
                  </tr>
                ))}
              </Table>
            </Card>
            <Card title="Recordings and phone">
              {rec && (
                <dl className="grid gap-x-8 sm:grid-cols-2">
                  <Fact label="Entries with a recording" value={rec.recorded} />
                  <Fact label="No recording" value={rec.missing} bad={rec.missing > 0} />
                  <Fact label="Customer declined" value={rec.declined} />
                  <Fact label="Poor or no voice" value={rec.poor} bad={rec.poor > 0} />
                  <Fact label="Not transcribed" value={rec.failed} bad={rec.failed > 0} />
                  <Fact label="Phone" value={rec.phone_reported_at === null ? 'Not reported' : rec.phone_problems.join(', ') || 'OK'} bad={rec.phone_problems.length > 0} />
                  {rec.phone_reported_at && <Fact label="Last heard from app" value={`${fmtServer(rec.phone_reported_at)} (v${rec.app_version})`} />}
                </dl>
              )}
            </Card>
          </div>
          <Card title="Latest entries" subtitle="Up to 20 in this period" flush className="overflow-hidden"
            actions={<Link className="text-sm font-medium text-brand-700 hover:underline" to={`${path('entries')}?q=${encodeURIComponent(o!.emp_code)}`}>All entries</Link>}>
            {data.entries.length === 0 ? <EmptyState icon={<CalendarDays size={20} />} title="No entries in this period." />
              : (
                <Table head={['Person met', 'Category', 'Status', 'Time', 'Place']} maxHeight="max-h-96">
                  {data.entries.map((e) => (
                    <tr key={e.id}>
                      <Td><Link className="font-medium text-brand-800 hover:underline" to={path(`entries/${e.id}`)}>{e.person_name}</Link><div className="text-xs text-slate-500">{e.entry_code}</div></Td>
                      <Td>{e.category_label}</Td><Td>{e.current_status}</Td><Td>{fmtServer(e.submitted_at_device)}</Td><Td>{e.place_name ?? '—'}</Td>
                    </tr>
                  ))}
                </Table>
              )}
          </Card>
        </>
      )}
    </>
  )
}
