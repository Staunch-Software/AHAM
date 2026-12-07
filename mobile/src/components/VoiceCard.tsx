import { useAudioPlayer, useAudioPlayerStatus, useAudioRecorder, useAudioRecorderState } from 'expo-audio'
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, Modal, ScrollView, StyleSheet, View } from 'react-native'
import { Banner, Button, Card, Chip, Field, type IconName, Pill, Row, T } from '@/components/ui'
import { kvGet, kvSet, type LocalRecording, recordingsOfDraft } from '@/lib/db'
import {
  deleteRecording, ensureMic, ERROR_TEXT, keepRecording, LANGUAGES, MAX_RECORDING_MS, MicDenied, recordConsent,
  RECORDING_OPTIONS, type RecordingPolicy, releaseMic, STATE_TEXT,
} from '@/lib/recordings'
import {
  canApply, type Decision, type DraftValues, parseSuggestions, REASON_TEXT, type Review, type ReviewItem, reviewItems,
} from '@/lib/suggestions'
import { retryRecording, runSync, useSyncStatus } from '@/lib/sync'
import { C, F } from '@/lib/theme'

export type VoiceMode = 'conversation' | 'dictation'
/** What the draft remembers about recording: the chosen mode and language, and the customer's answer to the notice. */
export interface VoiceDraft { mode: VoiceMode | null; language: string | null; consentId: string | null; consent: 'agreed' | 'declined' | null }
export const NO_VOICE: VoiceDraft = { mode: null, language: null, consentId: null, consent: null }

type DecideOpts = { edited?: string; confirmed?: boolean }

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
const MODE_TEXT: Record<VoiceMode, string> = { conversation: 'Customer conversation', dictation: 'My dictation' }
const DECISION_TEXT: Record<Decision, string> = { accepted: 'Accepted', edited: 'Edited', skipped: 'Skipped' }
const IN_FLIGHT = ['saved', 'uploading', 'transcribing']

const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const langLabel = (code: string) => LANGUAGES.find((l) => l.code === code)?.label ?? code

/**
 * Voice notes for one draft, shown only when the lender allows a recording mode. The agent records the customer
 * (after the customer agreed to the notice) or their own dictation; the server transcribes it and suggests values,
 * which the agent accepts, edits or skips one by one. Nothing is filled in by itself, and the form never waits for it.
 */
