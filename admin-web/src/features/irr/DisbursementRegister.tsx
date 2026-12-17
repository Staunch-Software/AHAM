import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Download, FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { Button, Card, cx, ErrorBox, ExportBar, Input, PageTitle, Select, Table, Td } from '../../components/ui'
import { api, download, errorMessage } from '../../services/api'
import { tableCells } from '../../services/exporting'
import { ERROR_HEADER, errorCells, ExportButtons, fmtDay, fmtIrr, fmtNum, RowError, RowErrors } from './shared'

interface Summary { rows: number; skipped?: number; new: number; replaced: number; excluded: number; exceptions: number; errors: number; no_account?: number }
interface Result { dry_run: boolean; summary: Summary; errors: RowError[]; columns: Record<string, string>; notes?: string[]; batch_id?: string }
interface Batch { id: string; filename: string; uploaded_by: string; created_at: string; rows_total: number; rows_error: number; summary: Summary | null; errors: RowError[] }
interface ReconRow { label: string; code?: string; region?: string; rows: number; included: number; excluded: number; exceptions: number; amount: number; average_tenure: number | null; irr: number | null }
type MonthRow = ReconRow & { tenure: number; denominator: number; weighted_roi: number }
interface Recon { from: string; to: string; decimals: number; branches: ReconRow[]; regions: ReconRow[]; total: ReconRow; months: MonthRow[]; year: MonthRow; checks: { name: string; ok: boolean; detail: string }[] }

const SUMMARY: [keyof Summary, string][] = [
  ['rows', 'Rows in the file'], ['skipped', 'Not counted as disbursements (insurance, GST, fees …)'],
  ['new', 'New disbursements'], ['replaced', 'Replaced (uploaded before)'],
  ['excluded', 'Excluded (cancelled / reversed)'], ['exceptions', 'Exceptions (tenure or ROI missing, zero or negative)'], ['errors', 'Rows with errors (not saved)'],
  ['no_account', 'Saved without a loan account'],
]
const firstOfMonth = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1, 12).toISOString().slice(0, 10) }
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)

function UploadCard() {
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const send = useMutation({
    mutationFn: async (dry: boolean) => {
      const fd = new FormData()
      fd.append('file', file!)
      fd.append('dry_run', String(dry))
      return (await api.post<Result>('/irr/disbursements', fd)).data
    },
    onMutate: () => setResult(null),
    onSuccess: (r) => { setResult(r); if (!r.dry_run) qc.invalidateQueries({ queryKey: ['irr'] }) },
  })
  const tooLarge = (send.error as { response?: { status?: number } } | null)?.response?.status === 413
  return (
    <Card title="Upload the Disbursement Register" subtitle="Aham's Disbursement Register export as it is (CSV or Excel, first sheet, headings in row 1). Columns read: LOAN CODE, Disbursement Sr. no., Disbursement / Reversal Date, Scheme GROUP Name, Branch Name, Disbursement / Reversal Amount, Loan Period (months), Interest Rate (%), Txn DESC and BORNAME (optional); the other columns are ignored. Only the transactions listed under IRR settings count as disbursements (DISBURSEMENT TXN and EFT DISBURSEMENT unless changed); a reversal excludes the disbursement with the same loan code and amount. A row uploaded again replaces the earlier copy."
      actions={<div className="flex gap-1">
        <Button variant="ghost" small onClick={() => download('/irr/disbursements/template', { format: 'csv' }, 'disbursement_register_template.csv')}><Download size={14} aria-hidden="true" />Template (CSV)</Button>
        <Button variant="ghost" small onClick={() => download('/irr/disbursements/template', { format: 'xlsx' }, 'disbursement_register_template.xlsx')}><Download size={14} aria-hidden="true" />Template (Excel)</Button>
      </div>}>
      <div className="flex flex-wrap items-center gap-3">
        <input ref={input} type="file" accept=".csv,.xlsx" className="sr-only" aria-label="Disbursement register file" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setResult(null); send.reset() }} />
        <Button variant="secondary" onClick={() => input.current?.click()}><FileSpreadsheet size={16} aria-hidden="true" />{file ? file.name : 'Choose .csv or .xlsx'}</Button>
        <div className="ml-auto flex gap-2">
          <Button variant="secondary" disabled={!file || send.isPending} onClick={() => send.mutate(true)}>Check first</Button>
          <Button disabled={!file || send.isPending} onClick={() => send.mutate(false)}><Upload size={16} aria-hidden="true" />Upload</Button>
        </div>
      </div>
      <div className="mt-4"><ErrorBox error={send.error ? (tooLarge ? 'The file is too large to upload. Split it into smaller files (for example one per month) and upload each.' : errorMessage(send.error)) : null} /></div>
      {result && (
        <div className={cx('rounded-xl p-4 text-sm', result.dry_run ? 'bg-brand-50' : 'bg-emerald-50')} role="status">
          <p className="font-semibold text-brand-900">{result.dry_run ? 'Check only: nothing was saved.' : 'Uploaded.'}</p>
          <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-3">
            {SUMMARY.map(([k, label]) => (
              <div key={k} className="flex justify-between gap-3"><dt className="text-slate-600">{label}</dt><dd className={cx('tabular font-semibold', k === 'errors' && result.summary.errors > 0 ? 'text-roof-700' : 'text-slate-900')}>{result.summary[k] ?? 0}</dd></div>
            ))}
          </dl>
          <p className="mt-2 text-xs text-slate-500">Columns read: {Object.entries(result.columns).map(([want, got]) => (want === got ? want : `${want} ← “${got}”`)).join(' · ')}</p>
          {!!result.notes?.length && (
            <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-slate-600" aria-label="How the file was read">
              {result.notes.map((n) => <li key={n}>{n}</li>)}
            </ul>
          )}
          <RowErrors errors={result.errors} />
        </div>
      )}
    </Card>
  )
}

