import { useAudioPlayer, useAudioPlayerStatus, useAudioRecorder } from 'expo-audio'
import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, View } from 'react-native'
import { Banner, Button, Row, T } from '@/components/ui'
import { alarm, startTicking } from '@/lib/recordingGuard'
import { discardTemp, ensureMic, levelOf, MicDenied, RECORDING_OPTIONS, releaseMic } from '@/lib/recordings'
import { C } from '@/lib/theme'
import { VOICE_DB } from '@/lib/micCheck'

const TEST_MS = 5000

/** Five seconds: speak, hear it back. Catches a muted or covered mic before a customer is in front of the phone. */
export function VoiceTest({ onDone }: { onDone?: () => void }) {
  const recorder = useAudioRecorder(RECORDING_OPTIONS)
  const player = useAudioPlayer(null)
  const playing = useAudioPlayerStatus(player).playing
  const [phase, setPhase] = useState<'idle' | 'recording' | 'heard' | 'silent'>('idle')
  const [level, setLevel] = useState(0)
  const phaseRef = useRef(phase)
  const go = (p: typeof phase) => { phaseRef.current = p; setPhase(p) }
  const peak = useRef(-160)
  const startedAt = useRef(0)
  const uri = useRef<string | null>(null)
  const busy = useRef(false)

  const stop = async (keep: boolean) => {
    if (phaseRef.current !== 'recording') return
    const heard = peak.current > VOICE_DB
    go(!keep ? 'idle' : heard ? 'heard' : 'silent')
    try { await recorder.stop() } catch { /* nothing was recorded */ }
    await releaseMic()
    if (!keep) { discardTemp(recorder.uri); return }
    uri.current = recorder.uri
    if (!heard) alarm(false)
    onDone?.()
  }

  const start = async () => {
    if (busy.current || phaseRef.current === 'recording') return
    busy.current = true
    try {
      try { player.pause() } catch { /* nothing loaded */ }
      discardTemp(uri.current)
      await ensureMic()
      await recorder.prepareToRecordAsync()
      recorder.record()
      peak.current = -160
      startedAt.current = Date.now()
      setLevel(0)
      go('recording')
    } catch (e) {
      await releaseMic()
      Alert.alert('Microphone', e instanceof MicDenied ? e.message : 'The test could not start. Try again.')
    } finally { busy.current = false }
  }

  const tick = () => {
    if (phaseRef.current !== 'recording') return
    let db: number | undefined
    try { db = recorder.getStatus().metering } catch { return }
    // the first reading is always silent on Android
    if (typeof db === 'number' && Date.now() - startedAt.current > 300) { peak.current = Math.max(peak.current, db); setLevel(levelOf(db)) }
    if (Date.now() - startedAt.current >= TEST_MS) stop(true).catch(() => {})
  }
  const tickRef = useRef(tick)
  const stopRef = useRef(stop)
  useEffect(() => { tickRef.current = tick; stopRef.current = stop })
  useEffect(() => (phase === 'recording' ? startTicking(() => tickRef.current()) : undefined), [phase])
  // leaving the screen ends the test, and the test audio is never kept
  useFocusEffect(useCallback(() => () => { stopRef.current(false).catch(() => {}) }, []))
  useEffect(() => () => discardTemp(uri.current), [])

  const play = () => {
    if (!uri.current) return
    player.replace({ uri: uri.current })
    player.play()
  }

  return (
    <View style={{ gap: 8 }}>
      {phase === 'recording' && (
        <>
          <T>Speak now: say your name and today&apos;s date.</T>
          <View style={{ height: 14, borderRadius: 7, backgroundColor: C.navy200, overflow: 'hidden' }}>
            <View style={{ height: 14, width: `${Math.round(level * 100)}%`, backgroundColor: C.green700 }} />
          </View>
        </>
      )}
      {phase === 'silent' && <Banner tone="error" icon="microphone-off">We could not hear your voice. Turn on Microphone access, uncover the mic and try again.</Banner>}
      {phase === 'heard' && <Banner tone="ok" icon="check-circle-outline">We heard you. Play it and check the voice is clear.</Banner>}
      <Row style={{ gap: 8 }}>
        {phase === 'heard' && <Button title={playing ? 'Playing…' : 'Play'} icon="play" variant="secondary" style={{ flex: 1 }} onPress={play} />}
        <Button title={phase === 'recording' ? 'Testing…' : phase === 'idle' ? 'Test my voice (5 seconds)' : 'Test again'}
          icon="microphone" variant="secondary" style={{ flex: 1 }} disabled={phase === 'recording'} onPress={() => { start().catch(() => {}) }} testID="voice-test" />
      </Row>
    </View>
  )
}
