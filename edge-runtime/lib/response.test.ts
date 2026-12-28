import { assertEquals } from 'https://deno.land/std@0.175.0/testing/asserts.ts'
import type { Context } from '@netlify/edge-functions'

import { logger } from './logging.ts'
import { buildResponse } from './response.ts'

const createContext = () => {
  const forwarded: Request[] = []
  const context = {
    next: (request: Request) => {
      forwarded.push(request)
      return Promise.resolve(new Response('origin'))
    },
  } as unknown as Context
  return { context, forwarded }
}

const dataRequest = (path: string) => new Request(`https://example.com${path}`)

const deny = () => Response.json({ error: 'denied' }, { status: 401 })
const next = () => new Response(null, { headers: { 'x-middleware-next': '1' } })

Deno.test('buildResponse for data requests', async (t) => {
  await t.step('returns the middleware response', async () => {
    const { context, forwarded } = createContext()
    const response = await buildResponse({
      context,
      isDataReq: true,
      logger,
      request: dataRequest('/_next/data/build-id/secret.json'),
      result: { response: deny(), waitUntil: Promise.resolve() },
    })

    assertEquals(response?.status, 401)
    assertEquals(await response?.json(), { error: 'denied' })
    assertEquals(forwarded.length, 0)
  })

  await t.step('lets a NextResponse.next() data request through unchanged', async () => {
    const { context, forwarded } = createContext()
    await buildResponse({
      context,
      isDataReq: true,
      logger,
      request: dataRequest('/_next/data/build-id/secret.json'),
      result: { response: next(), waitUntil: Promise.resolve() },
    })

    assertEquals(
      forwarded.map((request) => request.url),
      ['https://example.com/_next/data/build-id/secret.json'],
    )
  })

  await t.step('normalizes an aliased data url after NextResponse.next()', async () => {
    const { context, forwarded } = createContext()
    await buildResponse({
      context,
      isDataReq: true,
      logger,
      request: dataRequest('/_next/data/build-id/index/secret.json'),
      result: { response: next(), waitUntil: Promise.resolve() },
    })

    assertEquals(
      forwarded.map((request) => request.url),
      ['https://example.com/_next/data/build-id/secret.json'],
    )
  })
})
