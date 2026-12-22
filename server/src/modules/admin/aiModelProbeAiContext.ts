// add-ai-model-channel-registry (PR 1):
// Fixed zero-business-data synthetic probe projection (`*AiContext.ts` per ai-foundation.md:107).
// Carries ZERO product, order, user, merchant, or credential data.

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

export function buildModelProbeAiContext(): AiSafe<{ probe: 'structured_connectivity_check' }> {
  return markAiSafe({ probe: 'structured_connectivity_check' as const })
}
