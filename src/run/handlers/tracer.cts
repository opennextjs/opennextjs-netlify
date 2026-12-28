import { getTracer as otelGetTracer } from '@netlify/otel'
import { trace } from '@netlify/otel/opentelemetry'
import type { Span } from '@netlify/otel/opentelemetry'

import { getRequestContext, type RequestContext } from './request-context.cjs'

const spanMeta = new WeakMap<Span, { start: number; name: string }>()
const spanCounter = new WeakMap<RequestContext, number>()

function spanHook(span: Span): Span {
  const originalEnd = span.end.bind(span)

  span.end = (endTime) => {
    originalEnd(endTime)

    const meta = spanMeta.get(span)
    if (meta) {
      const requestContext = getRequestContext()
      if (requestContext?.captureServerTiming) {
        const duration = (typeof endTime === 'number' ? endTime : performance.now()) - meta.start

        const serverTiming = requestContext.serverTiming ?? ''
        const currentRequestSpanCounter = spanCounter.get(requestContext) ?? 1

        requestContext.serverTiming = `${serverTiming}${serverTiming.length === 0 ? '' : ', '}s${currentRequestSpanCounter};dur=${duration};desc="${meta.name}"`

        spanCounter.set(requestContext, currentRequestSpanCounter + 1)
      }
    }

    spanMeta.delete(span)
  }

  return span
}

// the callback is the only function argument, whatever its position
function hookCallback<T extends unknown[]>(name: string, restOfArgs: T): T {
  return restOfArgs.map((arg) => {
    if (typeof arg === 'function') {
      return (span: Span) => {
        spanMeta.set(span, { start: performance.now(), name })
        spanHook(span)
        return arg(span)
      }
    }

    return arg
  }) as T
}

type NetlifyOtelTracer = NonNullable<ReturnType<typeof otelGetTracer>>

let tracer: NetlifyOtelTracer | undefined

export function getTracer(): NetlifyOtelTracer | undefined {
  if (tracer) return tracer

  const baseTracer = otelGetTracer('Next.js Runtime')

  if (!baseTracer) return undefined

  // hooks record span timings for the server-timing header
  const startSpan = baseTracer.startSpan.bind(baseTracer)
  baseTracer.startSpan = (
    ...args: Parameters<NetlifyOtelTracer['startSpan']>
  ): ReturnType<NetlifyOtelTracer['startSpan']> => {
    const span = startSpan(...args)
    spanMeta.set(span, { start: performance.now(), name: args[0] })
    return spanHook(span)
  }

  const startActiveSpan = baseTracer.startActiveSpan.bind(baseTracer)

  // @ts-expect-error Target signature provides too few arguments. Expected 4 or more, but got 2.
  baseTracer.startActiveSpan = (
    ...args: Parameters<NetlifyOtelTracer['startActiveSpan']>
  ): ReturnType<NetlifyOtelTracer['startActiveSpan']> => {
    const [name, ...restOfArgs] = args
    return startActiveSpan(name, ...hookCallback(name, restOfArgs))
  }

  // withActiveSpan calls the inner tracer, bypassing the startActiveSpan hook
  const withActiveSpan = baseTracer.withActiveSpan.bind(baseTracer)

  // @ts-expect-error Target signature provides too few arguments. Expected 4 or more, but got 2.
  baseTracer.withActiveSpan = (
    ...args: Parameters<NetlifyOtelTracer['withActiveSpan']>
  ): ReturnType<NetlifyOtelTracer['withActiveSpan']> => {
    const [name, ...restOfArgs] = args
    return withActiveSpan(name, ...hookCallback(name, restOfArgs))
  }

  tracer = baseTracer

  return tracer
}

export function recordWarning(warning: Error, span?: Span) {
  const spanToRecordWarningOn = span ?? trace.getActiveSpan()
  if (!spanToRecordWarningOn) {
    return
  }

  spanToRecordWarningOn.recordException(warning)
  spanToRecordWarningOn.setAttributes({
    severity: 'alert',
    warning: true,
  })
}

export { withActiveSpan } from '@netlify/otel'