const HISTORY_HEAD = ['When', 'File', 'By', 'Rows', 'New', 'Replaced', 'Excluded', 'Exceptions', 'Rows with errors']

function History() {
  const history = useQuery({ queryKey: ['irr', 'uploads'], queryFn: async () => (await api.get<Batch[]>('/irr/uploads')).data })
  const historyTableRef = useRef<HTMLTableElement>(null)
  return (
    <Card title="Upload history" className="mt-6" flush
      actions={!!history.data?.length && (
        <ExportBar compact name="IRR upload history" header={HISTORY_HEAD} rows={() => tableCells(historyTableRef.current!, [...HISTORY_HEAD.map(() => true), false])} />
      )}>
      <Table head={[...HISTORY_HEAD, '']} maxHeight="max-h-[min(340px,40vh)]" tableRef={historyTableRef}>
        {history.data?.map((b) => (
          <tr key={b.id}>
            <Td className="whitespace-nowrap">{new Date(b.created_at).toLocaleString()}</Td>
            <Td className="max-w-[220px] truncate">{b.filename}</Td>
            <Td>{b.uploaded_by}</Td>
            <Td className="tabular">{b.rows_total}</Td>
            <Td className="tabular">{b.summary?.new ?? '–'}</Td>
            <Td className="tabular">{b.summary?.replaced ?? '–'}</Td>
            <Td className="tabular">{b.summary?.excluded ?? '–'}</Td>
            <Td className="tabular">{b.summary?.exceptions ?? '–'}</Td>
            <Td className={cx('tabular', b.rows_error > 0 && 'font-semibold text-roof-600')}>{b.rows_error}</Td>
            <Td>{b.errors.length > 0 && (
              <ExportBar name={`Problems in ${b.filename}`} header={ERROR_HEADER} rows={() => errorCells(b.errors)} className="justify-start px-0 py-0" />
            )}</Td>
          </tr>
        ))}
        {history.data?.length === 0 && <tr><Td className="text-slate-500">No uploads yet.</Td></tr>}
      </Table>
    </Card>
  )
}

