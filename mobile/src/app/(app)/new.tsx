import * as Crypto from 'expo-crypto'
import { router, useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Header } from '@/components/Header'
import { NO_VOICE, VoiceCard, type VoiceDraft, VoiceFieldNote } from '@/components/VoiceCard'
import { Banner, Button, Card, Chip, Field, Icon, type IconName, Pill, Row, T } from '@/components/ui'
import { api, lastServerContact } from '@/lib/api'
import { GPS_TIMEOUT_MS, MAX_PHOTOS } from '@/lib/config'
import { getEntry, kvGet, kvSet, recordingsOfDraft, saveEntry } from '@/lib/db'
import { discardTop, hasContent, leftAtText, putAside, restoreTop, type Unfinished } from '@/lib/drafts'
import { type Fix, getFix } from '@/lib/location'
import { CameraDenied, deletePhotoFile, type DraftPhoto, takePhoto } from '@/lib/photos'
import { deleteRecording, type RecordingPolicy, recordingOn } from '@/lib/recordings'
import { useCached } from '@/lib/remote'
import { CATEGORIES, type CategoryKey, cleanPhone, entryCode, istDate, phoneProblem } from '@/lib/rules'
import { useSession } from '@/lib/session'
import { applyHeard, dismiss, type FieldId, fillForm, pickOther, readReview, type Review, show as showVoice, undoFill } from '@/lib/suggestions'
import { runSync } from '@/lib/sync'
import { C, F } from '@/lib/theme'

const ICONS: Record<CategoryKey, IconName> = {
  lead: 'home-plus-outline', prospect: 'account-clock-outline', dsa_connector: 'handshake-outline',
  contact_point: 'storefront-outline', existing_customer: 'account-check-outline', existing_applicant: 'file-document-outline',
}

/**
 * The form being filled. `draftId` is fixed when the draft starts and becomes the entry's local id at Submit, so a
 * voice recording made for this draft always belongs to this entry and to no other.
 */
interface Draft {
  draftId: string; category: CategoryKey | null; cpSubtype: string | null; name: string; phone: string; purpose: string
  description: string
  photos: DraftPhoto[]; voice: VoiceDraft; review: Review | null
}
const EMPTY: Draft = {
  draftId: '', category: null, cpSubtype: null, name: '', phone: '', purpose: '', description: '', photos: [], voice: NO_VOICE,
  review: null,
}
const freshDraft = (): Draft => ({ ...EMPTY, draftId: Crypto.randomUUID() })
/** A draft saved by this or an older app version, with every field present. */
const upgrade = (v: Partial<Draft>): Draft => ({
  ...EMPTY, ...v, draftId: v.draftId || Crypto.randomUUID(), voice: { ...NO_VOICE, ...v.voice }, review: readReview(v.review),
})

interface Saved { code: string; localId: string; fix: Fix; sent: boolean | null }

