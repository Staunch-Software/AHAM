import { useState } from 'react'
import { askAdmin, type Refused, REFUSED_PILL } from '@/lib/refused'
import { Banner, Button, Card, Field, T } from './ui'

/** Why an entry was not added, and the request to the system admin to accept it. */
export function RefusedCard({ refused, onChange }: { refused: Refused; onChange: (r: Refused) => void }) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const e = refused.existing
  const send = async () => {
    if (!note.trim()) { setError('Write why this entry should be accepted'); return }
    setBusy(true)
    setError(null)
    try {
      onChange(await askAdmin(refused.id, note.trim()))
    } catch (err) {
      setError((err as Error).message || 'Not sent. Check the connection and try again.')
    } finally { setBusy(false) }
  }
  return (
    <Card style={{ gap: 8 }}>
      <T tone="h2">{REFUSED_PILL[refused.status]}</T>
      <Banner tone="error" icon="alert-circle-outline">{refused.reason}</Banner>
      <T tone="small">Earlier entry: {e.entry_code} by {e.so_name} on {e.entry_date}. Status: {e.status}</T>
      {refused.status === 'requested' && <Banner tone="warn" icon="clock-outline">Sent to the admin: {refused.request_note}</Banner>}
      {refused.status === 'rejected' && !!refused.decision_note && <Banner tone="error" icon="close-circle-outline">Admin’s note: {refused.decision_note}</Banner>}
      {refused.status === 'refused' && (
        <>
          <Field label="Why should this entry be accepted?" value={note} onChangeText={setNote} maxLength={500} multiline error={error} testID="refused-note" />
          <Button title="Ask admin to accept" icon="send" busy={busy} onPress={send} testID="refused-ask" />
        </>
      )}
    </Card>
  )
}
