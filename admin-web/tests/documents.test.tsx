// Attaching documents from the Branch Manager's screens: several files at once, each its own document under the
// chosen type; a failed file stays in the list to try again. The scan's page-joining is covered by the PDF tests.
import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test, vi } from 'vitest'
// helpers first: it mocks the API module before the dialog imports it
import { calls, handlers, installApiMock } from './helpers'
import { makeQueryClient } from '../src/app/App'
import { DocumentAttachModal } from '../src/features/documents/DocumentAttachModal'
import { jpegInfo, jpegsToPdf } from '../src/utils/pdf'

beforeEach(() => { installApiMock('branch_manager') })

const renderModal = (onClose = vi.fn()) => {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <DocumentAttachModal entryId="e1" entryCode="AHFL90001-20261020" onClose={onClose} />
    </QueryClientProvider>,
  )
  return onClose
}

const pick = (files: File[]) => {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  expect(input.multiple).toBe(true)
  fireEvent.change(input, { target: { files } })
}

test('several PDFs are attached together, one document each, under the chosen type', async () => {
  handlers.post = (url) => ({ data: { id: 'd', url } })
  const onClose = renderModal()

  fireEvent.change(screen.getByLabelText('Document Category'), { target: { value: 'income' } })
  pick([
    new File(['%PDF-1.4 a'], 'statement-jan.pdf', { type: 'application/pdf' }),
    new File(['%PDF-1.4 b'], 'statement-feb.pdf', { type: 'application/pdf' }),
  ])
  expect(screen.getByText('statement-jan.pdf')).toBeInTheDocument()
  expect(screen.getByText('statement-feb.pdf')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Attach 2 documents' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())

  const uploads = calls.filter((c) => c.method === 'post' && c.url === '/entries/e1/documents')
  expect(uploads).toHaveLength(2)
  const names = uploads.map((u) => (u.body as FormData).get('file') as File).map((f) => f.name)
  expect(names).toEqual(['statement-jan.pdf', 'statement-feb.pdf'])
  for (const u of uploads) {
    expect((u.body as FormData).get('category')).toBe('income')
    expect((u.body as FormData).get('sub_type')).toBe('Salary Slip (Last 3 Mo)')
  }
})

test('Others in any group asks for the document name and stores it as the type; PAN card is listed', async () => {
  handlers.post = (url) => ({ data: { id: 'd', url } })
  const onClose = renderModal()

  const types = () => Array.from((screen.getByLabelText('Document Type') as HTMLSelectElement).options).map((o) => o.value)
  expect(types()).toEqual(['Aadhaar Card', 'PAN Card', 'Voter ID', 'Driving License', 'Passport', 'Others'])
  fireEvent.change(screen.getByLabelText('Document Category'), { target: { value: 'other' } })
  expect(types()).toEqual(['Others'])
  pick([new File(['%PDF-1.4 r'], 'ration.pdf', { type: 'application/pdf' })])

  fireEvent.click(screen.getByRole('button', { name: /Attach/ }))
  expect(await screen.findByText('Type the name of the document, for example Ration card')).toBeInTheDocument()
  expect(calls.filter((c) => c.method === 'post')).toHaveLength(0)

  fireEvent.change(screen.getByLabelText('Document name'), { target: { value: '  Ration   card ' } })
  fireEvent.click(screen.getByRole('button', { name: /Attach/ }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  const [upload] = calls.filter((c) => c.method === 'post' && c.url === '/entries/e1/documents')
  expect((upload!.body as FormData).get('category')).toBe('other')
  expect((upload!.body as FormData).get('sub_type')).toBe('Ration card')
})

test('a file the server refuses stays in the list with the reason; the others are attached', async () => {
  handlers.post = (_url, fd: FormData) => {
    if ((fd.get('file') as File).name === 'big.pdf') {
      throw Object.assign(new Error('413'), { response: { data: { detail: 'The file is larger than 15 MB' } } })
    }
    return { data: {} }
  }
  const onClose = renderModal()
  pick([
    new File(['x'], 'ok.pdf', { type: 'application/pdf' }),
    new File(['y'], 'big.pdf', { type: 'application/pdf' }),
  ])
  fireEvent.click(screen.getByRole('button', { name: 'Attach 2 documents' }))

  expect(await screen.findByText(/big\.pdf: The file is larger than 15 MB/)).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.queryByText('ok.pdf')).not.toBeInTheDocument()
  expect(screen.getByText('big.pdf')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Attach Document' })).toBeEnabled()
})

test('scanned pages become one PDF with a page per photo', () => {
  const jpeg = (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3,
    1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xda, 0x00, 0x02, 0xff, 0xd9])
  expect(jpegInfo(jpeg(1200, 1800))).toEqual({ width: 1200, height: 1800, components: 3 })
  const pdf = Array.from(jpegsToPdf([jpeg(1200, 1800), jpeg(1200, 1800)]), (c) => String.fromCharCode(c)).join('')
  expect(pdf).toContain('/Count 2')
  expect(pdf.match(/\/Subtype \/Image/g)).toHaveLength(2)
})