function Reconciliation() {
  const [range, setRange] = useState({ from: firstOfMonth(), to: today() })
  const [product, setProduct] = useState<'HL' | 'NHL'>('HL')  // HL and NHL are never added together
  const params = { date_from: range.from, date_to: range.to, product }
  const { data, error } = useQuery({
    queryKey: ['irr', 'reconciliation', params], enabled: !!range.from && !!range.to,
    queryFn: async () => (await api.get<Recon>('/irr/reconciliation', { params })).data,
  })
  const line = (r: ReconRow, strong = false) => (
    <>
      <Td className="tabular text-right">{r.rows}</Td><Td className="tabular text-right">{r.included}</Td><Td className="tabular text-right">{r.excluded}</Td>
      <Td className={cx('tabular text-right', r.exceptions > 0 && 'text-amber-700')}>{r.exceptions}</Td>
      <Td className="tabular text-right">{fmtNum(r.amount)}</Td><Td className="tabular text-right">{fmtNum(r.average_tenure)}</Td>
      <Td className={cx('tabular text-right', strong && 'font-semibold')}>{fmtIrr(r.irr, data?.decimals)}</Td>
    </>
  )
  return (
    <Card title="Reconciliation" className="mt-6" flush
      subtitle="What was uploaded for the period and what the IRR uses, for one product (HL and NHL are never added together). Branch, region and company totals are each worked out from the disbursements, so they must agree."
      actions={<ExportButtons url="/irr/reconciliation" params={params} name={`irr_reconciliation_${range.from}_${range.to}`} />}>
      <div className="flex flex-wrap items-end gap-3 px-5 pb-4">
        <label className="text-xs text-slate-500">Disbursed from<Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
        <label className="text-xs text-slate-500">to<Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
        <label className="text-xs text-slate-500">Product<Select value={product} onChange={(e) => setProduct(e.target.value as 'HL' | 'NHL')}><option value="HL">HL</option><option value="NHL">NHL</option></Select></label>
        {data?.checks.map((c) => (
          <span key={c.name} className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', c.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-roof-50 text-roof-700')}>
            {c.ok ? <CheckCircle2 size={14} aria-hidden="true" /> : <TriangleAlert size={14} aria-hidden="true" />}{c.name}: {c.detail}
          </span>
        ))}
      </div>
      <div className="px-5"><ErrorBox error={error ? errorMessage(error) : null} /></div>
      {data && (
<Table head={['Branch / region', 'Rows uploaded', 'Included', 'Excluded', 'Exceptions', 'Included amount (₹)', 'Average tenure (months)', 'Weighted average IRR (%)']} maxHeight="max-h-[min(440px,50vh)]">
          {data.branches.map((r) => <tr key={`b-${r.label}`}><Td>{r.label} <span className="text-xs text-slate-500">{r.code} · {r.region}</span></Td>{line(r)}</tr>)}
          {data.regions.map((r) => <tr key={`r-${r.label}`} className="bg-slate-50/60"><Td className="font-medium">Region: {r.label}</Td>{line(r)}</tr>)}
          <tr className="bg-slate-50"><Td className="font-semibold text-brand-900">{data.total.label}</Td>{line(data.total, true)}</tr>
        </Table>
      )}
      {data && <p className="px-5 py-3 text-xs text-slate-500">{fmtDay(data.from)} to {fmtDay(data.to)}. Rows with errors are never saved, so they are not counted here; see the upload history.</p>}
      {data && data.months.length > 0 && (
        <div className="border-t border-slate-100 pt-3">
          <p className="px-5 text-sm font-semibold text-brand-900">Year to date, month by month</p>
          <p className="px-5 pb-2 text-xs text-slate-500">The year's rows, amount, tenures and numerator (Σ Transaction IRR = amount × tenure × ROI) must equal the sum of the months. The denominator is the amount × the average tenure of the whole period, so the year's denominator is not the sum of the months', and the year's IRR is not an average of the months'.</p>
          <Table head={['Month', 'Included rows', 'Included amount (₹)', 'Average tenure (months)', 'Denominator: Σ amount × average tenure', 'Numerator: Σ Transaction IRR', 'Weighted average IRR (%)']} exportName="IRR year to date by month">
            {[...data.months, data.year].map((m, i) => (
              <tr key={m.label} className={cx(i === data.months.length && 'bg-slate-50 font-semibold')}>
                <Td className="whitespace-nowrap">{m.label}</Td><Td className="tabular text-right">{m.included}</Td><Td className="tabular text-right">{fmtNum(m.amount)}</Td>
                <Td className="tabular text-right">{fmtNum(m.average_tenure)}</Td><Td className="tabular text-right">{fmtNum(m.denominator)}</Td><Td className="tabular text-right">{fmtNum(m.weighted_roi)}</Td>
                <Td className="tabular text-right">{fmtIrr(m.irr, data.decimals)}</Td>
              </tr>
            ))}
          </Table>
        </div>
      )}
    </Card>
  )
}

export default function DisbursementRegister() {
  return (
    <>
      <PageTitle subtitle="Check a file first to see what would change and every problem, row by row; then upload. The IRR report uses what is uploaded here.">Disbursement register</PageTitle>
      <UploadCard />
      <History />
      <Reconciliation />
    </>
  )
}
