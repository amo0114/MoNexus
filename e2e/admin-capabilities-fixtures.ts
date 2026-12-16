import { readFileSync } from 'node:fs'
import type { GVCapabilities } from '../src/types/governance'

const readJson = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
const fixture = readJson('../docs/api/governance-v1/capabilities-operator.json').response as GVCapabilities
const permissionDocument = readJson('../docs/api/governance-v1/permissions.json') as {
  permissions: GVCapabilities['permissions']
}

/** A synthetic operator with known, explicit grants. Not used for legacy-access tests. */
export function currentAdminCapabilities(permissions = permissionDocument.permissions): GVCapabilities {
  return {
    ...fixture,
    permissions,
    features: Object.fromEntries(Object.keys(fixture.features).map(key => [key, false])) as GVCapabilities['features'],
  }
}
