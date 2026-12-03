import { z } from 'zod'

// Validate without rewriting URL strings. Callers that normalize an address do so explicitly.
export const urlSchema = z.string().refine(value => URL.canParse(value), { error: 'Invalid url', abort: true })

const utcDateTime = z.iso.datetime()
const hasIsoDateTime = (value: string) =>
  utcDateTime.safeParse(value.replace(/T(\d{2}:\d{2})Z$/, 'T$1:00Z')).success

// Keep accepting minute precision and compact offsets from existing clients.
// Validate the calendar and time against Zod while returning the original timestamp.
export const utcDateTimeSchema = z.string().refine(hasIsoDateTime, 'Invalid datetime')
export const offsetDateTimeSchema = z.string().refine(
  value => hasIsoDateTime(value.replace(/[+-]\d{2}:?\d{2}$/, 'Z')),
  'Invalid datetime',
)
