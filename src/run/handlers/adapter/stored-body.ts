import { Buffer } from 'node:buffer'

// `new Response` throws when one of these gets a body, even an empty one
const NULL_BODY_STATUSES = new Set([204, 205, 304])

/** The body of a stored response, `null` where the method or the status doesn't allow one. */
export function getStoredBody(
  method: string,
  stored: { status?: number; body: string },
): Buffer<ArrayBuffer> | null {
  return method === 'HEAD' || (stored.status && NULL_BODY_STATUSES.has(stored.status))
    ? null
    : Buffer.from(stored.body, 'base64')
}
