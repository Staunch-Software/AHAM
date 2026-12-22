/** Same categories as the web dashboard's "Attach Document" dialog, so an entry's documents look the same everywhere.
 * Every group ends with Others: the agent then types the document's name, which is stored as its type. */
export const OTHERS = 'Others'
export const MAX_DOC_NAME = 100
export const DOC_CATEGORIES: { value: string; label: string; subTypes: string[] }[] = [
  { value: 'kyc', label: 'KYC Document', subTypes: ['Aadhaar Card', 'PAN Card', 'Voter ID', 'Driving License', 'Passport', OTHERS] },
  { value: 'income', label: 'Income Proof', subTypes: ['Salary Slip (Last 3 Mo)', 'Salary Certificate', 'Bank Statement (1 Yr)', 'Bank Statement (6 Mo)', 'ITR / Form 16', 'Cash Flow / P&L', 'MSME Certificate', 'Business Bills', 'SOA', OTHERS] },
  { value: 'property', label: 'Property Document', subTypes: ['Property Documents', 'Sale Deed / Agreement', 'Sale Agreement', 'Patta / Khata Certificate', 'Encumbrance Certificate (EC)', 'Approved Building Plan', 'Estimation', 'Tax Receipt', 'EB Bill', 'MODTD', OTHERS] },
  { value: 'application', label: 'Application Form', subTypes: ['Signed Application Form', 'Customer Photograph', OTHERS] },
  { value: 'other', label: 'Others', subTypes: [OTHERS] },
]

/** The type stored for a document: the chosen one, or the typed name for Others. Throws a message to show. */
export function docSubType(chosen: string, typedName: string): string {
  if (chosen !== OTHERS) return chosen
  const name = typedName.replace(/\s+/g, ' ').trim()
  if (!name) throw new Error('Type the name of the document, for example Ration card')
  if (name.length > MAX_DOC_NAME) throw new Error(`The document name can be up to ${MAX_DOC_NAME} characters`)
  return name
}
