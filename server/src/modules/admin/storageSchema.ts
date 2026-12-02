import { z } from 'zod'
import { urlSchema } from '../../lib/schemaFormats.js'
import { STORAGE_PROVIDER_TYPES } from '../../lib/storage/providerPresets.js'

const publicConfigSchema = z.object({
  endpoint: urlSchema,
  region: z.string().min(1).max(64).default('us-east-1'),
  publicBucket: z.string().min(1).max(128),
  privateBucket: z.string().min(1).max(128),
  publicUrlBase: urlSchema.optional().or(z.literal('')).transform(v => (v ? v : undefined)),
  deliveryPublicEndpoint: urlSchema.optional().or(z.literal('')).transform(v => (v ? v : undefined)),
  forcePathStyle: z.boolean().default(true),
})

export const createStorageProviderSchema = z.object({
  type: z.enum(STORAGE_PROVIDER_TYPES),
  name: z.string().min(1).max(80),
  publicConfig: publicConfigSchema,
  accessKey: z.string().min(1).max(256),
  secretKey: z.string().min(1).max(512),
})

export const updateStorageProviderSchema = z.object({
  type: z.enum(STORAGE_PROVIDER_TYPES).optional(),
  name: z.string().min(1).max(80).optional(),
  publicConfig: publicConfigSchema.optional(),
  accessKey: z.string().min(1).max(256).optional(),
  secretKey: z.string().min(1).max(512).optional(),
})

export type CreateStorageProviderInput = z.infer<typeof createStorageProviderSchema>
export type UpdateStorageProviderInput = z.infer<typeof updateStorageProviderSchema>
