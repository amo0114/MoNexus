// add-ai-model-channel-registry (PR 1):
// Fixed zero-business-data synthetic probe projection (`*AiContext.ts` per ai-foundation.md:107).
// Carries ZERO product, order, user, merchant, or credential data.

import { z } from 'zod'
import { markAiSafe, type AiSafe } from '../../lib/ai/safe.js'

export const MODEL_PROBE_SYSTEM_PROMPT =
  'Return strictly the JSON object {"ok":true} matching the provided JSON Schema. Do not include any extra fields or text.'

export const MODEL_PROBE_OUTPUT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', const: true },
  },
}

/** P1-04: Closed strict server-side validator matching MODEL_PROBE_OUTPUT_SCHEMA (zero extra keys). */
export const modelProbeOutputZodSchema = z.object({ ok: z.literal(true) }).strict()

export function isValidStrictProbeOutput(output: unknown): boolean {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return false
  const keys = Object.keys(output as Record<string, unknown>)
  if (keys.length !== 1 || keys[0] !== 'ok') return false
  return modelProbeOutputZodSchema.safeParse(output).success
}

export function buildModelProbeAiContext(): AiSafe<{ probe: 'structured_connectivity_check' }> {
  return markAiSafe({ probe: 'structured_connectivity_check' as const })
}
