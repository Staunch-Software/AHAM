import { useAudioPlayer, useAudioPlayerStatus, useAudioRecorder } from 'expo-audio'
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, Linking, Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { ReadyCard } from '@/components/ReadyCard'
import { Banner, Button, Card, Chip, Icon, type IconName, Pill, Row, T } from '@/components/ui'
import { kvGet, kvSet, type LocalRecording, recordingsOfDraft } from '@/lib/db'
import {
  deleteRecording, discardTemp, ensureMic, ERROR_TEXT, keepRecording, LANGUAGES, type LevelSample, levelOf, MAX_RECORDING_MS,
  MIC_OFF_TEXT, micCheck, MicDenied, newVoiceWatch, noteRecording, recordConsent, RECORDING_OPTIONS, type RecordingPolicy, releaseMic, STATE_TEXT,
  forgetRecording, qualityOf, type VoiceProblem, VOICE_DB, watchVoice,
} from '@/lib/recordings'
import {
  canApply, type DraftValues, editProblem, type Edits, type FieldId, heardFor, MAX_LENGTH, othersFor, parseSuggestions,
  pretty, REASON_TEXT, type Review, type Suggestion, type SummaryRow, summary, voiceHint,
} from '@/lib/suggestions'
import { alarm, startTicking } from '@/lib/recordingGuard'
import { retryRecording, runSync, useSyncStatus } from '@/lib/sync'
import { C, F } from '@/lib/theme'

export type VoiceMode = 'conversation' | 'dictation'
/** What the draft remembers about recording: the chosen mode and language, and the customer's answer to the notice. */
export interface VoiceDraft { mode: VoiceMode | null; language: string | null; consentId: string | null; consent: 'agreed' | 'declined' | null }
export const NO_VOICE: VoiceDraft = { mode: null, language: null, consentId: null, consent: null }

const PILL: Record<string, { color: string; bg: string; icon: IconName }> = {
  saved: { color: C.gold700, bg: C.gold100, icon: 'content-save-outline' },
  uploading: { color: C.navy700, bg: C.navy50, icon: 'cloud-upload-outline' },
  transcribing: { color: C.navy700, bg: C.navy50, icon: 'text-box-search-outline' },
  ready: { color: C.green700, bg: C.green50, icon: 'check-circle-outline' },
  retry_needed: { color: C.amber700, bg: C.amber50, icon: 'refresh' },
  needs_action: { color: C.roof700, bg: C.roof50, icon: 'microphone-off' },
  unavailable: { color: C.muted, bg: '#F1F5F9', icon: 'cloud-off-outline' },
  refused: { color: C.roof700, bg: C.roof50, icon: 'close-circle-outline' },
}
const PROBLEM_TEXT: Record<Exclude<VoiceProblem, null>, string> = {
  muted: 'The mic hears nothing. End the call, or turn on Microphone access. Recording goes on by itself.',
  no_voice: 'No voice heard. Take the phone out of the pocket or bag and keep it close to the speaker.',
}
const LIVE: Record<'ok' | 'bad' | 'quiet' | 'listening', { text: string; icon: IconName; color: string; bg: string }> = {
  ok: { text: 'Voice OK', icon: 'check-circle', color: C.green700, bg: C.green50 },
  bad: { text: 'NO VOICE', icon: 'alert-octagon', color: C.roof700, bg: C.roof50 },
  quiet: { text: 'Too quiet', icon: 'volume-low', color: C.amber700, bg: C.amber50 },
  listening: { text: 'Listening…', icon: 'ear-hearing', color: C.navy700, bg: C.white },
}
const QUALITY: Record<'good' | 'low' | 'none', { text: string; tone: 'ok' | 'warn' | 'error'; icon: IconName }> = {
  good: { text: 'Voice quality: Good', tone: 'ok', icon: 'check-circle-outline' },
  low: { text: 'Voice quality: Low. Record again while the customer is still here.', tone: 'warn', icon: 'volume-low' },
  none: { text: 'No voice in this recording. Record again now.', tone: 'error', icon: 'microphone-off' },
}
const MODE_TEXT: Record<VoiceMode, string> = { conversation: 'Customer conversation', dictation: 'My dictation' }
const IN_FLIGHT = ['saved', 'uploading', 'transcribing']

const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const langLabel = (code: string) => LANGUAGES.find((l) => l.code === code)?.label ?? code

