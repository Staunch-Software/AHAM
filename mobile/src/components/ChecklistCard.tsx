import { useEffect, useState } from 'react'
import { Pressable, View } from 'react-native'
import { Banner, Button, Card, Chip, Field, Icon, Row, T } from '@/components/ui'
import { api } from '@/lib/api'
import { C, F } from '@/lib/theme'

export type Applicant = 'applicant' | 'co_applicant'
export interface ChecklistLine {
  key: string; label: string; applicant: Applicant; done: boolean; payment: boolean; category: string | null; types: string[]
}
interface Checklist {
  loan_type: string | null; loan_type_set: string | null; income: string | null; income_set: string | null
  has_co_applicant: boolean
  imd: { amount: number | null; paid_on: string | null; receipt_no: string | null }
  items: ChecklistLine[]; done: number; total: number; complete: boolean; loan_types: string[]; incomes: string[]
}

/** DD-MM-YYYY as typed, to the server's YYYY-MM-DD; null if it is not a date. */
const isoDate = (typed: string): string | null => {
  const m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(typed.trim())
  if (!m) return null
  const [, d, mo, y] = m
  const out = `${y}-${mo!.padStart(2, '0')}-${d!.padStart(2, '0')}`
  return new Date(`${out}T00:00:00Z`).toISOString().startsWith(out) ? out : null
}

/** The loan checklist of an entry. "Attach" picks the item's type and person in the document card below. */
export function ChecklistCard({ entryId, reload, onAttach }: {
  entryId: string; reload: number; onAttach: (line: ChecklistLine) => void
}) {
  const [data, setData] = useState<Checklist | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [date, setDate] = useState('')
  const [receipt, setReceipt] = useState('')

  useEffect(() => {
    api<Checklist>('GET', `/entries/${entryId}/checklist`).then(setData).catch(() => {})
  }, [entryId, reload])

  if (!data) return null

  const save = async (patch: Record<string, unknown>) => {
    setBusy(true)
    setError(null)
    try {
      setData(await api<Checklist>('PUT', `/entries/${entryId}/checklist`, {
        body: {
          loan_type: data.loan_type_set, income: data.income_set, has_co_applicant: data.has_co_applicant,
          imd_paid_on: data.imd.paid_on, imd_receipt_no: data.imd.receipt_no, ...patch,
        },
      }))
    } catch (e) {
      setError((e as Error)?.message || 'Could not save')
    } finally {
      setBusy(false)
    }
  }

  const saveImd = () => {
    const paid = isoDate(date)
    if (!paid || !receipt.trim()) { setError('Type the date as DD-MM-YYYY and the receipt number'); return }
    save({ imd_paid_on: paid, imd_receipt_no: receipt.trim() })
  }

  const chips = (values: string[], chosen: string | null, key: 'loan_type' | 'income') => (
    <Row style={{ flexWrap: 'wrap', gap: 8 }}>
      {values.map((v) => <Chip key={v} label={v} selected={chosen === v} onPress={() => { if (!busy) save({ [key]: v }) }} />)}
    </Row>
  )

  return (
    <Card style={{ gap: 10 }}>
      <T tone="h2">Loan Checklist ({data.done}/{data.total})</T>
      <T tone="small">{data.complete ? 'Everything is collected.' : 'The loan cannot be marked logged in until all are collected.'}</T>
      {error && <Banner tone="error" icon="alert-circle-outline">{error}</Banner>}

      <T tone="label">Loan type</T>
      {chips(data.loan_types, data.loan_type, 'loan_type')}
      <T tone="label">Income type</T>
      {chips(data.incomes, data.income, 'income')}
      <Row style={{ gap: 8 }}>
        <Chip label="Has a co-applicant" selected={data.has_co_applicant}
          onPress={() => { if (!busy) save({ has_co_applicant: !data.has_co_applicant }) }} />
      </Row>

      {data.items.map((x) => (
        <View key={`${x.key}-${x.applicant}`} style={{ gap: 6, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: C.line }}>
          <Row style={{ gap: 8 }}>
            <Icon name={x.done ? 'check-circle' : 'circle-outline'} color={x.done ? C.green700 : C.muted} />
            <T style={{ flex: 1, fontFamily: F.medium }}>
              {x.label}{x.payment && data.imd.amount != null ? ` · ₹${data.imd.amount.toLocaleString('en-IN')}` : ''}
            </T>
            {!x.payment && (
              <Pressable accessibilityRole="button" accessibilityLabel={`Attach ${x.label}`} hitSlop={8} onPress={() => onAttach(x)}>
                <T style={{ fontFamily: F.semibold, color: C.navy700 }}>{x.done ? 'Add more' : 'Attach'}</T>
              </Pressable>
            )}
          </Row>
          {x.types.length > 1 && <T tone="small">Any one of: {x.types.join(', ')}</T>}
          {x.payment && (x.done
            ? <T tone="small">Paid {data.imd.paid_on?.split('-').reverse().join('-')} · receipt {data.imd.receipt_no}</T>
            : (
              <View style={{ gap: 8 }}>
                <Field label="Date paid (DD-MM-YYYY)" value={date} onChangeText={setDate} keyboardType="numbers-and-punctuation" />
                <Field label="Receipt number" value={receipt} onChangeText={setReceipt} maxLength={50} />
                <Button title="Save IMD" variant="secondary" busy={busy} onPress={saveImd} />
              </View>
            ))}
        </View>
      ))}
    </Card>
  )
}
