/**
 * Entries the server refused because the mobile number was entered too recently. The SO can ask the system admin to
 * accept one; once accepted, the phone's copy is marked sent.
 */
import { api } from './api'
import { getEntry, updateEntry } from './db'

export interface Refused {
  id: string
  idempotency_key: string
  status: 'refused' | 'requested' | 'accepted' | 'rejected'
  reason: string
  request_note: string | null
  decision_note: string | null
  existing: { entry_code: string; so_name: string; entry_date: string; status: string }
  entry_id: string | null
  entry_code: string | null
  received_at_server: string | null
}

export const REFUSED_PILL: Record<Refused['status'], string> = {
  refused: 'Not added: number already entered', requested: 'Waiting for the admin', accepted: 'Accepted by the admin',
  rejected: 'Rejected by the admin',
}

export const askAdmin = (id: string, note: string) => api<Refused>('POST', `/entries/refused/${id}/request`, { body: { note } })

/** Marks the phone's copy of every accepted request as sent. `localIds` maps idempotency keys to local entry ids. */
export async function applyAccepted(items: Refused[], localIds: Map<string, string>): Promise<boolean> {
  let changed = false
  for (const r of items) {
    const localId = localIds.get(r.idempotency_key)
    if (r.status !== 'accepted' || !localId || (await getEntry(localId))?.state === 'accepted') continue
    await updateEntry(localId, { state: 'accepted', server_id: r.entry_id, server_code: r.entry_code, received_at: r.received_at_server, last_error: null })
    changed = true
  }
  return changed
}
