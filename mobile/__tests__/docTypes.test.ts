import { expect, test } from '@jest/globals'
import { DOC_CATEGORIES, docSubType, OTHERS } from '../src/lib/docTypes'

const types = (group: string) => DOC_CATEGORIES.find((c) => c.value === group)?.subTypes

test('every group ends with Others', () => {
  for (const c of DOC_CATEGORIES) expect(c.subTypes[c.subTypes.length - 1]).toBe(OTHERS)
})

test('loan agreement, cheque / NACH mandate and the certificates are gone; PAN card is back for the checklist', () => {
  expect(types('kyc')).toContain('PAN Card')
  expect(types('application')).toEqual(['Signed Application Form', 'Customer Photograph', OTHERS])
  expect(DOC_CATEGORIES.find((c) => c.value === 'other')).toEqual({ value: 'other', label: 'Others', subTypes: [OTHERS] })
  expect(DOC_CATEGORIES.map((c) => c.value)).toEqual(['kyc', 'income', 'property', 'application', 'other'])
})

test('Others stores the typed name, which is required and up to 100 characters', () => {
  expect(docSubType('Aadhaar Card', '')).toBe('Aadhaar Card')
  expect(docSubType(OTHERS, '  Ration   card ')).toBe('Ration card')
  expect(() => docSubType(OTHERS, '   ')).toThrow('Type the name of the document')
  expect(() => docSubType(OTHERS, 'x'.repeat(101))).toThrow('up to 100 characters')
  expect(docSubType(OTHERS, 'x'.repeat(100))).toHaveLength(100)
})
