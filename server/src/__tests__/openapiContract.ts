import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Ajv from 'ajv'
import { expect } from 'vitest'
import type { Response } from 'supertest'

// AG-09: validate real responses against the hand-written OpenAPI document so
// either side drifting fails a test instead of a client.
const spec = JSON.parse(readFileSync(
  fileURLToPath(new URL('../../../docs/superpowers/specs/monexus-api-openapi.json', import.meta.url)),
  'utf8',
)) as { paths: Record<string, Record<string, { responses: Record<string, unknown>; requestBody?: unknown }>> }

// OpenAPI 3.0 allows `nullable` on Schema Objects (including `allOf`/`oneOf`)
// which Ajv only accepts next to `type`; express those as JSON Schema
// `anyOf [schema, null]`. In strict OpenAPI 3.0.3 mode (`ignoreRefSiblings`),
// Reference Objects (`$ref`) drop sibling properties per the OAS 3.0.3 spec so
// `$ref + nullable` cannot mask a non-nullable reference.
function normalizeNullable(node: unknown, ignoreRefSiblings = false): unknown {
  if (Array.isArray(node)) return node.map((item) => normalizeNullable(item, ignoreRefSiblings))
  if (!node || typeof node !== 'object') return node
  const obj = node as Record<string, unknown>
  if (ignoreRefSiblings && typeof obj.$ref === 'string') {
    return { $ref: obj.$ref }
  }
  const { nullable, ...rest } = obj
  const normalized = Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, normalizeNullable(value, ignoreRefSiblings)]),
  )
  if (nullable !== true || 'type' in rest) return nullable === true ? { ...normalized, nullable } : normalized
  return { anyOf: [normalized, { type: 'null' }] }
}

// OpenAPI 3.0 schema objects carry doc-only keywords (example, deprecated, …)
// and formats Ajv does not ship; neither changes the shape being checked.
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false })
ajv.addSchema(normalizeNullable(spec, false) as object, 'openapi')
const strictAjv = new Ajv({ strict: false, allErrors: true, validateFormats: false })
strictAjv.addSchema(normalizeNullable(spec, true) as object, 'openapi')

const pointer = (...segments: string[]) => segments.map(s => s.replaceAll('~', '~0').replaceAll('/', '~1')).join('/')

function validateOpenApiResponse(validator: Ajv, res: Response, method: string, pathTemplate: string) {
  const operation = spec.paths[pathTemplate]?.[method.toLowerCase()]
  expect(operation, `OpenAPI documents ${method} ${pathTemplate}`).toBeDefined()
  const status = String(res.status)
  let response = operation!.responses[status] as { $ref?: string; content?: Record<string, unknown> } | undefined
  expect(response, `OpenAPI documents ${status} for ${method} ${pathTemplate}`).toBeDefined()
  let ref = `#/${pointer('paths', pathTemplate, method.toLowerCase(), 'responses', status)}`
  if (response!.$ref) {
    ref = response!.$ref
    response = ref.slice(2).split('/').reduce<any>((node, key) => node?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], spec)
  }
  expect(response?.content?.['application/json'], `${method} ${pathTemplate} ${status} has a JSON schema`).toBeDefined()
  const validate = validator.getSchema(`openapi${ref}/content/application~1json/schema`)
  expect(validate, 'schema compiles').toBeDefined()
  const valid = validate!(res.body)
  expect(valid, `${method} ${pathTemplate} ${status}: ${validator.errorsText(validate!.errors, { separator: '\n' })}`).toBe(true)
}

export function expectOpenApiResponse(res: Response, method: string, pathTemplate: string) {
  validateOpenApiResponse(ajv, res, method, pathTemplate)
}

/** Validates response under strict OpenAPI 3.0.3 Reference Object rules (ignores `$ref` siblings). */
export function expectStrictOpenApiResponse(res: Response, method: string, pathTemplate: string) {
  validateOpenApiResponse(strictAjv, res, method, pathTemplate)
}

export function getOpenApiSpec() {
  return spec as {
    paths: Record<string, Record<string, { responses: Record<string, unknown>; requestBody?: unknown }>>
    components: { schemas: Record<string, unknown> }
  }
}

export function expectOpenApiRequest(body: unknown, method: string, pathTemplate: string, matches = true) {
  const operation = spec.paths[pathTemplate]?.[method.toLowerCase()]
  expect(operation?.requestBody).toBeDefined()
  const ref = pointer('paths', pathTemplate, method.toLowerCase(), 'requestBody', 'content', 'application/json', 'schema')
  const validate = ajv.getSchema(`openapi#/${ref}`)
  expect(validate, 'request schema compiles').toBeDefined()
  const valid = validate!(body)
  expect(valid, ajv.errorsText(validate!.errors)).toBe(matches)
}
