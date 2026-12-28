import axios from 'axios'
import {
  AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE,
  isAuthCorrelationIdUnavailableError,
} from '../auth/correlationId'
import { AuthSessionChangedError } from '../auth/sessionContext'

type ApiErrorPayload =
  | string
  | {
      message?: unknown
      code?: unknown
      details?: unknown
    }

type ApiErrorLike = {
  response?: {
    data?: {
      error?: ApiErrorPayload
    }
  }
}

export function getApiErrorCode(error: unknown): string | undefined {
  const apiError = (error as ApiErrorLike | undefined)?.response?.data?.error
  if (typeof apiError === 'object' && apiError !== null && typeof apiError.code === 'string') {
    return apiError.code
  }
  return undefined
}

export function getApiErrorMessage(error: unknown, fallback: string) {
  if (isAuthCorrelationIdUnavailableError(error)) {
    return error.message?.trim() || AUTH_CORRELATION_ID_UNAVAILABLE_MESSAGE
  }

  const apiError = (error as ApiErrorLike | undefined)?.response?.data?.error

  if (typeof apiError === 'string' && apiError.trim()) {
    return apiError
  }

  if (
    typeof apiError === 'object' &&
    apiError !== null &&
    typeof apiError.message === 'string' &&
    apiError.message.trim()
  ) {
    return apiError.message
  }

  return fallback
}

/**
 * The server's message for one field of a VALIDATION_ERROR (e.g. `body.password`), so a
 * form can show the specific reason instead of the generic "参数校验失败".
 */
export function getApiFieldErrorMessage(error: unknown, field: string): string | undefined {
  const apiError = (error as ApiErrorLike | undefined)?.response?.data?.error
  if (typeof apiError !== 'object' || apiError === null || !Array.isArray(apiError.details)) return undefined
  const detail = apiError.details.find((item: unknown) => (
    typeof item === 'object' && item !== null && (item as { field?: unknown }).field === field
  )) as { message?: unknown } | undefined
  return typeof detail?.message === 'string' && detail.message.trim() ? detail.message : undefined
}

/**
 * Extracts multiple field-level validation messages into a key -> message map,
 * normalizing `body.<field>` to `<field>` and filtering by an explicit allowlist
 * so unexpected server details cannot overwrite unrelated form state.
 */
export function getApiFieldErrors(
  error: unknown,
  allowedFields: readonly string[],
): Record<string, string> {
  const apiError = (error as ApiErrorLike | undefined)?.response?.data?.error
  if (typeof apiError !== 'object' || apiError === null || !Array.isArray(apiError.details)) {
    return {}
  }
  const allowed = new Set(allowedFields)
  const out: Record<string, string> = {}
  for (const item of apiError.details) {
    if (typeof item !== 'object' || item === null) continue
    const rawField = (item as { field?: unknown }).field
    const rawMessage = (item as { message?: unknown }).message
    if (typeof rawField !== 'string' || typeof rawMessage !== 'string' || !rawMessage.trim()) continue
    const normalized = rawField.startsWith('body.') ? rawField.slice(5) : rawField
    if (allowed.has(normalized) && !(normalized in out)) {
      out[normalized] = rawMessage.trim()
    }
  }
  return out
}

/** Expected client/session outcomes are not incidents; only server/network failures are reported. */
export function isReportableRequestError(err: unknown): boolean {
  if (
    err instanceof AuthSessionChangedError
    || isAuthCorrelationIdUnavailableError(err)
    || axios.isCancel(err)
  ) return false
  if (axios.isAxiosError(err)) return !err.response || err.response.status >= 500
  return true
}