export default function NewEntry() {
  const { me } = useSession()
  const draftKey = `draft:${me?.id}`
  const asideKey = `unfinished:${me?.id}`
  const [d, setD] = useState<Draft>(freshDraft)
  const [unfinished, setUnfinished] = useState<Unfinished<Draft>[]>([])
  const [touched, setTouched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [snapping, setSnapping] = useState(false)
  const [saved, setSaved] = useState<Saved | null>(null)
  const loaded = useRef(false)
  const subtypes = useCached<{ id: string; label: string }[]>('cp_subtypes', '/cp-subtypes/active')
  const policy = useCached<RecordingPolicy>('recording_policy', '/settings/public')

  // The form being filled is kept on the phone (debounced), so a call or the app closing loses nothing. Still, New
  // entry always opens empty: a form left half-filled is put aside as 'unfinished' when the agent comes back to this
  // screen or the app starts again, and the banner offers Restore or Discard.
  useEffect(() => {
    loaded.current = false
    Promise.all([kvGet<Partial<Draft>>(draftKey), kvGet<Unfinished<Partial<Draft>>[]>(asideKey)]).then(([v, aside]) => {
      loaded.current = true
      let list = (aside ?? []).map((u) => ({ leftAt: u.leftAt, draft: upgrade(u.draft) }))
      if (v) list = putAside(list, upgrade(v), Date.now())
      setUnfinished(list)
      setD(freshDraft())
    }).catch(() => { loaded.current = true })
  }, [draftKey, asideKey])
  useEffect(() => {
    if (!loaded.current) return
    const t = setTimeout(() => { kvSet(draftKey, d).catch(() => {}) }, 500)
    return () => clearTimeout(t)
  }, [d, draftKey])
  useEffect(() => { if (loaded.current) kvSet(asideKey, unfinished).catch(() => {}) }, [unfinished, asideKey])
  const latest = useRef(d)
  useEffect(() => { latest.current = d }, [d])
  useFocusEffect(useCallback(() => {
    const cur = latest.current
    if (!loaded.current || !hasContent(cur)) return
    setUnfinished((l) => putAside(l, cur, Date.now()))
    setD(freshDraft())
    setTouched(false)
  }, []))
  const restore = () => {
    const r = restoreTop(unfinished, d, Date.now())  // what is in the form now is put aside, not lost
    if (!r) return
    setD(r.draft)
    setUnfinished(r.list)
    setTouched(false)
  }
  const discard = () => Alert.alert('Discard the unfinished entry?',
    'Its photos and voice recordings are deleted from this phone. This cannot be undone.', [
      { text: 'Keep it', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: async () => {
        const r = discardTop(unfinished)
        if (!r) return
        setUnfinished(r.list)
        r.discarded.photos.forEach((p) => deletePhotoFile(p.path))
        for (const rec of await recordingsOfDraft(r.discarded.draftId).catch(() => [])) await deleteRecording(rec).catch(() => {})
      } },
    ])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))
  // the line under a form field that the voice note filled, or that it heard differently ("Use")
  const voiceNote = (field: FieldId, value: string) => (
    <VoiceFieldNote review={d.review} field={field} value={value} onUse={() => setD((x) => applyHeard(x, field))}
      onPick={(other) => setD((x) => pickOther(x, field, other))} />
  )
  // A mobile number that is already in an entry: said here while online, and checked again by the server when the
  // entry is sent. When the admin's setting blocks it, the entry can only be kept to ask the admin to accept it.
  const [duplicate, setDuplicate] = useState<{ blocked: boolean; message: string } | null>(null)
  const typedPhone = cleanPhone(d.phone)
  const phoneOk = !phoneProblem(d.phone)
  useEffect(() => {
    setDuplicate(null)
    if (!phoneOk) return
    let live = true
    const t = setTimeout(() => {
      api<{ duplicate: { blocked: boolean; message: string } | null }>('GET', `/entries/check-phone?phone=${encodeURIComponent(typedPhone)}`)
        .then((r) => { if (live) setDuplicate(r.duplicate ?? null) })
        .catch(() => {})  // offline or no answer: the server checks when the entry is sent
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [typedPhone, phoneOk])
  const errors = {
    category: !d.category ? 'Choose who you met' : null,
    cpSubtype: d.category === 'contact_point' && !d.cpSubtype ? 'Choose the CP sub-type' : null,
    name: !d.name.trim() ? 'Enter the name of the person met' : null,
    phone: phoneProblem(d.phone),
    purpose: !d.purpose.trim() ? 'Write the purpose of the visit' : null,
    description: !d.description.trim() ? 'Write what was discussed in the meeting' : null,
  }
  const valid = Object.values(errors).every((e) => !e)
  const show = (k: keyof typeof errors) => (touched ? errors[k] : null)
  const cleaned = cleanPhone(d.phone)

  const addPhoto = async () => {
    setSnapping(true)
    try {
      const p = await takePhoto()
      if (p) set('photos', [...d.photos, p])
    } catch (e) {
      Alert.alert('Camera', e instanceof CameraDenied ? e.message : 'The photo could not be saved. Try again.')
    } finally { setSnapping(false) }
  }
  const removePhoto = (p: DraftPhoto) => { deletePhotoFile(p.path); set('photos', d.photos.filter((x) => x.id !== p.id)) }

  const submit = useCallback(async (askingAdmin = false, noRecordingOk = false) => {
    setTouched(true)
    if (!valid || !me || !d.category) return
    if (duplicate?.blocked && !askingAdmin) {
      Alert.alert('This number cannot be added', duplicate.message, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Save and ask admin', onPress: () => { submit(true, noRecordingOk) } },
      ])
      return
    }
    // forgot to record, or still recording? Asked only where recording is on and the customer did not refuse.
    const canRecord = policy.data?.recording_conversation_enabled || policy.data?.recording_dictation_enabled
    if (canRecord && !noRecordingOk && d.voice.consent !== 'declined') {
      if (await recordingOn(d.draftId).catch(() => false)) {
        Alert.alert('Recording is still on', 'Press Stop first, then Submit.')
        return
      }
      if (!(await recordingsOfDraft(d.draftId).catch(() => [])).length) {
        Alert.alert('No voice recording', 'This entry has no recording. Record it now, while you can.', [
          { text: 'Record now', style: 'cancel' },
          { text: 'Submit without it', onPress: () => { submit(askingAdmin, true) } },
        ])
        return
      }
    }
    // The entry's time is this moment: stamped before anything else, never the time it reaches the server.
    const submittedAt = new Date()
    setSaving(true)
    try {
      const fix = await getFix(GPS_TIMEOUT_MS)  // at most 8 s; without a fix the entry is saved anyway
      const localId = d.draftId
      const code = entryCode(me.employee_code, submittedAt)
      const lastContact = await lastServerContact()
      const body = JSON.stringify({
        idempotency_key: Crypto.randomUUID(), client_entry_id: localId, category: d.category,
        cp_subtype_id: d.category === 'contact_point' ? d.cpSubtype : null,
        person_name: d.name.trim(), phone: d.phone.trim(), purpose: d.purpose.trim(), description: d.description.trim(),
        photo_ids: d.photos.map((p) => p.id), submitted_at_device: submittedAt.toISOString(), device_tz_offset_min: -submittedAt.getTimezoneOffset(),
        device_clock_at_last_contact: lastContact,
        location: { latitude: fix.latitude, longitude: fix.longitude, accuracy_m: fix.accuracy_m, fix_at_device: fix.fix_at, status: fix.status },
      })
      await saveEntry({
        local_id: localId, owner_id: me.id, idempotency_key: JSON.parse(body).idempotency_key, entry_code: code, body,
        person_name: d.name.trim(), phone: cleaned, category: d.category, submitted_at: submittedAt.toISOString(),
        entry_day: istDate(submittedAt), created_at: Date.now(),
      }, d.photos, draftKey)
      setSaved({ code, localId, fix, sent: null })
      setD(freshDraft())
      setTouched(false)
      await runSync(me.id)
      // a pass already running when this was saved does not include it: run one that does
      if ((await getEntry(localId))?.state === 'queued') await runSync(me.id)
      const state = (await getEntry(localId))?.state
      if (state === 'failed') {  // refused: its screen says why, and can ask the admin
        setSaved(null)
        router.push({ pathname: '/entry/[id]', params: { id: localId } })
        return
      }
      setSaved((s) => (s && s.localId === localId ? { ...s, sent: state === 'accepted' } : s))
    } catch (e) {
      Alert.alert('Not saved', (e as Error)?.message ?? 'The entry could not be saved on this phone.')
    } finally { setSaving(false) }
  }, [valid, me, d, cleaned, draftKey, duplicate, policy.data])

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header subtitle="One entry per person met" title="New entry" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        {unfinished[0] && (
          <Card style={{ gap: 10 }}>
            <Banner icon="history">
              {`Unfinished entry${unfinished[0].draft.name.trim() ? `: ${unfinished[0].draft.name.trim()}` : ''}`}
              {` · left at ${leftAtText(unfinished[0].leftAt)}${unfinished.length > 1 ? ` · ${unfinished.length - 1} more` : ''}`}
            </Banner>
            <Row style={{ gap: 10 }}>
              <Button title="Restore" icon="restore" onPress={restore} style={{ flex: 1 }} testID="draft-restore" />
              <Button title="Discard" icon="delete-outline" variant="secondary" onPress={discard} style={{ flex: 1 }} testID="draft-discard" />
            </Row>
          </Card>
        )}
        <Card>
          <T tone="h2">Who did you meet?</T>
          <View style={st.chips} accessibilityRole="radiogroup">
            {CATEGORIES.map((c) => <Chip key={c.key} label={c.label} hint={c.hint} icon={ICONS[c.key]} selected={d.category === c.key}
              onPress={() => setD((x) => ({ ...x, category: c.key, cpSubtype: c.key === 'contact_point' ? x.cpSubtype : null }))} />)}
          </View>
          {show('category') && <T tone="small" style={st.err}>{errors.category}</T>}
          {d.category === 'contact_point' && (
            <View style={{ marginTop: 14 }}>
              <T tone="label">CP sub-type</T>
              <View style={[st.chips, { marginTop: 8 }]}>
                {(subtypes.data ?? []).map((s) => <Chip key={s.id} label={s.label} selected={d.cpSubtype === s.id} onPress={() => set('cpSubtype', s.id)} />)}
              </View>
              {!subtypes.data?.length && <T tone="small" style={st.err}>The list downloads once you are online.</T>}
              {show('cpSubtype') && <T tone="small" style={st.err}>{errors.cpSubtype}</T>}
            </View>
          )}
        </Card>

        {me && (
          <VoiceCard ownerId={me.id} draftId={d.draftId} values={{ name: d.name, phone: d.phone, purpose: d.purpose, description: d.description }}
            review={d.review} voice={d.voice} policy={policy.data} setVoice={(v) => set('voice', v)}
            onFill={(recordingId, suggestions, edits) => setD((x) => fillForm(x, suggestions, recordingId, edits))}
            onUndo={() => setD(undoFill)} onDismiss={(recordingId) => setD((x) => dismiss(x, recordingId))} onShow={() => setD(showVoice)} />
        )}

        <Card style={{ gap: 14 }}>
          <View style={st.field}>
            <Field label="Name of person met" value={d.name} onChangeText={(t) => set('name', t)} autoCapitalize="words" error={show('name')} testID="f-name" />
            {voiceNote('person_name', d.name)}
          </View>
          <View style={st.field}>
            <Field label="Mobile (WhatsApp) number" value={d.phone} onChangeText={(t) => set('phone', t)} keyboardType="phone-pad" maxLength={17}
              error={d.phone.length >= 10 || touched ? errors.phone : null} testID="f-phone"
              hint={!errors.phone ? `Saved as ${cleaned.replace(/(\d{5})(\d{5})/, '$1 $2')}` : 'Only Indian mobile numbers (10 digits, starting 6-9)'}
              right={!errors.phone ? <Icon name="check-circle" color={C.green600} /> : null} />
            {!!duplicate && <Banner tone={duplicate.blocked ? 'error' : 'warn'} icon="alert-circle-outline">{duplicate.message}</Banner>}
            {voiceNote('phone', d.phone)}
          </View>
          <View style={st.field}>
            <Field label="Purpose of visit" value={d.purpose} onChangeText={(t) => set('purpose', t)} maxLength={150}
              error={show('purpose')} testID="f-purpose" placeholder="For example: Home loan to build a new house" />
            {voiceNote('purpose', d.purpose)}
          </View>
          <View style={st.field}>
            <Field label="Meeting discussion" value={d.description} onChangeText={(t) => set('description', t)} multiline
              maxLength={2000} error={show('description')} testID="f-desc"
              placeholder="What was discussed: needs, loan amount, property, documents, next steps" />
            {voiceNote('description', d.description)}
          </View>
        </Card>

        <Card>
          <Row style={{ justifyContent: 'space-between' }}>
            <T tone="h2">Photos</T>
            <T tone="small">{d.photos.length} / {MAX_PHOTOS}</T>
          </Row>
          <T tone="small" style={{ marginTop: 4 }}>Each photo keeps its own time and GPS position.</T>
          <ScrollView horizontal contentContainerStyle={{ gap: 10, paddingVertical: 12 }} showsHorizontalScrollIndicator={false}>
            {d.photos.map((p) => (
              <View key={p.id} style={st.thumb}>
                <Image source={{ uri: p.path }} style={st.thumbImg} />
                <Pressable onPress={() => removePhoto(p)} style={st.remove} accessibilityLabel="Remove photo" hitSlop={8}><Icon name="close" size={16} color={C.white} /></Pressable>
                <View style={st.thumbMeta}>
                  <Icon name={p.latitude != null ? 'crosshairs-gps' : 'crosshairs-question'} size={12} color={C.white} />
                  <T style={st.thumbText}>{new Date(p.captured_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</T>
                </View>
              </View>
            ))}
            {d.photos.length < MAX_PHOTOS && (
              <Pressable onPress={addPhoto} disabled={snapping} style={st.addPhoto} accessibilityRole="button" accessibilityLabel="Take a photo">
                <Icon name="camera-plus-outline" size={28} />
                <T tone="small" style={{ color: C.navy700, fontFamily: F.semibold }}>{snapping ? 'Saving…' : 'Take photo'}</T>
              </Pressable>
            )}
          </ScrollView>
        </Card>

        {touched && !valid && <Banner tone="error" icon="alert-circle-outline">Fix the fields marked in red.</Banner>}
        <Button title={saving ? 'Saving… (getting GPS)' : 'Submit entry'} icon="send" busy={saving} onPress={() => submit()} testID="f-submit" />
        <T tone="small" style={{ textAlign: 'center' }}>The time and place recorded are those of this Submit press, even if you are offline now.</T>
      </ScrollView>

      <Modal visible={!!saved} transparent animationType="fade" onRequestClose={() => setSaved(null)}>
        <View style={st.backdrop}>
          <View style={st.sheet}>
            <View style={st.okIcon}><Icon name="check-bold" size={30} color={C.green600} /></View>
            <T tone="title" style={{ textAlign: 'center' }}>Entry saved</T>
            <T tone="small" style={{ textAlign: 'center' }}>Entry ID</T>
            <T style={st.code} selectable testID="saved-code">{saved?.code}</T>
            <View style={{ alignItems: 'center', gap: 6 }}>
              {saved?.sent === null && <Pill text="Sending…" icon="cloud-upload-outline" color={C.navy700} bg={C.navy50} />}
              {saved?.sent === true && <Pill text="Sent to the server" icon="cloud-check-outline" color={C.green700} bg={C.green50} />}
              {saved?.sent === false && <Pill text="Saved on this phone · sends automatically" icon="cloud-clock-outline" color={C.gold700} bg={C.gold100} />}
              <Pill text={saved?.fix.status === 'obtained' ? `GPS ±${Math.round(saved.fix.accuracy_m ?? 0)} m` : `No GPS (${saved?.fix.status.replace('_', ' ')})`}
                icon={saved?.fix.status === 'obtained' ? 'crosshairs-gps' : 'crosshairs-off'} />
            </View>
            <Button title="Add another" icon="plus" onPress={() => setSaved(null)} testID="saved-another" />
            <Button title="Done" variant="secondary" onPress={() => { setSaved(null); router.replace('/home') }} />
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  )
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  err: { color: C.roof700, marginTop: 6 },
  field: { gap: 6 },
  thumb: { width: 96, height: 96, borderRadius: 12, overflow: 'hidden', backgroundColor: C.navy100 },
  thumbImg: { width: 96, height: 96 },
  remove: { position: 'absolute', top: 4, right: 4, width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(15,23,42,0.6)', alignItems: 'center', justifyContent: 'center' },
  thumbMeta: { position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 4, padding: 4, backgroundColor: 'rgba(15,23,42,0.55)' },
  thumbText: { fontFamily: F.semibold, fontSize: 10, color: C.white },
  addPhoto: { width: 96, height: 96, borderRadius: 12, borderWidth: 1.5, borderStyle: 'dashed', borderColor: C.navy200, alignItems: 'center', justifyContent: 'center', gap: 4, backgroundColor: C.navy50 },
  backdrop: { flex: 1, backgroundColor: 'rgba(23,21,58,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.white, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 36, gap: 12 },
  okIcon: { alignSelf: 'center', width: 60, height: 60, borderRadius: 30, backgroundColor: C.green50, alignItems: 'center', justifyContent: 'center' },
  code: { fontFamily: F.bold, fontSize: 18, color: C.navy700, textAlign: 'center', letterSpacing: 0.5 },
})
