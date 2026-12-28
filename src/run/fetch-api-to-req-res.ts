import type { OutgoingHttpHeaders } from 'node:http'

import { ComputeJsOutgoingMessage, toReqRes as toInitialReqRes } from '@fastly/http-compute-js'

export { toComputeResponse } from '@fastly/http-compute-js'

/**
 * When Next.js proxies requests externally, it writes the response back as-is.
 * In some cases, this includes Transfer-Encoding: chunked.
 * This triggers behaviour in @fastly/http-compute-js to separate chunks with chunk delimiters, which is not what we want at this level.
 * We want Lambda to control the behaviour around chunking, not this.
 * This workaround removes the Transfer-Encoding header, which makes the library send the response as-is.
 */
const disableFaultyTransferEncodingHandling = (res: ComputeJsOutgoingMessage) => {
  const originalStoreHeader = res._storeHeader
  res._storeHeader = function _storeHeader(firstLine, headers) {
    if (headers) {
      if (Array.isArray(headers)) {
        // eslint-disable-next-line no-param-reassign
        headers = headers.filter(([header]) => header.toLowerCase() !== 'transfer-encoding')
      } else {
        delete (headers as OutgoingHttpHeaders)['transfer-encoding']
      }
    }

    return originalStoreHeader.call(this, firstLine, headers)
  }
}

/**
 * Prevent .appendHeader calls for location header to add duplicate values
 */
const avoidDoubleLocationHeader = (res: ComputeJsOutgoingMessage) => {
  const originalAppendHeader = res.appendHeader
  res.appendHeader = function appendHeader(
    ...args: Parameters<ComputeJsOutgoingMessage['appendHeader']>
  ) {
    if (typeof args[0] === 'string' && (args[0] === 'location' || args[0] === 'Location')) {
      let existing = res.getHeader('location')
      if (typeof existing !== 'undefined') {
        if (!Array.isArray(existing)) {
          existing = [String(existing)]
        }
        if (existing.includes(String(args[1]))) {
          // if we already have that location header - bail early
          // appendHeader should return the target for chaining
          return res
        }
      }
    }
    return originalAppendHeader.apply(this, args)
  }
}

export const toReqRes = (request: Request) => {
  const { req, res } = toInitialReqRes(request)

  // Work around a bug in http-proxy in next@<14.0.2
  Object.defineProperty(req, 'connection', {
    get() {
      return {}
    },
  })
  Object.defineProperty(req, 'socket', {
    get() {
      return {}
    },
    set(value) {
      if (value === null) {
        // ignore Object.destroyer (node:internal/streams/destroy:333:19) setting null
        return
      }
      throw new Error('Unsupported attempt to set socket on request')
    },
  })

  // Node.js reports `writableFinished: true` by the time `finish` is emitted, but
  // @fastly/http-compute-js emits it synchronously in `.end()` while still reporting `false`.
  // Next.js >=16.6.0-canary.38 checks it after `.end()` to decide if it has to wait for `finish`,
  // so without this it would wait forever for an event that was already emitted.
  res.once('finish', () => {
    Object.defineProperty(res, 'writableFinished', { value: true, configurable: true })
  })

  disableFaultyTransferEncodingHandling(res as unknown as ComputeJsOutgoingMessage)
  avoidDoubleLocationHeader(res as unknown as ComputeJsOutgoingMessage)

  return { req, res }
}
