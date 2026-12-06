import { shutdownTracers, withActiveSpan } from '@netlify/otel'
import { createTracerProvider } from '@netlify/otel/bootstrap'
import { trace } from '@netlify/otel/opentelemetry'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { createRequestContext, runWithRequestContext } from './request-context.cjs'
import { getTracer } from './tracer.cjs'

const noop = () => Promise.resolve()

beforeAll(() => {
  // what the functions bootstrap does for `x-nf-enable-otel` requests
  createTracerProvider({
    serviceName: 'test',
    serviceVersion: 'test',
    deploymentEnvironment: 'test',
    siteUrl: 'https://example.netlify.app',
    siteId: 'site-id',
    siteName: 'site-name',
    spanProcessors: [],
  })
})

afterAll(async () => {
  await shutdownTracers()
  trace.disable()
})

describe('server-timing', () => {
  test('records spans created with withActiveSpan when x-next-debug-logging is set', async () => {
    const requestContext = createRequestContext(
      new Request('https://example.netlify.app', { headers: { 'x-next-debug-logging': '1' } }),
    )

    await runWithRequestContext(requestContext, () =>
      withActiveSpan(getTracer(), 'outer', async () => {
        await withActiveSpan(getTracer(), 'inner', noop)
      }),
    )

    expect(requestContext.serverTiming).toMatch(/desc="inner"/)
    expect(requestContext.serverTiming).toMatch(/desc="outer"/)
  })

  test('does not record spans without x-next-debug-logging', async () => {
    const requestContext = createRequestContext(new Request('https://example.netlify.app'))

    await runWithRequestContext(requestContext, () => withActiveSpan(getTracer(), 'outer', noop))

    expect(requestContext.serverTiming).toBeUndefined()
  })
})
