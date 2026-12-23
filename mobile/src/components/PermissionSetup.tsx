import { useEffect, useState } from 'react'
import { Modal, ScrollView } from 'react-native'
import { ReadyCard } from '@/components/ReadyCard'
import { Button, T } from '@/components/ui'
import { kvGet, kvSet } from '@/lib/db'
import { askAllPermissions } from '@/lib/device'
import { C } from '@/lib/theme'

const DONE = 'perm_setup_done'

/** Shown once on a phone, after the first sign-in: why the app needs each permission, then asks for all of them. */
export function PermissionSetup() {
  const [step, setStep] = useState<'hidden' | 'explain' | 'check'>('hidden')
  const [asking, setAsking] = useState(false)
  useEffect(() => { kvGet<boolean>(DONE).then((done) => { if (!done) setStep('explain') }).catch(() => {}) }, [])
  const close = () => { setStep('hidden'); kvSet(DONE, true).catch(() => {}) }
  const allow = async () => {
    setAsking(true)
    try { await askAllPermissions() } finally { setAsking(false); setStep('check') }
  }
  if (step === 'hidden') return null
  return (
    <Modal visible animationType="slide" onRequestClose={close}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24, gap: 14, backgroundColor: C.page }}>
        <T tone="title">{step === 'explain' ? 'Set up your phone' : 'Check your phone'}</T>
        {step === 'explain' ? (
          <>
            <T>Microphone: to record the meeting.</T>
            <T>Notifications: to show that a recording is on.</T>
            <T>Location: to mark where the entry was made.</T>
            <T>Camera: to take photos of the meeting.</T>
            <T tone="small">Tap Allow on each question that comes next.</T>
            <Button title="Allow permissions" icon="shield-check-outline" busy={asking} onPress={() => { allow().catch(() => {}) }} testID="setup-allow" />
            <Button title="Not now" variant="ghost" onPress={close} testID="setup-skip" />
          </>
        ) : (
          <>
            <ReadyCard />
            <Button title="Done" icon="check" onPress={close} testID="setup-done" />
          </>
        )}
      </ScrollView>
    </Modal>
  )
}
