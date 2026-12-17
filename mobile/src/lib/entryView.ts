import { C } from './theme'

/** What the server says about an entry (status, RAG, next action). */
export interface ServerRow {
  id: string
  entry_code: string
  person_name: string
  phone: string
  category: string
  submitted_at_device: string
  status: string | null
  selection_status: string | null
  current_status?: string
  rag: string
  so_action: string | null
  so_action_date: string | null
  lead_outcome: string | null
  customer_validated?: boolean
  sankalp_success?: boolean
  tcs_id?: string | null
}

export interface ServerAttempt {
  id: string
  call_date: string
  slot: string
  outcome: string
  cycle: number
  next_date: string | null
  answers: Record<string, any> | null
  row_status: string | null
  caller?: string | null
  at?: string
}

export interface ServerPhoto {
  photo_id: string
  url: string
  thumb_url: string
  photo_captured_at_device: string | null
  place_name: string | null
  latitude: number | null
  longitude: number | null
  accuracy_m: number | null
}

export interface ServerLeadCard {
  lead_id: string | null
  loan_requirement: number | null
  handling_branch_id?: string | null
  city?: string | null
  individual_monthly_income?: number | null
  cibil_score?: number | null
}

export interface ServerDetail extends ServerRow {
  purpose?: string | null
  description: string
  keka_photo_time: string | null
  phone_raw?: string
  cp_subtype_label: string | null
  place_name: string | null
  branch_name: string | null
  region_name: string | null
  so_name: string | null
  so_employee_code: string | null
  location?: {
    latitude: number | null
    longitude: number | null
    accuracy_m: number | null
    status: string
    place_name: string | null
  }
  attempts: ServerAttempt[]
  lead_card: ServerLeadCard | null
  photos: ServerPhoto[]
  cc_action: string | null
  cc_action_date: string | null
  entry_date?: string
  count_date?: string
  history?: { kind: string; at: string; by: string | null; detail: any }[]
  /** Km from the branch office to the meeting point (from 1.9.0; backend workers/distance.py). */
  branch_km?: number | null
  branch_km_method?: string | null
  distance_status?: string | null
  /** The SO's own entry, until a caller is assigned (from 1.9.0). */
  editable?: boolean
  not_editable_reason?: string | null
  cp_subtype_id?: string | null
}

/** "12.4 km by road", or why there is no number yet. */
export function kmText(d: Pick<ServerDetail, 'branch_km' | 'branch_km_method' | 'distance_status'>): string | null {
  switch (d.distance_status) {
    case 'done':
      if (d.branch_km == null) return null
      return `${d.branch_km.toFixed(1)} km ${d.branch_km_method === 'road' ? 'by road' : 'in a straight line'}`
    case 'pending': return 'Working out…'
    case 'no_gps': return 'No GPS at Submit'
    case 'no_branch_location': return 'Branch location not set yet'
    default: return null
  }
}

type CloudIcon = 'cloud-clock-outline' | 'cloud-upload-outline' | 'cloud-check-outline' | 'cloud-alert'
export const STATE_PILL: Record<string, { text: string; color: string; bg: string; icon: CloudIcon }> = {
  queued: { text: 'Waiting to send', color: C.gold700, bg: C.gold100, icon: 'cloud-clock-outline' },
  sync_pending: { text: 'Waiting to send', color: C.gold700, bg: C.gold100, icon: 'cloud-clock-outline' },
  uploading: { text: 'Sending', color: C.navy700, bg: C.navy50, icon: 'cloud-upload-outline' },
  accepted: { text: 'Sent', color: C.green700, bg: C.green50, icon: 'cloud-check-outline' },
  failed: { text: 'Needs attention', color: C.roof700, bg: C.roof50, icon: 'cloud-alert' },
}

/** The entry's one current status, as the server works it out (login outcome, else the latest call, else the
 *  selection); older servers send only the raw fields. */
export const statusText = (r?: ServerRow | null) =>
  !r ? null : r.current_status ?? r.status ?? (r.selection_status === 'Allocate' || !r.selection_status ? 'Waiting for the call centre' : r.selection_status)