export function VoiceCard({ ownerId, draftId, values, review, voice, policy, setVoice, onDecide }: {
  ownerId: string
  draftId: string
  values: DraftValues
  review: Review | null
  voice: VoiceDraft
  policy: RecordingPolicy | null
  setVoice: (v: VoiceDraft) => void
  onDecide: (item: ReviewItem, decision: Decision, recordingId: string, opts?: DecideOpts) => void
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
  const finishRef = useRef<(why: 'stopped' | 'limit' | 'interrupted') => void>(() => {})
  const recorder = useAudioRecorder(RECORDING_OPTIONS, (s) => { if (s.hasError) finishRef.current('interrupted') })
  const rs = useAudioRecorderState(recorder, 250)

  const finish = async (why: 'stopped' | 'limit' | 'interrupted') => {
    const m = meta.current
    if (phaseRef.current !== 'recording' || !m) return
    go('saving')
    let durationMs = 0
    try { durationMs = recorder.getStatus().durationMillis } catch { /* read below */ }
    if (!durationMs) durationMs = Date.now() - startedAt.current
    try { await recorder.stop() } catch { /* keep what was written */ }
    await releaseMic()
    try {
      const uri = recorder.uri
      if (!uri) throw new Error('no file')
      await keepRecording(uri, { ownerId, ...m, durationMs: Math.min(durationMs, MAX_RECORDING_MS) })
      if (why === 'interrupted') setNotice({ text: 'Recording stopped when you left the screen. What was recorded is saved.', interrupted: true })
      if (why === 'limit') setNotice({ text: `Recording stopped at the ${MAX_RECORDING_MS / 60000}-minute limit and was saved.`, interrupted: false })
      await load()
      runSync(ownerId).catch(() => {})
    } catch {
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
      recorder.record()
      startedAt.current = Date.now()
      go('recording')
    } catch (e) {
      go('idle')
      await releaseMic()
      Alert.alert('Microphone', e instanceof MicDenied ? e.message : 'Recording could not start. Try again.')
    }
  }

  // stop at the limit, and when the app leaves the screen (a call, another app, the screen turning off)
  useEffect(() => { if (phase === 'recording' && rs.durationMillis >= MAX_RECORDING_MS) finishRef.current('limit') }, [phase, rs.durationMillis])
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s !== 'active' && phaseRef.current === 'recording') finishRef.current('interrupted') })
    return () => sub.remove()
  }, [])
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

  if (!modes.length && !current) return null

  const recording = phase === 'recording'
  const declined = voice.consent === 'declined'
  const needsConsent = mode === 'conversation' && voice.consent !== 'agreed'
  const canRecord = !!mode && !current && !declined && phase === 'idle'
  const ready = current?.state === 'ready'
  const applicable = !!current && ready && canApply(current.draft_id, draftId, current.late)
  const items = applicable && current ? reviewItems(parseSuggestions(current.suggestions), values, review, current.id) : []
  const pill = current ? PILL[current.state] ?? PILL.unavailable : null
  const playingThis = ps.playing && !!current && loadedUri === current.path

  return (
    <Card style={{ gap: 12 }}>
      <Row style={{ justifyContent: 'space-between' }}>
        <T tone="h2">Voice note</T>
        <T tone="small">optional</T>
      </Row>
      <T tone="small">Record, and the form is suggested from what was said. You check every value before it goes in.</T>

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

      {canRecord && needsConsent && (
        <Button title="Ask the customer first" icon="account-voice" variant="secondary" onPress={() => setAsking(true)} />
      )}
      {canRecord && !needsConsent && (
        <Button title="Record" icon="microphone" onPress={start} testID="voice-record" />
      )}
      {phase === 'starting' && <Button title="Starting…" busy onPress={() => {}} />}
      {recording && (
        <View style={st.recBox}>
          <Row style={{ gap: 8 }}>
            <View style={st.dot} />
            <T style={st.timer}>{mmss(rs.durationMillis)}</T>
            <T tone="small">of {mmss(MAX_RECORDING_MS)} · {langLabel(language)}</T>
          </Row>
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
      {applicable && current && (
        <View style={{ gap: 10 }}>
          <T tone="h2">Suggested from the recording</T>
          {items.every((i) => i.suggested == null) && <T tone="small">Nothing to fill in was found in the recording.</T>}
          {items.map((it) => (
            <ReviewRow key={it.field} item={it} onDecide={(dec, opts) => onDecide(it, dec, current.id, opts)} />
          ))}
        </View>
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

/** One field of the review: what the form has, what the recording suggests and the words it came from. */
function ReviewRow({ item, onDecide }: { item: ReviewItem; onDecide: (d: Decision, opts?: DecideOpts) => void }) {
  const [editing, setEditing] = useState<string | null>(null)
  const accept = () => {
    if (!item.needsConfirm) { onDecide('accepted'); return }
    Alert.alert(`Replace the ${item.label.toLowerCase()}?`, `The form already has "${item.current}". Replace it with "${item.suggested}"?`, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Replace', onPress: () => onDecide('accepted', { confirmed: true }) },
    ])
  }
  return (
    <View style={st.item}>
      <Row style={{ justifyContent: 'space-between' }}>
        <T tone="label">{item.label}</T>
        {item.decision && <Pill text={DECISION_TEXT[item.decision]} color={C.navy700} bg={C.navy50} />}
      </Row>
      <T tone="small">In the form: {item.current.trim() ? item.current : 'empty'}</T>
      {item.suggested != null
        ? <T style={st.suggested}>Suggested: {item.suggested}</T>
        : <T tone="small">{REASON_TEXT[item.reason ?? 'missing'] ?? 'Nothing suggested'}</T>}
      {item.excerpt && <T tone="small" style={st.excerpt}>“{item.excerpt}”</T>}
      {item.needsCheck && <T tone="small" style={{ color: C.amber700 }}>Check this value before you accept it.</T>}
      {item.same ? (
        <T tone="small" style={{ color: C.green700 }}>Already in the form</T>
      ) : editing != null ? (
        <View style={{ gap: 8 }}>
          <Field label={`Your ${item.label.toLowerCase()}`} value={editing} onChangeText={setEditing} multiline={item.field === 'description'}
            keyboardType={item.field === 'phone' ? 'phone-pad' : 'default'} />
          <Row style={{ gap: 8 }}>
            <Button title="Use this" icon="check" style={st.small} onPress={() => { onDecide('edited', { edited: editing }); setEditing(null) }} />
            <Button title="Cancel" variant="ghost" style={st.small} onPress={() => setEditing(null)} />
          </Row>
        </View>
      ) : (
        <Row style={{ gap: 8 }}>
          {item.suggested != null && <Button title="Accept" icon="check" style={st.small} onPress={accept} />}
          <Button title="Edit" icon="pencil-outline" variant="secondary" style={st.small} onPress={() => setEditing(item.suggested ?? item.current)} />
          <Button title="Skip" variant="ghost" style={st.small} onPress={() => onDecide('skipped')} />
        </Row>
      )}
    </View>
  )
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  recBox: { gap: 10, padding: 12, borderRadius: 14, backgroundColor: C.navy50 },
  dot: { width: 12, height: 12, borderRadius: 6, backgroundColor: C.roof500 },
  timer: { fontFamily: F.bold, fontSize: 22, color: C.navy900 },
  small: { minHeight: 40, paddingHorizontal: 12, flexGrow: 1 },
  err: { color: C.roof700 },
  item: { gap: 4, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: C.line },
  suggested: { fontFamily: F.semibold, color: C.navy900 },
  excerpt: { fontStyle: 'italic' },
  backdrop: { flex: 1, backgroundColor: 'rgba(23,21,58,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.white, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 24, paddingBottom: 36, gap: 12 },
  notice: { fontFamily: F.medium, fontSize: 16, lineHeight: 24, color: C.navy900 },
})
