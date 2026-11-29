import api from './client'

export type HttpFulfillmentSettings = {
  protocolVersion: 1
  label: string
  baseUrl: string
  keyId: string
  supportsCancel: boolean
  allowedInputKeys: string[]
}

export type HttpFulfillmentInstance = {
  id: string
  version: number
  enabled: boolean
  activeRevisionId: string | null
  draft: HttpFulfillmentSettings | null
  tested: boolean
  credentialsConfigured: boolean
  encryptionReady: boolean
  updatedAt: string
}

export type HttpFulfillmentRevision = {
  id: string
  createdAt: string
  settings: HttpFulfillmentSettings | null
}

type Version = { expectedVersion: number }
type Credentials = { secret: string }
type Page<T> = { items: T[]; nextCursor: string | null }
type Activation = HttpFulfillmentInstance & { invalidOfferCount?: number; invalidOfferIds?: number[] }

const base = '/admin/integrations/http-fulfillment'
const instance = (id: string) => `${base}/${encodeURIComponent(id)}`
const idempotent = (key: string) => ({ headers: { 'Idempotency-Key': key } })

export const httpFulfillmentAdminApi = {
  list: async (cursor?: string) =>
    (await api.get<Page<HttpFulfillmentInstance>>(base, { params: { cursor, limit: 30 } })).data,
  get: async (id: string) => (await api.get<HttpFulfillmentInstance>(instance(id))).data,
  create: async (input: { slug: string; settings: HttpFulfillmentSettings; credentials: Credentials }, key: string) =>
    (await api.post<HttpFulfillmentInstance>(base, input, idempotent(key))).data,
  draft: async (id: string, input: Version & { settings: HttpFulfillmentSettings; credentials?: Credentials }, key: string) =>
    (await api.put<HttpFulfillmentInstance>(`${instance(id)}/draft`, input, idempotent(key))).data,
  rotate: async (id: string, input: Version & { keyId: string; credentials: Credentials }, key: string) =>
    (await api.post<HttpFulfillmentInstance>(`${instance(id)}/rotate-secret`, input, idempotent(key))).data,
  probe: async (id: string, input: Version) =>
    (await api.post<HttpFulfillmentInstance>(`${instance(id)}/probe`, input)).data,
  activate: async (id: string, input: Version, key: string) =>
    (await api.post<Activation>(`${instance(id)}/activate`, input, idempotent(key))).data,
  intake: async (id: string, input: Version & { enabled: boolean }, key: string) =>
    (await api.put<HttpFulfillmentInstance>(`${instance(id)}/intake`, input, idempotent(key))).data,
  rewrap: async (id: string, input: Version, key: string) =>
    (await api.post<HttpFulfillmentInstance>(`${instance(id)}/rewrap`, input, idempotent(key))).data,
  revisions: async (id: string, cursor?: string) =>
    (await api.get<Page<HttpFulfillmentRevision>>(`${instance(id)}/revisions`, { params: { cursor, limit: 30 } })).data,
  revision: async (id: string, revisionId: string) =>
    (await api.get<HttpFulfillmentRevision>(`${instance(id)}/revisions/${encodeURIComponent(revisionId)}`)).data,
}