/**
 * Voice notes for one draft, shown only when the lender allows a recording mode. The agent records the customer
 * (after the customer agreed to the notice) or their own dictation; the server transcribes it and suggests values.
 * The agent sees what was heard, can correct values in the card (one Edit opens every field; a tap on another value
 * that was heard puts it in), and taps Fill the form once: empty fields fill in, typed fields are kept, and the filled fields are marked in the
 * form below (VoiceFieldNote). Nothing is filled in by itself, and the form never waits for it.
 */
export function VoiceCard({ ownerId, draftId, values, review, voice, policy, setVoice, onFill, onUndo, onDismiss, onShow }: {
  ownerId: string
  draftId: string
  values: DraftValues
  review: Review | null
  voice: VoiceDraft
  policy: RecordingPolicy | null
  setVoice: (v: VoiceDraft) => void
  onFill: (recordingId: string, suggestions: Suggestion[], edits: Edits) => void
  onUndo: () => void
  onDismiss: (recordingId: string) => void
  onShow: () => void
}) {
  const sync = useSyncStatus()
  const [recs, setRecs] = useState<LocalRecording[]>([])
  const load = useCallback(async () => { setRecs(await recordingsOfDraft(draftId)) }, [draftId])
  useEffect(() => {
    let live = true
    recordingsOfDraft(draftId).then((r) => { if (live) setRecs(r) }).catch(() => {})
    return () => { live = false }
  }, [draftId, sync.lastRunAt, sync.running])
  const current = recs[0] ?? null

  const modes = ([policy?.recording_conversation_enabled && 'conversation', policy?.recording_dictation_enabled && 'dictation']
    .filter(Boolean) as VoiceMode[])
  const mode: VoiceMode | null = voice.mode && modes.includes(voice.mode) ? voice.mode : modes[0] ?? null
  const [lastLang, setLastLang] = useState('ta-IN')
  useEffect(() => { kvGet<string>('voice_lang').then((v) => { if (v) setLastLang(v) }).catch(() => {}) }, [])
  const language = voice.language ?? lastLang

  // ------------------------------------------------------------------ recorder
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'saving'>('idle')
  const phaseRef = useRef(phase)
  const go = (p: typeof phase) => { phaseRef.current = p; setPhase(p) }
  const startedAt = useRef(0)
  // fixed when recording starts: the recording belongs to that draft even if the form is submitted meanwhile
  const meta = useRef<{ draftId: string; mode: VoiceMode; language: string; consentId: string | null } | null>(null)
  const [notice, setNotice] = useState<{ text: string; interrupted: boolean } | null>(null)
  const finishRef = useRef<(why: 'stopped' | 'limit' | 'interrupted' | 'mic_off') => void>(() => {})
  const recorder = useAudioRecorder(RECORDING_OPTIONS, (s) => {
    if (s.hasError) finishRef.current('interrupted')
    else if (s.isFinished) finishRef.current('stopped') // Stop in the "Recording audio" notification
  })
  // the timer and level bar, updated by the recording's own tick (it keeps coming with the screen off)
  const [rs, setRs] = useState<{ durationMillis: number; metering?: number; heard?: boolean }>({ durationMillis: 0 })
  const watch = useRef(newVoiceWatch())
  const [problem, setProblem] = useState<VoiceProblem>(null)
  const heardShare = useRef({ voiced: 0, total: 0 })
  // the mic check of the first seconds: nothing heard at all stops the recording; very quiet only warns
  const levels = useRef<LevelSample[]>([])
  const micDone = useRef(false)
  const skipMicCheck = useRef(false) // "Record anyway": a phone that never reports a level is not blocked
  const [quiet, setQuiet] = useState(false)

  const finish = async (why: 'stopped' | 'limit' | 'interrupted' | 'mic_off') => {
    const m = meta.current
    if (phaseRef.current !== 'recording' || !m) return
    go('saving')
    setQuiet(false)
    setProblem(null)
    let durationMs = 0
    try { durationMs = recorder.getStatus().durationMillis } catch { /* read below */ }
    if (!durationMs) durationMs = Date.now() - startedAt.current
    try { await recorder.stop() } catch { /* keep what was written */ }
    await releaseMic()
    if (why === 'mic_off') {
      discardTemp(recorder.uri)
      await forgetRecording().catch(() => {})
      alarm(true)
      go('idle')
      Alert.alert('Microphone is off or muted', MIC_OFF_TEXT, [
        { text: 'Open settings', onPress: () => { Linking.openSettings().catch(() => {}) } },
        { text: 'Record anyway', onPress: () => { skipMicCheck.current = true; startRef.current() } },
        { text: 'OK', style: 'cancel' },
      ])
      return
    }
    try {
      const uri = recorder.uri
      if (!uri) throw new Error('no file')
      await keepRecording(uri, { ownerId, ...m, durationMs: Math.min(durationMs, MAX_RECORDING_MS),
        quality: qualityOf(heardShare.current.voiced, heardShare.current.total) })
      await forgetRecording().catch(() => {})
      if (why !== 'stopped') alarm(true)
      if (why === 'interrupted') setNotice({ text: 'Recording stopped. What was recorded is saved.', interrupted: true })
      if (why === 'limit') setNotice({ text: `Recording stopped at the ${MAX_RECORDING_MS / 60000}-minute limit and was saved.`, interrupted: false })
      await load()
      runSync(ownerId).catch(() => {})
    } catch {
      alarm(true)
      Alert.alert('Recording', 'The recording could not be saved. You can record again or fill the form by hand.')
    } finally { go('idle') }
  }
  useEffect(() => { finishRef.current = (why) => { finish(why).catch(() => {}) } })

  const start = async () => {
    if (!mode || phaseRef.current !== 'idle') return
    meta.current = { draftId, mode, language, consentId: mode === 'conversation' ? voice.consentId : null }
    setNotice(null)
    go('starting')
    try {
      await ensureMic()
      await recorder.prepareToRecordAsync()
      levels.current = []
      micDone.current = skipMicCheck.current
      setQuiet(false)
      setProblem(null)
      watch.current = newVoiceWatch()
      heardShare.current = { voiced: 0, total: 0 }
      setRs({ durationMillis: 0 })
      // noted before the first sound, so a recording cut off later can still be saved
      if (recorder.uri) await noteRecording({ uri: recorder.uri, ownerId, ...meta.current })
      recorder.record()
      startedAt.current = Date.now()
      // the draft now has content: if the app is closed, it is offered again with this recording
      setVoice({ ...voice, mode })
      go('recording')
    } catch (e) {
      go('idle')
      await releaseMic()
      await forgetRecording().catch(() => {})
      if (e instanceof MicDenied) {
        Alert.alert('Microphone', e.message, [
          { text: 'Open settings', onPress: () => { Linking.openSettings().catch(() => {}) } },
          { text: 'OK', style: 'cancel' },
        ])
      } else Alert.alert('Microphone', 'Recording could not start. Try again.')
    }
  }

  const startRef = useRef(start)
  useEffect(() => { startRef.current = start })

  // every 250 ms while recording, screen on or off: the mic check of the first seconds, then the watch for the voice
  // going missing, and the 10-minute limit
  const tick = () => {
    if (phaseRef.current !== 'recording') return
    let status: { durationMillis: number; metering?: number }
    try { status = recorder.getStatus() } catch { return }
    setRs({ durationMillis: status.durationMillis, metering: status.metering, heard: watch.current.lastVoiceAt > 0 })
    if (status.durationMillis >= MAX_RECORDING_MS) { finishRef.current('limit'); return }
    if (typeof status.metering !== 'number') return
    const sample = { at: Date.now() - startedAt.current, db: status.metering }
    if (!micDone.current) {
      levels.current.push(sample)
      const state = micCheck(levels.current)
      if (state === 'ok') { micDone.current = true; setQuiet(false) }
      else if (state === 'off') { micDone.current = true; finishRef.current('mic_off'); return }
      else setQuiet(state === 'quiet')
    }
    heardShare.current.total++
    if (sample.db > VOICE_DB) heardShare.current.voiced++
    const next = watchVoice(watch.current, sample)
    watch.current = next.watch
    setProblem(next.watch.problem)
    if (next.alarm) alarm(next.watch.problem === 'muted')
  }
  const tickRef = useRef(tick)
  useEffect(() => { tickRef.current = tick })
  useEffect(() => (phase === 'recording' ? startTicking(() => tickRef.current()) : undefined), [phase])

  // leaving New entry for another tab still stops it (the form there starts afresh); the screen turning off does not
  useFocusEffect(useCallback(() => () => { if (phaseRef.current === 'recording') finishRef.current('interrupted') }, []))

  // ------------------------------------------------------------------ playback
  const player = useAudioPlayer(null)
  const ps = useAudioPlayerStatus(player)
  const [loadedUri, setLoadedUri] = useState<string | null>(null)
  const stopPlayback = () => { try { player.pause() } catch { /* not loaded */ } }
  const togglePlay = () => {
    if (!current?.path) return
    if (ps.playing) { player.pause(); return }
    if (loadedUri !== current.path) { player.replace({ uri: current.path }); setLoadedUri(current.path) }
    else if (ps.didJustFinish || (ps.duration > 0 && ps.currentTime >= ps.duration - 0.2)) player.seekTo(0).catch(() => {})
    player.play()
  }

  // ------------------------------------------------------------------ actions on the saved recording
  const remove = async (r: LocalRecording) => {
    stopPlayback()
    setLoadedUri(null)
    await deleteRecording(r)
    await load()
    runSync(ownerId).catch(() => {})
  }
  const confirmDelete = (r: LocalRecording) => Alert.alert('Delete the recording?', 'It is deleted from this phone, and from the server too.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => { remove(r).catch(() => {}) } },
  ])
  const retake = (r: LocalRecording) => Alert.alert('Record again?', 'The current recording will be deleted.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Record again', onPress: () => { remove(r).then(start).catch(() => {}) } },
  ])
  const [retrying, setRetrying] = useState(false)
  const retry = async (r: LocalRecording) => {
    setRetrying(true)
    try { await retryRecording(r.id); await load() } catch { Alert.alert('Not sent', 'The server could not be reached. Try again when you are online.') }
    finally { setRetrying(false) }
  }

  // keep asking while the server works on it (the sync pass itself respects the upload back-off)
  const working = !!current && IN_FLIGHT.includes(current.state)
  useEffect(() => {
    if (!working) return
    const t = setInterval(() => { if (AppState.currentState === 'active') runSync(ownerId).catch(() => {}) }, 5000)
    return () => clearInterval(t)
  }, [working, ownerId])

  // ------------------------------------------------------------------ consent
  const [asking, setAsking] = useState(false)
  const answer = async (decision: 'agreed' | 'declined') => {
    if (!policy) return
    try {
      const id = await recordConsent(ownerId, draftId, decision, policy.recording_consent_notice_version)
      setVoice({ ...voice, mode: 'conversation', consentId: id, consent: decision })
      runSync(ownerId).catch(() => {})
    } catch {
      Alert.alert('Not saved', 'The answer could not be saved on this phone. Try again.')
    } finally { setAsking(false) }
  }

  // ------------------------------------------------------------------ changes made in the card before Fill
  // byField: the edit boxes' text and values picked; snapshot: what byField was when Edit was tapped (null when the
  // card is not in edit mode), so Cancel can put it back
  const [edits, setEdits] = useState<{ recordingId: string | null; byField: Edits; snapshot: Edits | null }>(
    { recordingId: null, byField: {}, snapshot: null })
  const own = (e: typeof edits, recordingId: string) => (e.recordingId === recordingId ? e.byField : {})
  const setEdit = (recordingId: string, field: FieldId, value: string) => setEdits((e) => ({
    recordingId, byField: { ...own(e, recordingId), [field]: value }, snapshot: e.recordingId === recordingId ? e.snapshot : null,
  }))
  const startEdit = (recordingId: string) => setEdits((e) => ({ recordingId, byField: own(e, recordingId), snapshot: own(e, recordingId) }))
  const cancelEdit = () => setEdits((e) => ({ ...e, byField: e.snapshot ?? e.byField, snapshot: null }))
  const endEdit = () => setEdits((e) => ({ ...e, snapshot: null }))

  if (!modes.length && !current) return null

  const recording = phase === 'recording'
  const live = problem ? 'bad' : quiet ? 'quiet' : rs.heard ? 'ok' : 'listening'
  const declined = voice.consent === 'declined'
  const needsConsent = mode === 'conversation' && voice.consent !== 'agreed'
  const canRecord = !!mode && !current && !declined && phase === 'idle'
  const ready = current?.state === 'ready'
  const applicable = !!current && ready && canApply(current.draft_id, draftId, current.late)
  const suggestions = applicable && current ? parseSuggestions(current.suggestions) : []
  const myEdits = edits.recordingId === current?.id ? edits.byField : {}
  const editMode = !!current && edits.recordingId === current.id && edits.snapshot !== null
  const sum = summary(suggestions, values, myEdits)
  const editBlocked = editMode && sum.rows.some((r) => editProblem(r.field, myEdits[r.field] ?? ''))
  const rv = current && review?.recordingId === current.id ? review : null
  const filledCount = rv ? Object.keys(rv.filled).length : 0
  const keptCount = rv ? Object.keys(rv.kept).length : 0
  const pill = current ? PILL[current.state] ?? PILL.unavailable : null
  const playingThis = ps.playing && !!current && loadedUri === current.path

  return (
    <Card style={{ gap: 12 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <T tone="h2">Voice note</T>
        <T tone="small">optional</T>
      </Row>
      <T tone="small">Record, and the form can be filled from what was said. You check every value before you submit.</T>

      {modes.length > 1 && !current && !recording && (
        <View style={st.chips}>
          {modes.map((m) => <Chip key={m} label={MODE_TEXT[m]} selected={mode === m} onPress={() => setVoice({ ...voice, mode: m })} />)}
        </View>
      )}
      {modes.length === 1 && !current && <T tone="label">{MODE_TEXT[modes[0]]}</T>}

      {!current && !recording && !declined && (
        <View>
          <T tone="label">Language spoken</T>
          <View style={st.chips}>
            {LANGUAGES.map((l) => (
              <Chip key={l.code} label={l.label} selected={language === l.code}
                onPress={() => { setVoice({ ...voice, language: l.code }); setLastLang(l.code); kvSet('voice_lang', l.code).catch(() => {}) }} />
            ))}
          </View>
        </View>
      )}

      {declined && !current && (
        <Banner tone="warn" icon="account-cancel-outline">The customer declined recording. Fill the form by hand.</Banner>
      )}
      {declined && !current && <Button title="Ask the customer again" variant="ghost" onPress={() => setAsking(true)} />}

      {canRecord && <ReadyCard compact />}
      {canRecord && needsConsent && (
        <Button title="Ask the customer first" icon="account-voice" variant="secondary" onPress={() => setAsking(true)} />
      )}
      {canRecord && !needsConsent && (
        <Button title="Record" icon="microphone" onPress={start} testID="voice-record" />
      )}
      {phase === 'starting' && <Button title="Starting…" busy onPress={() => {}} />}
      {recording && (
        <View style={st.recBox}>
          <View style={[st.live, { backgroundColor: LIVE[live].bg }]} accessibilityLiveRegion="polite" testID="voice-live">
            <Icon name={LIVE[live].icon} size={30} color={LIVE[live].color} />
            <T style={[st.liveText, { color: LIVE[live].color }]}>{LIVE[live].text}</T>
          </View>
          <Row style={{ gap: 8 }}>
            <View style={st.dot} />
            <T style={st.timer}>{mmss(rs.durationMillis)}</T>
            <T tone="small">of {mmss(MAX_RECORDING_MS)} · {langLabel(language)}</T>
          </Row>
          <View style={st.meter} accessibilityLabel="Microphone level">
            <View style={[st.meterFill, { width: `${Math.round(levelOf(rs.metering) * 100)}%` }]} />
          </View>
          {problem && <Banner tone="error" icon="alert-circle-outline">{PROBLEM_TEXT[problem]}</Banner>}
          {!problem && <T tone="small">You can lock the screen: recording goes on, and the phone beeps if the voice is lost.</T>}
          {quiet && !problem && <T tone="small" style={st.quiet}>Very quiet. Check the mic isn&apos;t covered, and speak closer to the phone.</T>}
          <Button title="Stop" icon="stop" variant="danger" onPress={() => finishRef.current('stopped')} testID="voice-stop" />
        </View>
      )}
      {phase === 'saving' && <Button title="Saving…" busy onPress={() => {}} />}

      {notice && (
        <Banner tone={notice.interrupted ? 'warn' : 'info'} icon="information-outline">{notice.text}</Banner>
      )}
      {notice?.interrupted && current && (
        <Row style={{ gap: 8 }}>
          <Button title="Keep it" variant="secondary" style={{ flex: 1 }} onPress={() => setNotice(null)} />
          <Button title="Record again" style={{ flex: 1 }} onPress={() => { setNotice(null); retake(current) }} />
        </Row>
      )}

      {current && pill && (
        <View style={st.recBox}>
          <Row style={{ justifyContent: 'space-between' }}>
            <Pill text={STATE_TEXT[current.state] ?? current.state} icon={pill.icon} color={pill.color} bg={pill.bg} />
            <T tone="small">{mmss(current.duration_ms)} · {langLabel(current.language)}</T>
          </Row>
          {current.quality && (
            <Banner tone={QUALITY[current.quality].tone} icon={QUALITY[current.quality].icon}>{QUALITY[current.quality].text}</Banner>
          )}
          {current.state === 'saved' && <T tone="small">Saved on this phone. It uploads by itself when you are online.</T>}
          {current.state === 'transcribing' && <T tone="small">You can go on filling the form or submit. There is no need to wait.</T>}
          {current.error_code && ERROR_TEXT[current.error_code] && <T tone="small" style={st.err}>{ERROR_TEXT[current.error_code]}</T>}
          {current.state === 'refused' && current.last_error && <T tone="small" style={st.err}>{current.last_error}</T>}
          <Row style={{ gap: 8, flexWrap: 'wrap' }}>
            {current.path && (
              <Button title={playingThis ? 'Pause' : 'Play'} variant="secondary" style={st.small}
                icon={playingThis ? 'pause' : 'play'} onPress={togglePlay} />
            )}
            {(current.state === 'retry_needed' || current.state === 'unavailable') && (
              <Button title="Try again" icon="refresh" variant="secondary" style={st.small} busy={retrying} onPress={() => { retry(current).catch(() => {}) }} />
            )}
            <Button title="Record again" icon="microphone" variant="secondary" style={st.small} disabled={phase !== 'idle'} onPress={() => retake(current)} />
            <Button title="Delete" icon="delete-outline" variant="ghost" style={st.small} onPress={() => confirmDelete(current)} />
          </Row>
        </View>
      )}

      {ready && current && !applicable && <Banner tone="info" icon="clock-alert-outline">Arrived after submit – not applied.</Banner>}
      {applicable && current && !rv && (
        <View style={{ gap: 10 }}>
          <T tone="h2">Heard in the recording</T>
          {editMode && <T tone="small">Change any value, then tap Fill the form. Empty a box to leave that field out.</T>}
          <View style={st.list}>
            {sum.rows.map((r, i) => (
              <HeardRow key={r.field} row={r} last={i === sum.rows.length - 1}
                text={editMode ? myEdits[r.field] ?? (r.value != null ? pretty(r.field, r.value) : '') : null}
                onText={(text) => setEdit(current.id, r.field, text)}
                onPick={(v) => setEdit(current.id, r.field, pretty(r.field, v))} />
            ))}
          </View>
          {editMode ? (
            <View style={{ gap: 8 }}>
              <Button title="Fill the form" icon="check" disabled={!sum.anyNew || editBlocked}
                onPress={() => { endEdit(); onFill(current.id, suggestions, myEdits) }} testID="voice-fill" />
              <Button title="Cancel" variant="ghost" onPress={cancelEdit} testID="voice-edit-cancel" />
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {sum.anyNew ? (
                <Button title="Fill the form" icon="check" onPress={() => onFill(current.id, suggestions, myEdits)} testID="voice-fill" />
              ) : (
                <T tone="small">{sum.rows.some((r) => r.kind === 'same') ? 'Nothing new to fill in: the form already has these values.' : 'Nothing to fill in was found in the recording.'}</T>
              )}
              <Row style={{ gap: 8 }}>
                <Button title="Edit" icon="pencil-outline" variant="secondary" style={{ flex: 1 }} onPress={() => startEdit(current.id)} testID="voice-edit" />
                <Button title="Not now" variant="ghost" style={{ flex: 1 }} onPress={() => onDismiss(current.id)} />
              </Row>
            </View>
          )}
        </View>
      )}
      {applicable && current && rv?.status === 'filled' && (
        <View style={st.doneBox}>
          <Icon name="check-circle-outline" size={18} color={C.green700} />
          <T tone="small" style={st.doneText}>
            {filledCount
              ? `${filledCount} ${filledCount === 1 ? 'field' : 'fields'} filled from the voice note. Check ${filledCount === 1 ? 'it' : 'them'} below.`
              : 'No empty field to fill.'}
            {keptCount ? ` Your typed ${keptCount === 1 ? 'value was' : 'values were'} kept: tap Use under a field to take the voice value.` : ''}
          </T>
          <Pressable accessibilityRole="button" onPress={onUndo} hitSlop={10} testID="voice-undo">
            <T style={st.link}>Undo</T>
          </Pressable>
        </View>
      )}
      {applicable && current && rv?.status === 'dismissed' && (
        <Row style={{ justifyContent: 'space-between' }}>
          <T tone="small">Suggestions not used.</T>
          <Pressable accessibilityRole="button" onPress={onShow} hitSlop={10}><T style={st.link}>Show</T></Pressable>
        </Row>
      )}

      <Modal visible={asking} transparent animationType="fade" onRequestClose={() => setAsking(false)}>
        <View style={st.backdrop}>
          <View style={st.sheet}>
            <T tone="title">Read this to the customer</T>
            <ScrollView style={{ maxHeight: 260 }}>
              <T style={st.notice}>{policy?.recording_consent_notice}</T>
            </ScrollView>
            <T tone="small">Notice {policy?.recording_consent_notice_version}. Their answer is saved either way.</T>
            <Button title="Customer agreed" icon="check" onPress={() => { answer('agreed').catch(() => {}) }} testID="consent-agreed" />
            <Button title="Customer declined" icon="close" variant="secondary" onPress={() => { answer('declined').catch(() => {}) }} testID="consent-declined" />
            <Button title="Cancel" variant="ghost" onPress={() => setAsking(false)} />
          </View>
        </View>
      </Modal>
    </Card>
  )
}

/**
 * One line of what was heard: the field, the value (or why there is none), what Fill will do with it, the server's note
 * for the agent, and other values that were heard (one tap puts one in). In edit mode the value is an edit box.
 */
function HeardRow({ row, last, text, onText, onPick }: {
  row: SummaryRow
  last: boolean
  /** the edit box's text in edit mode; null shows the value */
  text: string | null
  onText: (text: string) => void
  onPick: (value: string) => void
}) {
  const phone = row.field === 'phone'
  const long = row.field === 'description'
  const problem = text != null ? editProblem(row.field, text) : null
  const filling = row.kind === 'fill' || row.kind === 'kept'
  return (
    <View style={[st.row, last && { borderBottomWidth: 0 }]}>
      <T tone="label" style={st.rowLabel} numberOfLines={2}>{row.label}</T>
      <View style={{ flex: 1, gap: 4 }}>
        {text != null ? (
          <TextInput value={text} onChangeText={onText} maxLength={MAX_LENGTH[row.field]} multiline={long}
            keyboardType={phone ? 'phone-pad' : 'default'} autoCapitalize={row.field === 'person_name' ? 'words' : 'sentences'}
            placeholder={phone ? '10-digit mobile number' : 'Not filled'} placeholderTextColor="#94A3B8"
            style={[st.edit, long && { minHeight: 96, maxHeight: 220, textAlignVertical: 'top' }, problem ? { borderColor: C.roof500 } : null]}
            accessibilityLabel={`${row.label}, as it goes into the form`} testID={`voice-edit-input-${row.field}`} />
        ) : row.value != null
          ? <T style={st.heard} numberOfLines={long ? 4 : 3}>{pretty(row.field, row.value)}</T>
          : <T tone="small">{REASON_TEXT[row.reason ?? 'missing'] ?? 'Not said'}</T>}
        {problem && <T tone="small" style={{ color: C.roof700 }}>{problem}</T>}
        {row.edited && row.value != null && <T tone="small" style={{ color: C.navy600 }}>Changed by you</T>}
        {text != null && row.edited && row.value == null && <T tone="small">Left out</T>}
        {row.kind === 'kept' && <T tone="small">Keeps your text</T>}
        {row.replaces && <T tone="small">Replaces your text</T>}
        {row.kind === 'same' && <T tone="small" style={{ color: C.green700 }}>Already in the form</T>}
        {(row.note || (row.needsCheck && filling)) && (
          <Row style={{ gap: 4, alignItems: 'flex-start' }}>
            <View style={{ marginTop: 2 }}><Icon name="alert-outline" size={13} color={C.amber700} /></View>
            <T tone="small" style={{ color: C.amber700, flexShrink: 1 }}>
              {row.note ?? (phone ? 'Check the number with the customer' : 'Check it with the customer')}
            </T>
          </Row>
        )}
        {row.alternatives.length > 0 && <Others field={row.field} values={row.alternatives} onPick={onPick} />}
      </View>
    </View>
  )
}

/** "Also heard:" and one chip per other value; a tap puts that value in. */
function Others({ field, values, onPick }: { field: FieldId; values: string[]; onPick: (value: string) => void }) {
  return (
    <View style={st.alts}>
      <T tone="small">Also heard:</T>
      {values.map((v) => (
        <Pressable key={v} accessibilityRole="button" accessibilityLabel={`Use ${pretty(field, v)}`} onPress={() => onPick(v)}
          hitSlop={6} style={st.alt} testID={`voice-alt-${field}`}>
          <T style={st.altText} numberOfLines={1}>{pretty(field, v)}</T>
        </Pressable>
      ))}
    </View>
  )
}

/**
 * The lines under a form field: "From voice note – check it" while the field holds what Fill put in (with any other
 * value that was heard one tap away), or "Voice heard: … · Use" for a field the agent had typed differently.
 */
export function VoiceFieldNote({ review, field, value, onUse, onPick }: {
  review: Review | null; field: FieldId; value: string; onUse: () => void; onPick: (value: string) => void
}) {
  const hint = voiceHint(review, field, value)
  if (hint) {
    const color = hint === 'check' ? C.amber700 : C.navy600
    const more = othersFor(review, field, value)
    return (
      <View style={{ gap: 6 }}>
        <Row style={{ gap: 6 }}>
          <Icon name="microphone-outline" size={14} color={color} />
          <T tone="small" style={{ color, flexShrink: 1 }}>
            {hint === 'filled' ? 'From voice note – check it' : field === 'phone' ? 'From voice note – check the number with the customer' : 'From voice note – check it with the customer'}
          </T>
        </Row>
        {more.length > 0 && <Others field={field} values={more} onPick={onPick} />}
      </View>
    )
  }
  const heard = heardFor(review, field, value)
  if (heard == null) return null
  return (
    <Row style={{ gap: 6 }}>
      <Icon name="microphone-outline" size={14} color={C.navy600} />
      <T tone="small" style={{ flexShrink: 1 }} numberOfLines={2}>Voice heard: {pretty(field, heard)}</T>
      <Pressable accessibilityRole="button" accessibilityLabel={`Use ${heard}`} onPress={onUse} hitSlop={10}>
        <T tone="small" style={st.link}>Use</T>
      </Pressable>
    </Row>
  )
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  recBox: { gap: 10, padding: 12, borderRadius: 14, backgroundColor: C.navy50 },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: C.roof500 },
  timer: { fontFamily: F.bold, fontSize: 22, color: C.navy900 },
  live: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 14, borderRadius: 12 },
  liveText: { fontFamily: F.bold, fontSize: 24 },
  meter: { height: 14, borderRadius: 7, backgroundColor: C.navy200, overflow: 'hidden' },
  meterFill: { height: 14, borderRadius: 3, backgroundColor: C.green700 },
  quiet: { color: C.amber700 },
  small: { minHeight: 40, paddingHorizontal: 12, flexGrow: 1 },
  err: { color: C.roof700 },
  list: { borderRadius: 14, borderWidth: 1, borderColor: C.line, paddingHorizontal: 12 },
  row: { flexDirection: 'row', gap: 10, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.line },
  rowLabel: { width: 92 },
  heard: { fontFamily: F.semibold, fontSize: 14, color: C.navy900 },
  doneBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, borderRadius: 14, backgroundColor: C.green50 },
  doneText: { flex: 1, color: C.green700 },
  link: { fontFamily: F.semibold, fontSize: 14, color: C.navy700, textDecorationLine: 'underline' },
  edit: { borderWidth: 1, borderColor: C.outline, borderRadius: 10, backgroundColor: C.white, paddingHorizontal: 10, paddingVertical: 8,
    fontFamily: F.regular, fontSize: 15, color: C.ink },
  alts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  alt: { borderWidth: 1, borderColor: C.navy200, backgroundColor: C.navy50, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  altText: { fontFamily: F.semibold, fontSize: 13, color: C.navy700 },
  backdrop: { flex: 1, backgroundColor: 'rgba(23,21,58,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.white, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 36, gap: 12 },
  notice: { fontFamily: F.medium, fontSize: 16, lineHeight: 24, color: C.navy900 },
})
