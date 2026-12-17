import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native'
import { Banner, Button, Card, Chip, Field, Icon, T } from '@/components/ui'
import { api, ApiError } from '@/lib/api'
import { updateEntry } from '@/lib/db'
import { type ServerDetail } from '@/lib/entryView'
import { useCached } from '@/lib/remote'
import { CATEGORIES, type CategoryKey, cleanPhone, phoneProblem } from '@/lib/rules'
import { C } from '@/lib/theme'

interface Form { category: CategoryKey; cpSubtype: string | null; name: string; phone: string; purpose: string; description: string }
type Errors = Partial<Record<'category' | 'cpSubtype' | 'name' | 'phone' | 'purpose' | 'description', string | null>>
const SERVER_FIELD: Record<string, keyof Errors> = {
  person_name: 'name', phone: 'phone', category: 'category', cp_subtype_id: 'cpSubtype', purpose: 'purpose', description: 'description',
}

/**
 * The SO corrects an entry the server has accepted, until a caller is assigned to it: who was met, the number, the
 * category, the purpose and the meeting notes. Online only (PATCH /entries/{id}): the server checks again that no
 * caller has it. The Entry ID, the Submit time, the GPS and the photos never change.
 */
export default function EditEntry() {
  const { id, local } = useLocalSearchParams<{ id: string; local?: string }>()
  const subtypes = useCached<{ id: string; label: string }[]>('cp_subtypes', '/cp-subtypes/active')
  const [loaded, setLoaded] = useState<ServerDetail | null>(null)
  const [f, setF] = useState<Form | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [serverErrors, setServerErrors] = useState<Errors>({})
  const [refused, setRefused] = useState<string | null>(null)
  const [alreadyLead, setAlreadyLead] = useState<string | null>(null)

  useEffect(() => {
    api<ServerDetail>('GET', `/entries/${id}`).then((d) => {
      setLoaded(d)
      setF({ category: d.category as CategoryKey, cpSubtype: d.cp_subtype_id ?? null, name: d.person_name, phone: d.phone,
        purpose: d.purpose ?? '', description: d.description ?? '' })
    }).catch((e) => setLoadError((e as Error).message || 'The entry could not be loaded. Check the connection.'))
  }, [id])

  // a new number that is already a converted lead is refused: checked while typing, and again by the server
  const typed = f ? cleanPhone(f.phone) : ''
  const changedPhone = !!f && !!loaded && typed !== loaded.phone
  const phoneOk = !!f && !phoneProblem(f.phone)
  useEffect(() => {
    setAlreadyLead(null)
    if (!changedPhone || !phoneOk) return
    let live = true
    const t = setTimeout(() => {
      api<{ lead: { message: string } | null }>('GET', `/entries/check-phone?phone=${encodeURIComponent(typed)}`)
        .then((r) => { if (live) setAlreadyLead(r.lead?.message ?? null) }).catch(() => {})
    }, 400)
    return () => { live = false; clearTimeout(t) }
  }, [typed, changedPhone, phoneOk])

  if (loadError) return <View style={{ padding: 16 }}><Banner tone="error" icon="cloud-alert">{loadError}</Banner></View>
  if (!f || !loaded) return <View style={{ padding: 16 }}><T tone="small">Loading…</T></View>
  if (!loaded.editable) {
    return (
      <View style={{ padding: 16 }}>
        <Banner tone="warn" icon="lock-outline">{loaded.not_editable_reason || 'This entry can no longer be edited.'}</Banner>
      </View>
    )
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF((x) => (x ? { ...x, [k]: v } : x)); setServerErrors((e) => ({ ...e, [SERVER_FIELD[k] ?? k]: null })) }
  const errors: Errors = {
    cpSubtype: f.category === 'contact_point' && !f.cpSubtype ? 'Choose the CP sub-type' : null,
    name: !f.name.trim() ? 'Enter the name of the person met' : null,
    phone: phoneProblem(f.phone) ?? alreadyLead,
    purpose: !f.purpose.trim() ? 'Write the purpose of the visit' : null,
    description: !f.description.trim() ? 'Write what was discussed in the meeting' : null,
  }
  const valid = Object.values(errors).every((e) => !e)
  const shown = (k: keyof Errors) => errors[k] ?? serverErrors[k] ?? null

  const save = async () => {
    if (!valid || saving) return
    setSaving(true)
    setRefused(null)
    try {
      const out = await api<{ person_name: string; phone: string; category: string }>('PATCH', `/entries/${id}`, {
        body: {
          category: f.category, cp_subtype_id: f.category === 'contact_point' ? f.cpSubtype : null, person_name: f.name.trim(),
          phone: f.phone.trim(), purpose: f.purpose.trim(), description: f.description.trim(),
        },
      })
      // the phone's own copy shows the new values in the lists (its stored request body stays as it was sent)
      if (local) await updateEntry(local, { person_name: out.person_name, phone: out.phone, category: out.category }).catch(() => {})
      router.back()
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && e.detail?.errors) {
        const next: Errors = {}
        for (const x of e.detail.errors as { field: string; message: string }[]) next[SERVER_FIELD[x.field] ?? 'description'] = x.message
        setServerErrors(next)
      } else setRefused((e as Error).message || 'Not saved. Check the connection and try again.')
    } finally { setSaving(false) }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Banner icon="pencil-outline">
          {`${loaded.entry_code}: you can correct this entry until a caller is assigned. The Entry ID, time, GPS and photos stay as they are.`}
        </Banner>
        {refused && <Banner tone="error" icon="alert-circle-outline">{refused}</Banner>}

        <Card>
          <T tone="h2">Who did you meet?</T>
          <View style={st.chips} accessibilityRole="radiogroup">
            {CATEGORIES.map((c) => <Chip key={c.key} label={c.label} hint={c.hint} selected={f.category === c.key}
              onPress={() => setF((x) => (x ? { ...x, category: c.key, cpSubtype: c.key === 'contact_point' ? x.cpSubtype : null } : x))} />)}
          </View>
          {f.category === 'contact_point' && (
            <View style={{ marginTop: 14 }}>
              <T tone="label">CP sub-type</T>
              <View style={[st.chips, { marginTop: 8 }]}>
                {(subtypes.data ?? []).map((s) => <Chip key={s.id} label={s.label} selected={f.cpSubtype === s.id} onPress={() => set('cpSubtype', s.id)} />)}
              </View>
              {shown('cpSubtype') && <T tone="small" style={st.err}>{shown('cpSubtype')}</T>}
            </View>
          )}
          {shown('category') && <T tone="small" style={st.err}>{shown('category')}</T>}
        </Card>

        <Card style={{ gap: 14 }}>
          <Field label="Name of person met" value={f.name} onChangeText={(t) => set('name', t)} autoCapitalize="words" error={shown('name')} />
          <Field label="Mobile (WhatsApp) number" value={f.phone} onChangeText={(t) => set('phone', t)} keyboardType="phone-pad" maxLength={17}
            error={shown('phone')} hint={!errors.phone ? `Saved as ${typed.replace(/(\d{5})(\d{5})/, '$1 $2')}` : undefined}
            right={!errors.phone ? <Icon name="check-circle" color={C.green600} /> : null} />
          <Field label="Purpose of visit" value={f.purpose} onChangeText={(t) => set('purpose', t)} maxLength={150} error={shown('purpose')} />
          <Field label="Meeting discussion" value={f.description} onChangeText={(t) => set('description', t)} multiline maxLength={2000}
            error={shown('description')} />
        </Card>

        <Button title="Save changes" icon="content-save-outline" busy={saving} disabled={!valid} onPress={save} />
        <Button title="Cancel" variant="ghost" onPress={() => router.back()} />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const st = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  err: { color: C.roof700, marginTop: 6 },
})
