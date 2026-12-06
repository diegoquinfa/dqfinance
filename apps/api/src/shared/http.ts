import type { Context, Env } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { validator } from 'hono/validator'
import { z } from 'zod'
import { AppError, ERROR_CODES, errorMessage, found, type ErrorCode } from './errors'
import type { Locale } from './locale'

export { AppError, ERROR_CODES, errorMessage, found, type ErrorCode }

/** Renders every error as `{ code, message }`, with the message in the request's language. */
export function onError<E extends Env & { Variables: { locale: Locale } }>(err: Error, c: Context<E>) {
  const locale: Locale = c.get('locale') ?? 'en'
  if (err instanceof AppError) {
    return c.json(
      { code: err.code, message: errorMessage(err.code, locale), issues: err.issues },
      err.status as ContentfulStatusCode,
    )
  }
  console.error(err)
  return c.json({ code: 'internal' as const, message: errorMessage('internal', locale) }, 500)
}

/** Validates a JSON body with a zod schema; invalid input becomes AppError('invalid_input'). */
export const jsonBody = <T extends z.ZodType>(schema: T) =>
  validator('json', (value) => parseOrThrow(schema, value))

/** Validates a multipart form; the file arrives as a File, the rest as strings. */
export const formBody = <T extends z.ZodType>(schema: T) =>
  validator('form', (value) => parseOrThrow(schema, value))

/**
 * Validates query parameters with the use case's own schema. Query values arrive as strings, so
 * number and boolean fields are converted here, at the edge, and schemas keep their real types
 * (which is also what MCP tools advertise to agents).
 */
export const queryParams = <T extends z.ZodObject>(schema: T) =>
  validator('query', (value: Record<string, string | string[]>) => parseOrThrow(schema, coerceQuery(schema, value)))

function coerceQuery(schema: z.ZodObject, query: Record<string, string | string[]>) {
  return Object.fromEntries(
    Object.entries(query).map(([key, raw]) => {
      const value = Array.isArray(raw) ? raw[0] : raw
      const field = schema.shape[key]
      const inner = field instanceof z.ZodOptional ? field.unwrap() : field
      if (inner instanceof z.ZodNumber && value !== '' && !Number.isNaN(Number(value))) return [key, Number(value)]
      if (inner instanceof z.ZodBoolean && (value === 'true' || value === 'false')) return [key, value === 'true']
      return [key, value]
    }),
  )
}

function parseOrThrow<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new AppError('invalid_input', 400, parsed.error.issues)
  return parsed.data
}
