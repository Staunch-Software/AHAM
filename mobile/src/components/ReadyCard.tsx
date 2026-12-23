import { useFocusEffect } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { AppState, View } from 'react-native'
import { VoiceTest } from '@/components/VoiceTest'
import { Button, Card, Icon, Row, T } from '@/components/ui'
import { fix, readDevice } from '@/lib/device'
import { type Problem, problems } from '@/lib/readiness'
import { C, F } from '@/lib/theme'

/** The phone's problems, read again whenever the screen is shown or the app comes back (e.g. from Settings). */
function useProblems() {
  const [list, setList] = useState<Problem[] | null>(null)
  const read = useCallback(() => { readDevice().then((d) => setList(problems(d))).catch(() => {}) }, [])
  useFocusEffect(read)
  useEffect(() => {
    read()
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') read() })
    return () => sub.remove()
  }, [read])
  return { list, read }
}

function ProblemRows({ list, read }: { list: Problem[]; read: () => void }) {
  return (
    <View style={{ gap: 8 }}>
      {list.map((p) => (
        <Row key={p.key} style={{ gap: 8 }}>
          <Icon name={p.must ? 'close-circle' : 'alert'} size={18} color={p.must ? C.roof500 : C.amber700} />
          <T tone="small" style={{ flex: 1, color: p.must ? C.roof700 : C.amber700 }}>{p.text}</T>
          {p.fix && <Button title={p.fix} variant="secondary" style={{ minHeight: 36, paddingHorizontal: 12 }} testID={`fix-${p.key}`}
            onPress={() => { fix(p.key).catch(() => {}).finally(read) }} />}
        </Row>
      ))}
    </View>
  )
}

/**
 * "Ready to record?": the checks and the voice test (Today screen and first sign-in). `compact` is for the Record
 * button: only the problems, and nothing at all when there are none.
 */
export function ReadyCard({ compact = false }: { compact?: boolean }) {
  const { list, read } = useProblems()
  if (!list) return null
  if (compact) return list.length ? <ProblemRows list={list} read={read} /> : null
  return (
    <Card style={{ gap: 10 }}>
      <Row style={{ gap: 8 }}>
        <Icon name={list.some((p) => p.must) ? 'alert-circle' : 'check-circle'} color={list.some((p) => p.must) ? C.roof500 : C.green600} />
        <T style={{ fontFamily: F.semibold, fontSize: 16, color: C.navy900 }}>
          {list.some((p) => p.must) ? 'Not ready to record' : 'Ready to record'}
        </T>
      </Row>
      <ProblemRows list={list} read={read} />
      <VoiceTest onDone={read} />
    </Card>
  )
}
