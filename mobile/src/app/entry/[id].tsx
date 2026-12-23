import { Redirect, router, useFocusEffect, useLocalSearchParams } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useState } from 'react'
import { Image, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { type Applicant, ChecklistCard, type ChecklistLine } from '@/components/ChecklistCard'
import { Banner, Button, Card, Chip, Field, Icon, Pill, RagBadge, Row, T } from '@/components/ui'
import { RefusedCard } from '@/components/RefusedCard'
import { api, serverUrl } from '@/lib/api'
import { applyAccepted, type Refused } from '@/lib/refused'
import { CameraDenied } from '@/lib/photos'
import { getEntry, type LocalEntry, type LocalPhoto, type LocalRecording, photosOf, recordingsOfDraft } from '@/lib/db'
import {
  type AttachedDoc, DOC_CATEGORIES, docSubType, MAX_DOC_NAME, OTHERS, formatBytes, listDocuments, MAX_SCAN_PAGES, pickDocumentFiles, type PickedFile,
  scanDocumentPage, type ScanPage, uploadPickedFile, uploadScan,
} from '@/lib/documents'
import { voiceNoteText } from '@/lib/recordings'
import { categoryLabel } from '@/lib/rules'
import { useSession } from '@/lib/session'
import { runSync, useSyncStatus } from '@/lib/sync'
import { C, F } from '@/lib/theme'
import { kmText, type ServerDetail, STATE_PILL, statusText } from '@/lib/entryView'

const KV = ({ k, v }: { k: string; v?: string | null }) => (
  <View style={st.kv}>
    <T tone="small">{k}</T>
    <T style={{ marginTop: 2, fontFamily: F.medium, color: C.navy900 }}>{v || '—'}</T>
  </View>
)

const formatCurrency = (amt?: number | null) => {
  if (amt == null || isNaN(amt)) return null
  return '₹' + amt.toLocaleString('en-IN')
}

/** One entry: what was saved on the phone, how it was delivered, and what the call centre made of it. */
export default function EntryScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const { status, me } = useSession()
  const sync = useSyncStatus()
  const [local, setLocal] = useState<LocalEntry | null>(null)
  const [photos, setPhotos] = useState<LocalPhoto[]>([])
  const [voice, setVoice] = useState<LocalRecording | null>(null)
  const [server, setServer] = useState<ServerDetail | null>(null)
  const serverId = id?.startsWith('s:') ? id.slice(2) : local?.server_id

  const load = useCallback(async () => {
    if (!id || id.startsWith('s:')) return
    setLocal(await getEntry(id))
    setPhotos(await photosOf(id))
    setVoice((await recordingsOfDraft(id))[0] ?? null)
  }, [id])

  useEffect(() => { load() }, [load, sync.lastRunAt])
  // an entry refused for its mobile number: why, and what the admin decided
  const [refused, setRefused] = useState<Refused | null>(null)
  const failedKey = local?.state === 'failed' ? local.idempotency_key : null
  useEffect(() => {
    if (!failedKey || !local) return
    api<{ items: Refused[] }>('GET', '/entries/refused').then(async (r) => {
      setRefused(r.items.find((x) => x.idempotency_key === failedKey) ?? null)
      if (await applyAccepted(r.items, new Map([[failedKey, local.local_id]]))) await load()
    }).catch(() => {})
  }, [failedKey, sync.lastRunAt])  // eslint-disable-line react-hooks/exhaustive-deps
  // again on coming back to the screen, so an edit shows at once
  useFocusEffect(useCallback(() => {
    if (serverId) api<ServerDetail>('GET', `/entries/${serverId}`).then(setServer).catch(() => {})
  }, [serverId]))

  // Attached documents (KYC, income proof, property docs): same feature the Branch Manager has on the web dashboard.
  // Pick the type, then Scan (camera, several pages joined into one PDF) or Upload (PDFs, photos, Word/Excel files).
  const [docs, setDocs] = useState<AttachedDoc[]>([])
  const [docCategory, setDocCategory] = useState(DOC_CATEGORIES[0]!.value)
  const [docType, setDocType] = useState(DOC_CATEGORIES[0]!.subTypes[0]!)
  const [docName, setDocName] = useState('') // the document's name when the type is Others
  const [applicant, setApplicant] = useState<Applicant>('applicant')
  const [checkReload, setCheckReload] = useState(0)
  const [scanPages, setScanPages] = useState<ScanPage[]>([])
  const [pickedFiles, setPickedFiles] = useState<PickedFile[]>([])
  const [docBusy, setDocBusy] = useState(false)
  const [docProgress, setDocProgress] = useState<string | null>(null)
  const [docError, setDocError] = useState<string | null>(null)
  const [docOk, setDocOk] = useState<string | null>(null)
  const [docBase, setDocBase] = useState('')
  const docCat = DOC_CATEGORIES.find((c) => c.value === docCategory) ?? DOC_CATEGORIES[0]!
  const pendingCount = (scanPages.length ? 1 : 0) + pickedFiles.length

  const loadDocs = useCallback(() => {
    if (!serverId) return
    listDocuments(serverId).then(setDocs).catch(() => {})
  }, [serverId])

  useEffect(() => { loadDocs() }, [loadDocs])
  useEffect(() => { serverUrl().then(setDocBase) }, [])

  const chooseCategory = (value: string) => {
    setDocCategory(value)
    setDocType(DOC_CATEGORIES.find((c) => c.value === value)?.subTypes[0] ?? '')
  }

  /** A checklist item's "Attach": its type and person, so only Scan or Upload is left. */
  const attachItem = (line: ChecklistLine) => {
    const type = line.types[0]!
    const listed = DOC_CATEGORIES.find((c) => c.value === line.category)?.subTypes.includes(type)
    setDocCategory(line.category!)
    setDocType(listed ? type : OTHERS)
    setDocName(listed ? '' : type) // an item the company added goes in under its own name
    setApplicant(line.applicant)
    setDocOk(`Now Scan or Upload the ${line.label} below`)
    setDocError(null)
  }

  const docFail = (e: unknown, fallback: string) =>
    setDocError(e instanceof CameraDenied ? e.message : (e as Error)?.message || fallback)

  const scanPage = async () => {
    if (scanPages.length >= MAX_SCAN_PAGES) {
      setDocError(`A scan can have up to ${MAX_SCAN_PAGES} pages. Attach these, then scan the rest`)
      return
    }
    setDocError(null)
    setDocOk(null)
    setDocBusy(true)
    try {
      const page = await scanDocumentPage()
      if (page) setScanPages((p) => [...p, page])
    } catch (e) {
      docFail(e, 'Could not open the camera')
    } finally {
      setDocBusy(false)
    }
  }

  const pickFiles = async () => {
    setDocError(null)
    setDocOk(null)
    setDocBusy(true)
    try {
      const files = await pickDocumentFiles()
      if (files.length) setPickedFiles((f) => [...f, ...files])
    } catch (e) {
      docFail(e, 'Could not open the files')
    } finally {
      setDocBusy(false)
    }
  }

  const discardPending = () => { setScanPages([]); setPickedFiles([]); setDocError(null) }

  /** Uploads the scan (as one document) and each chosen file (one document each); whatever fails stays to retry. */
  const attachPending = async () => {
    if (!serverId || !pendingCount) return
    setDocOk(null)
    let subType: string
    try { subType = docSubType(docType, docName) } catch (e) { setDocError((e as Error).message); return }
    setDocError(null)
    setDocBusy(true)
    const meta = { category: docCat.value, sub_type: subType || undefined, applicant }
    const total = pendingCount
    let done = 0
    const failed: string[] = []
    try {
      if (scanPages.length) {
        setDocProgress(`Uploading 1 of ${total}…`)
        try {
          await uploadScan(serverId, scanPages, meta)
          setScanPages([])
          done++
        } catch (e) {
          failed.push(`Scan: ${(e as Error)?.message || 'upload failed'}`)
        }
      }
      const left: PickedFile[] = []
      for (const f of pickedFiles) {
        setDocProgress(`Uploading ${done + failed.length + 1} of ${total}…`)
        try {
          await uploadPickedFile(serverId, f, meta)
          done++
        } catch (e) {
          left.push(f)
          failed.push(`${f.name}: ${(e as Error)?.message || 'upload failed'}`)
        }
      }
      setPickedFiles(left)
      if (failed.length) setDocError(failed.join('\n'))
      if (done) setDocOk(`${done} document${done > 1 ? 's' : ''} attached as ${subType || docCat.label}`)
      loadDocs()
      setCheckReload((n) => n + 1)
    } finally {
      setDocProgress(null)
      setDocBusy(false)
    }
  }

  if (status !== 'signedIn' || !me) return <Redirect href="/login" />

  const body = local ? JSON.parse(local.body) : null
  const loc = body?.location ?? server?.location
  const pill = local ? STATE_PILL[local.state] : STATE_PILL.accepted

  // the server's values first: the SO may have edited the entry since it was sent
  const personName = server?.person_name ?? local?.person_name ?? '—'
  const phone = server?.phone ?? local?.phone ?? ''
  const entryCode = local?.server_code ?? server?.entry_code ?? local?.entry_code ?? '—'
  const category = server?.category ?? local?.category ?? ''
  const attempts = server?.attempts ?? []
  const connectedAttempt = attempts.slice().reverse().find((a) => a.outcome === 'Connected' && a.answers)
  const latestAttempt = attempts[attempts.length - 1]
  const answers = connectedAttempt?.answers ?? latestAttempt?.answers
  const leadCard = server?.lead_card
  const tcsId = leadCard?.lead_id ?? server?.tcs_id
  const loanReq = leadCard?.loan_requirement

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
      <StatusBar style="dark" />

      {/* Header Hero Card */}
      <Card style={{ gap: 8 }}>
        <Row style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <View style={{ flex: 1, marginRight: 8 }}>
            <T tone="mono" style={{ fontSize: 12 }}>{entryCode}</T>
            <T tone="title" style={{ marginTop: 2 }}>{personName}</T>
          </View>
          {server && <RagBadge value={server.rag} />}
        </Row>

        <T tone="small">
          {categoryLabel(category)} · Mobile {phone}
        </T>

        <Row style={{ flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
          {pill && <Pill {...pill} />}
          {statusText(server ?? undefined) && <Pill text={statusText(server ?? undefined)!} />}
          {server?.customer_validated && <Pill text="Customer Validated" color={C.green700} bg={C.green50} icon="check-circle-outline" />}
          {server?.sankalp_success && <Pill text="Sankalp Success" color={C.gold700} bg={C.gold100} icon="trophy-outline" />}
        </Row>

        {!!phone && (
          <Button
            title={`Call Customer (${phone})`}
            icon="phone"
            variant="gold"
            onPress={() => Linking.openURL(`tel:${phone}`)}
            style={{ marginTop: 8 }}
          />
        )}
        {server?.editable && serverId && (
          <Button title="Edit entry" icon="pencil-outline" variant="secondary" testID="entry-edit"
            onPress={() => router.push({ pathname: '/entry/edit/[id]', params: { id: serverId, ...(local ? { local: local.local_id } : {}) } })} />
        )}
        {server && !server.editable && server.not_editable_reason && (
          <T tone="small">{server.not_editable_reason}</T>
        )}
      </Card>

      {/* Local sync statuses */}
      {local?.state === 'failed' && refused && <RefusedCard refused={refused} onChange={setRefused} />}
      {local?.state === 'failed' && !refused && (
        <Banner tone="error" icon="cloud-alert">
          The server refused this entry: {local.last_error}. Show it to your BM.
        </Banner>
      )}
      {local && local.state !== 'accepted' && local.state !== 'failed' && (
        <Banner tone="warn" icon="cloud-clock-outline">
          Saved on this phone. It is sent automatically when there is a connection{local.last_error ? ` (last try: ${local.last_error})` : ''}.
        </Banner>
      )}
      {local && local.state !== 'accepted' && !(local.state === 'failed' && refused) && (
        <Button title="Send now" icon="cloud-upload-outline" busy={sync.running} onPress={() => runSync(me.id, true).then(load)} />
      )}

      {/* Sales Officer Action Banner */}
      {server?.so_action && (
        <Banner tone="warn" icon="flag-outline">
          Action required: {server.so_action}{server.so_action_date ? ` (Due: ${server.so_action_date})` : ''}
        </Banner>
      )}

      {/* TCS Lead Handoff Card */}
      {(tcsId || loanReq != null) && (
        <Card style={{ gap: 6 }}>
          <Row style={{ justifyContent: 'space-between' }}>
            <T tone="h2">TCS Lead Details</T>
            <Pill text="Handoff" color={C.sky700} bg={C.sky50} icon="file-document-outline" />
          </Row>
          {tcsId && <KV k="TCS Lead ID" v={tcsId} />}
          {loanReq != null && <KV k="Loan Requirement" v={formatCurrency(loanReq)} />}
          {leadCard?.city && <KV k="Handling City / Branch" v={leadCard.city} />}
          {leadCard?.cibil_score != null && <KV k="CIBIL Score" v={String(leadCard.cibil_score)} />}
        </Card>
      )}

      {/* Call Centre Verification Card */}
      <Card style={{ gap: 6 }}>
        <Row style={{ justifyContent: 'space-between' }}>
          <T tone="h2">Call Centre Verification</T>
          {attempts.length > 0 && (
            <Pill
              text={`${attempts.length} attempt${attempts.length === 1 ? '' : 's'}`}
              color={C.navy700}
              bg={C.navy50}
            />
          )}
        </Row>

        {attempts.length === 0 ? (
          <T tone="small" style={{ marginTop: 4 }}>
            Not called yet. The call centre will connect with the customer in accordance with the daily run schedule.
          </T>
        ) : (
          <View style={{ marginTop: 4 }}>
            {latestAttempt && (
              <KV
                k="Last Call Outcome"
                v={`${latestAttempt.outcome}${latestAttempt.slot ? ` (${latestAttempt.slot})` : ''} · ${latestAttempt.call_date}`}
              />
            )}
            {answers ? (
              <>
                {answers.visit && <KV k="Visit Confirmed by Customer" v={answers.visit} />}
                {answers.loan_need && <KV k="Loan Requirement Stated" v={answers.loan_need} />}
                {answers.purpose && <KV k="Loan Purpose" v={answers.purpose} />}
                {answers.timeline && <KV k="Loan Timeline" v={answers.timeline} />}
                {answers.income && <KV k="Income / Employment" v={answers.income} />}
                {answers.documents && <KV k="Document Availability" v={answers.documents} />}
                {answers.remarks && <KV k="Telecaller Remarks" v={answers.remarks} />}
              </>
            ) : null}

            {/* Past Attempts log if multiple */}
            {attempts.length > 1 && (
              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: C.line, gap: 6 }}>
                <T tone="label">Attempt History</T>
                {attempts.map((a, idx) => (
                  <Row key={a.id || idx} style={{ justifyContent: 'space-between' }}>
                    <T tone="small">{idx + 1}. {a.call_date} ({a.slot})</T>
                    <T tone="small" style={{ fontFamily: F.semibold, color: a.outcome === 'Connected' ? C.green700 : C.roof700 }}>
                      {a.outcome}
                    </T>
                  </Row>
                ))}
              </View>
            )}
          </View>
        )}
      </Card>

      {/* Field Work & What You Recorded Card */}
      <Card style={{ gap: 6 }}>
        <T tone="h2">Meeting Details</T>
        {(server?.purpose || body?.purpose) && <KV k="Purpose of visit" v={server?.purpose || body?.purpose} />}
        <KV k="Meeting discussion" v={server?.description || body?.description} />
        {voice && <KV k="Voice note" v={voiceNoteText(voice)} />}
        {server?.cp_subtype_label && <KV k="CP sub-type" v={server.cp_subtype_label} />}
        {(body?.keka_photo_time || server?.keka_photo_time) && (
          <KV k="Keka photo time" v={(body?.keka_photo_time || server?.keka_photo_time)?.slice(0, 5)} />
        )}
        <KV
          k="Submit pressed"
          v={new Date(body?.submitted_at_device || server?.submitted_at_device || '').toLocaleString()}
        />
        <KV
          k="GPS at Submit"
          v={
            loc?.latitude != null && loc?.longitude != null
              ? `${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)}${loc.accuracy_m != null ? ` (±${Math.round(loc.accuracy_m)} m)` : ''}`
              : `No fix (${String(loc?.status || 'no fix').replace('_', ' ')})`
          }
        />
        {(server?.place_name || loc?.place_name) && <KV k="Place" v={server?.place_name || loc?.place_name} />}
        {server && kmText(server) && <KV k={`From ${server.branch_name ?? 'your'} branch office`} v={kmText(server)} />}
        {local?.received_at && <KV k="Reached the server" v={new Date(local.received_at).toLocaleString()} />}
      </Card>

      {/* Photos Gallery */}
      {photos.length > 0 ? (
        <Card>
          <T tone="h2">Photos ({photos.length})</T>
          <ScrollView horizontal contentContainerStyle={{ gap: 10, paddingTop: 10 }}>
            {photos.map((p) => (
              <View key={p.id} style={{ width: 120, gap: 4 }}>
                <Image source={{ uri: p.path }} style={{ width: 120, height: 120, borderRadius: 12, backgroundColor: C.navy100 }} />
                <T tone="small">
                  {new Date(p.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {p.latitude != null ? 'GPS' : 'no GPS'}
                  {p.uploaded ? ' · sent' : ''}
                </T>
              </View>
            ))}
          </ScrollView>
        </Card>
      ) : server?.photos && server.photos.length > 0 ? (
        <Card>
          <T tone="h2">Photos ({server.photos.length})</T>
          <ScrollView horizontal contentContainerStyle={{ gap: 10, paddingTop: 10 }}>
            {server.photos.map((p) => (
              <View key={p.photo_id} style={{ width: 120, gap: 4 }}>
                <Image
                  source={{ uri: p.url || p.thumb_url }}
                  style={{ width: 120, height: 120, borderRadius: 12, backgroundColor: C.navy100 }}
                />
                <T tone="small">
                  {p.photo_captured_at_device
                    ? new Date(p.photo_captured_at_device).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                    : 'Photo'}
                  {p.latitude != null ? ' · GPS' : ''}
                </T>
              </View>
            ))}
          </ScrollView>
        </Card>
      ) : null}

      {serverId && <ChecklistCard entryId={serverId} reload={checkReload} onAttach={attachItem} />}

      {/* Attached Documents & Certificates: same feature the Branch Manager has on the web dashboard */}
      {serverId && (
        <Card style={{ gap: 10 }}>
          <T tone="h2">Attached Documents{docs.length > 0 ? ` (${docs.length})` : ''}</T>
          {docError && <Banner tone="error" icon="alert-circle-outline">{docError}</Banner>}
          {docOk && <Banner tone="ok" icon="check-circle-outline">{docOk}</Banner>}

          {docs.length > 0 && (
            <View style={{ gap: 8 }}>
              {docs.map((d) => (
                <Row key={d.id} style={{ justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: C.line, paddingBottom: 8 }}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <T style={{ fontFamily: F.medium }}>{d.sub_type || d.category.toUpperCase()}</T>
                    <T tone="small">{d.file_name} · {formatBytes(d.size_bytes)} · {d.uploaded_by_name ? `By ${d.uploaded_by_name}` : 'Uploaded'}</T>
                  </View>
                  <Button title="View" variant="secondary" onPress={() => Linking.openURL(`${docBase}${d.url}`)} />
                </Row>
              ))}
            </View>
          )}

          <T tone="label">Whose document</T>
          <Row style={{ gap: 8 }}>
            <Chip label="Applicant" selected={applicant === 'applicant'} onPress={() => setApplicant('applicant')} />
            <Chip label="Co-applicant" selected={applicant === 'co_applicant'} onPress={() => setApplicant('co_applicant')} />
          </Row>

          <T tone="label">1. Document type</T>
          <Row style={{ flexWrap: 'wrap', gap: 8 }}>
            {DOC_CATEGORIES.map((c) => (
              <Chip key={c.value} label={c.label} selected={docCategory === c.value} onPress={() => chooseCategory(c.value)} />
            ))}
          </Row>

          <T tone="label">2. Which document</T>
          <Row style={{ flexWrap: 'wrap', gap: 8 }}>
            {docCat.subTypes.map((t) => (
              <Chip key={t} label={t} selected={docType === t} onPress={() => setDocType(t)} />
            ))}
          </Row>
          {docType === OTHERS && (
            <Field label="Document name" value={docName} onChangeText={setDocName} maxLength={MAX_DOC_NAME}
              placeholder="For example Ration card" hint="Shown as the document's type" />
          )}

          <T tone="label">3. Scan with the camera or upload from the phone</T>
          <Row style={{ gap: 8 }}>
            <Button style={{ flex: 1 }} title={scanPages.length ? 'Add Page' : 'Scan'} icon="camera-outline" variant="gold"
              disabled={docBusy} onPress={scanPage} />
            <Button style={{ flex: 1 }} title="Upload" icon="paperclip" variant="secondary" disabled={docBusy} onPress={pickFiles} />
          </Row>
          <T tone="small">Scan: take each page; all pages are joined into one PDF. Upload: PDF, photos, Word or Excel; choose several at once.</T>

          {scanPages.length > 0 && (
            <View style={st.tray}>
              <T style={{ fontFamily: F.medium, color: C.navy900 }}>
                Scanned pages ({scanPages.length}){scanPages.length > 1 ? ' · will be one PDF' : ''}
              </T>
              <ScrollView horizontal contentContainerStyle={{ gap: 8 }}>
                {scanPages.map((p, i) => (
                  <View key={p.uri}>
                    <Image source={{ uri: p.uri }} style={st.page} />
                    <T tone="small" style={{ textAlign: 'center' }}>Page {i + 1}</T>
                    <Pressable accessibilityLabel={`Remove page ${i + 1}`} hitSlop={8} style={st.remove}
                      onPress={() => setScanPages((ps) => ps.filter((x) => x !== p))}>
                      <Icon name="close" size={14} color={C.white} />
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            </View>
          )}

          {pickedFiles.length > 0 && (
            <View style={st.tray}>
              <T style={{ fontFamily: F.medium, color: C.navy900 }}>Chosen files ({pickedFiles.length})</T>
              {pickedFiles.map((f, i) => (
                <Row key={`${f.uri}-${i}`} style={{ gap: 8, alignItems: 'center' }}>
                  <Icon name={f.mime === 'application/pdf' ? 'file-pdf-box' : f.mime.startsWith('image/') ? 'file-image-outline' : 'file-document-outline'} />
                  <View style={{ flex: 1 }}>
                    <T numberOfLines={1}>{f.name}</T>
                    <T tone="small">{formatBytes(f.size)}</T>
                  </View>
                  <Pressable accessibilityLabel={`Remove ${f.name}`} hitSlop={8}
                    onPress={() => setPickedFiles((fs) => fs.filter((_, j) => j !== i))}>
                    <Icon name="close-circle-outline" color={C.muted} />
                  </Pressable>
                </Row>
              ))}
            </View>
          )}

          {pendingCount > 0 && (
            <Row style={{ gap: 8 }}>
              <Button style={{ flex: 1 }} title="Discard" variant="ghost" disabled={docBusy} onPress={discardPending} />
              <Button style={{ flex: 2 }} title={docProgress ?? `Attach ${pendingCount} document${pendingCount > 1 ? 's' : ''}`}
                icon="cloud-upload-outline" busy={docBusy} onPress={attachPending} />
            </Row>
          )}
        </Card>
      )}
    </ScrollView>
  )
}

const st = StyleSheet.create({
  kv: { paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  tray: { gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: C.line, backgroundColor: C.navy50 },
  page: { width: 72, height: 96, borderRadius: 6, backgroundColor: C.line },
  remove: { position: 'absolute', top: 4, right: 4, width: 22, height: 22, borderRadius: 11, alignItems: 'center',
    justifyContent: 'center', backgroundColor: 'rgba(23,21,58,0.75)' },
})
