import type { Context } from '@netlify/edge-functions'

import matchers from './matchers.json' with { type: 'json' }
import nextConfig from './next.config.json' with { type: 'json' }

import { InternalHeaders } from './lib/headers.ts'
import { REQUEST_META_HEADER } from './lib/private-request-meta.ts'
import { logger, LogLevel } from './lib/logging.ts'
import { removeInternalCookieHeader } from './lib/middleware.ts'
import {
  buildNextRequest,
  canonicalizeDataRequest,
  localizeRequest,
  type RequestData,
} from './lib/next-request.ts'
import { buildResponse, type FetchEventResult } from './lib/response.ts'
import { isDataPath } from './lib/util.ts'
import {
  getMiddlewareRouteMatcher,
  searchParamsToUrlQuery,
  type MiddlewareRouteMatch,
} from './lib/routing.ts'

type NextHandler = (params: { request: RequestData }) => Promise<FetchEventResult>

const matchesMiddleware: MiddlewareRouteMatch = getMiddlewareRouteMatcher(matchers || [])

/**
 * Runs a Next.js middleware as a Netlify Edge Function. It translates a web
 * platform Request into a NextRequest instance on the way in, and translates
 * a NextResponse into a web platform Response on the way out.
 *
 * @param request Incoming request
 * @param context Netlify-specific context object
 * @param nextHandler Next.js middleware handler
 */
export async function handleMiddleware(
  request: Request,
  context: Context,
  nextHandler: NextHandler,
) {
  request = canonicalizeDataRequest(request, (nextConfig as RequestData['nextConfig'])?.basePath)
  const url = new URL(request.url)

  // only buildResponse may set this, a client must not be able to pre-populate it (or have
  // middleware copy it into its request header overrides). See lib/private-request-meta.ts
  request.headers.delete(REQUEST_META_HEADER)

  // `next start` marks /_next/data requests as data requests even without the header, do the same.
  // Decided once here, because middleware can replace request headers before buildResponse runs.
  const isDataReq =
    request.headers.has('x-nextjs-data') ||
    isDataPath(url.pathname, (nextConfig as RequestData['nextConfig'])?.basePath)

  const reqLogger = logger
    .withLogLevel(
      request.headers.has(InternalHeaders.NFDebugLogging) ? LogLevel.Debug : LogLevel.Log,
    )
    .withFields({ url_path: url.pathname })
    .withRequestID(request.headers.get(InternalHeaders.NFRequestID))

  const { localizedUrl } = localizeRequest(url, nextConfig)
  // While we have already checked the path when mapping to the edge function,
  // Next.js supports extra rules that we need to check here too, because we
  // might be running an edge function for a path we should not. If we find
  // that's the case, short-circuit the execution.
  if (
    !matchesMiddleware(localizedUrl.pathname, request, searchParamsToUrlQuery(url.searchParams))
  ) {
    reqLogger
      .withFields({
        next_original_url: url,
        next_localized_url: localizedUrl.href,
      })
      .debug('Aborting middleware due to runtime rules')

    return
  }

  const nextRequest = buildNextRequest(request, context, nextConfig)
  if (isDataReq) {
    // Only middleware sees the header. The request forwarded to the origin keeps the client's
    // headers, so the origin handles it the same way as before.
    nextRequest.headers['x-nextjs-data'] = '1'
  }
  try {
    const result = await nextHandler({ request: nextRequest })
    const response = await buildResponse({
      context,
      logger: reqLogger,
      request,
      result,
      nextConfig,
      isDataReq,
    })

    // only after buildResponse, which reads the header to forward the cookies to the origin
    return response ? removeInternalCookieHeader(response) : response
  } catch (error) {
    console.error(error)

    return new Response(error.message, { status: 500 })
  }
}
