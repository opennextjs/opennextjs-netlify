import type { NextConfigComplete } from 'next/dist/server/config-shared.js'
import { v4 } from 'uuid'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { type FixtureTestContext } from '../../tests/utils/contexts.js'
import { generateRandomObjectID, startMockBlobStore } from '../../tests/utils/helpers.js'

import { createRequestContext, type RequestContext } from './handlers/request-context.cjs'
import { getRewritePublicUrl, setCacheControlHeaders, setVaryHeaders } from './headers.js'

const meta = (value: unknown) => ({ 'x-next-request-meta': JSON.stringify(value) })

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('DEPLOY_ID', ctx.deployID)

  await startMockBlobStore(ctx)
})

describe('headers', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('setVaryHeaders', () => {
    const defaultConfig = {
      basePath: '',
      i18n: null,
    } satisfies Partial<NextConfigComplete>

    const defaultUrl = 'https://example.com'

    describe('should set "netlify-vary" header', () => {
      test('with expected default value', () => {
        const headers = new Headers({ 'x-nextjs-cache': 'HIT' })
        const request = new Request(defaultUrl)
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, defaultConfig)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
        )
      })

      test('with expected vary headers', () => {
        const givenHeaders = {
          vary: 'Accept, Accept-Language',
        }
        const headers = new Headers({ ...givenHeaders, 'x-nextjs-cache': 'HIT' })
        const request = new Request(defaultUrl)
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, defaultConfig)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc|accept|accept-language,cookie=__prerender_bypass|__next_preview_data',
        )
      })

      test('with no languages if i18n config has localeDetection disabled', () => {
        const headers = new Headers({ 'x-nextjs-cache': 'HIT' })
        const request = new Request(defaultUrl)
        const config = {
          ...defaultConfig,
          i18n: {
            localeDetection: false,
            locales: ['en', 'de'],
            defaultLocale: 'default',
          },
        } satisfies Partial<NextConfigComplete>
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
        )
      })

      test('with no languages if path is root index', () => {
        const headers = new Headers({ 'x-nextjs-cache': 'HIT' })
        const request = new Request(`${defaultUrl}/another/path`)
        const config = {
          ...defaultConfig,
          i18n: {
            locales: ['en', 'de'],
            defaultLocale: 'default',
          },
        }
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
        )
      })

      test('with expected languages if i18n config has locales', () => {
        const headers = new Headers({ 'x-nextjs-cache': 'HIT' })
        const request = new Request(defaultUrl)
        const config = {
          ...defaultConfig,
          i18n: {
            locales: ['en', 'de', 'fr'],
            defaultLocale: 'default',
          },
        }
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,language=en|de|fr,cookie=__prerender_bypass|__next_preview_data|NEXT_LOCALE',
        )
      })

      test('with expected languages if i18n config has locales and basePath matches the current path', () => {
        const headers = new Headers({ 'x-nextjs-cache': 'HIT' })
        const request = new Request(`${defaultUrl}/base/path`)
        const config = {
          ...defaultConfig,
          basePath: '/base/path',
          i18n: {
            locales: ['en', 'de', 'fr'],
            defaultLocale: 'default',
          },
        }
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,language=en|de|fr,cookie=__prerender_bypass|__next_preview_data|NEXT_LOCALE',
        )
      })

      test('with user defined Netlify-Vary (catch-all query) being included', () => {
        const headers = new Headers({
          'x-nextjs-cache': 'HIT',
          'Netlify-Vary': 'query,header=x-custom-header,language=es,country=es,cookie=ab_test',
        })
        const request = new Request(`${defaultUrl}/base/path`)
        const config = {
          ...defaultConfig,
          basePath: '/base/path',
          i18n: {
            locales: ['en', 'de', 'fr'],
            defaultLocale: 'default',
          },
        }
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc|x-custom-header,language=en|de|fr|es,cookie=__prerender_bypass|__next_preview_data|NEXT_LOCALE|ab_test,country=es',
        )
      })

      test('with user defined Netlify-Vary (manual query variation) being included', () => {
        const headers = new Headers({
          'x-nextjs-cache': 'HIT',
          'Netlify-Vary':
            'query=item_id|page|per_page,header=x-custom-header,language=es,country=es,cookie=ab_test',
        })
        const request = new Request(`${defaultUrl}/base/path`)
        const config = {
          ...defaultConfig,
          basePath: '/base/path',
          i18n: {
            locales: ['en', 'de', 'fr'],
            defaultLocale: 'default',
          },
        }
        vi.spyOn(headers, 'set')

        setVaryHeaders(headers, request, config)

        expect(headers.set).toBeCalledWith(
          'netlify-vary',
          'query=__nextDataReq|_rsc|item_id|page|per_page,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc|x-custom-header,language=en|de|fr|es,cookie=__prerender_bypass|__next_preview_data|NEXT_LOCALE|ab_test,country=es',
        )
      })
    })

    test('with vary headers provided by Next.js before 15.3.0', () => {
      const headers = new Headers({
        'x-nextjs-cache': 'HIT',
        // before https://github.com/vercel/next.js/pull/77797 Next.js was producing following headers
        Vary: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url',
      })
      const request = new Request(defaultUrl)
      vi.spyOn(headers, 'set')

      setVaryHeaders(headers, request, defaultConfig)

      expect(headers.set).toBeCalledWith(
        'netlify-vary',
        'query=__nextDataReq|_rsc,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
      )
    })

    test('with vary headers provided by Next.js before 15.3.0 and user defined Netlify-vary', () => {
      const headers = new Headers({
        'x-nextjs-cache': 'HIT',
        // before https://github.com/vercel/next.js/pull/77797 Next.js was producing following headers
        Vary: 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url',
        'Netlify-Vary':
          'query=item_id|page|per_page,header=x-custom-header,language=es,country=es,cookie=ab_test',
      })
      const request = new Request(defaultUrl)
      vi.spyOn(headers, 'set')

      setVaryHeaders(headers, request, defaultConfig)

      expect(headers.set).toBeCalledWith(
        'netlify-vary',
        'query=__nextDataReq|_rsc|item_id|page|per_page,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc|x-custom-header,language=es,cookie=__prerender_bypass|__next_preview_data|ab_test,country=es',
      )
    })

    test('keeps a user defined query variation when the response is not from the Next.js cache', () => {
      const headers = new Headers({ 'netlify-vary': 'query=item_id' })
      const request = new Request(`${defaultUrl}/search?item_id=1&utm_source=x`)
      vi.spyOn(headers, 'set')

      setVaryHeaders(headers, request, defaultConfig)

      expect(headers.set).toBeCalledWith(
        'netlify-vary',
        'query=__nextDataReq|_rsc|item_id,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
      )
    })

    test('varies on the whole query when the response is not from the Next.js cache', () => {
      const headers = new Headers({ 'cache-control': 'public, s-maxage=300' })
      const request = new Request(`${defaultUrl}/search?q=a`)
      vi.spyOn(headers, 'set')

      setVaryHeaders(headers, request, defaultConfig)

      expect(headers.set).toBeCalledWith(
        'netlify-vary',
        'query,header=x-nextjs-data|x-next-debug-logging|next-router-prefetch|next-router-segment-prefetch|next-router-state-tree|next-url|rsc,cookie=__prerender_bypass|__next_preview_data',
      )
    })
  })

  describe('getRewritePublicUrl', () => {
    const target = 'https://example.com/internal/abc/target?ref=xyz&added=1'
    const requestId = '01JTESTREQUESTID0000000000'

    test('returns nothing without the meta header', () => {
      const request = new Request(target, { headers: { 'x-nf-request-id': requestId } })

      expect(getRewritePublicUrl(request)).toBeUndefined()
    })

    test('returns the public path with the query merged from the rewrite target when the request id matches', () => {
      const request = new Request(target, {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({ requestID: requestId, publicUrl: 'https://example.com/public/target?ref=xyz' }),
        },
      })

      expect(getRewritePublicUrl(request)?.href).toBe(
        'https://example.com/public/target?ref=xyz&added=1',
      )
    })

    test('ignores meta whose request id does not match', () => {
      const request = new Request(target, {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({ requestID: 'guessed', publicUrl: 'https://example.com/public/target' }),
        },
      })

      expect(getRewritePublicUrl(request)).toBeUndefined()
    })

    test('ignores meta without a request id', () => {
      const request = new Request(target, {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({ publicUrl: 'https://example.com/public/target' }),
        },
      })

      expect(getRewritePublicUrl(request)).toBeUndefined()
    })

    test('ignores a malformed meta header', () => {
      const request = new Request(target, {
        headers: { 'x-nf-request-id': requestId, 'x-next-request-meta': 'not json' },
      })

      expect(getRewritePublicUrl(request)).toBeUndefined()
    })

    test('ignores meta when the platform request id is missing (local dev)', () => {
      const request = new Request(target, {
        headers: meta({ requestID: requestId, publicUrl: 'https://example.com/public/target' }),
      })

      expect(getRewritePublicUrl(request)).toBeUndefined()
    })

    test('keeps the origin of the actual request', () => {
      const request = new Request(target, {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({ requestID: requestId, publicUrl: '//evil.example/public/target' }),
        },
      })

      const publicUrl = getRewritePublicUrl(request)

      expect(publicUrl?.origin).toBe('https://example.com')
      expect(publicUrl?.pathname).toBe('/public/target')
    })

    // Next.js renders page data for a /_next/data public URL, which must not be cached under a page URL
    test.each([
      ['data URL', '/_next/data/build-id/page.json', undefined],
      ['data URL without .json', '/_next/data/build-id/page', undefined],
      ['data URL under a base path', '/base/_next/data/build-id/page.json', '/base'],
    ])('ignores a %s public URL when the target is a page', (_, publicPath, basePath) => {
      const request = new Request(`https://example.com${basePath ?? ''}/en/page`, {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({ requestID: requestId, publicUrl: `https://example.com${publicPath}` }),
        },
      })

      expect(getRewritePublicUrl(request, basePath)).toBeUndefined()
    })

    test('keeps a data public URL when the target is a data URL too', () => {
      const request = new Request('https://example.com/_next/data/build-id/en/page.json', {
        headers: {
          'x-nf-request-id': requestId,
          ...meta({
            requestID: requestId,
            publicUrl: 'https://example.com/_next/data/build-id/page.json',
          }),
        },
      })

      expect(getRewritePublicUrl(request)?.pathname).toBe('/_next/data/build-id/page.json')
    })
  })

  describe('setCacheControlHeaders', () => {
    const defaultUrl = 'https://example.com'

    describe('route handler responses with a specified `revalidate` value', () => {
      test('should not set any headers if "cdn-cache-control" is present', () => {
        const givenHeaders = {
          'cdn-cache-control': 'public, max-age=0, must-revalidate',
        }
        const request = new Request(defaultUrl)
        const response = new Response(null, { headers: givenHeaders })
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(0)
      })

      test('should not set any headers if "netlify-cdn-cache-control" is present', () => {
        const givenHeaders = {
          'netlify-cdn-cache-control': 'public, max-age=0, must-revalidate',
        }
        const request = new Request(defaultUrl)
        const response = new Response(null, { headers: givenHeaders })
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(0)
      })

      test('should mark content as stale if "{netlify-,}cdn-cache-control" is not present and "x-nextjs-cache" is "STALE" (GET)', () => {
        const givenHeaders = {
          'x-nextjs-cache': 'STALE',
        }
        const request = new Request(defaultUrl)
        const response = new Response(null, { headers: givenHeaders })
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(1)
        expect(response.headers.set).toHaveBeenNthCalledWith(
          1,
          'netlify-cdn-cache-control',
          'public, max-age=0, must-revalidate, durable',
        )
      })

      test('should mark content as stale if "{netlify-,}cdn-cache-control" is not present and "x-nextjs-cache" is "STALE" (HEAD)', () => {
        const givenHeaders = {
          'x-nextjs-cache': 'STALE',
        }
        const request = new Request(defaultUrl)
        const response = new Response(null, { headers: givenHeaders })
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(1)
        expect(response.headers.set).toHaveBeenNthCalledWith(
          1,
          'netlify-cdn-cache-control',
          'public, max-age=0, must-revalidate, durable',
        )
      })

      test('should set durable SWC=1yr with 1yr TTL if "{netlify-,}cdn-cache-control" is not present and `revalidate` is `false` (HEAD)', () => {
        const request = new Request(defaultUrl, { method: 'HEAD' })
        const response = new Response()
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(1)
        expect(response.headers.set).toHaveBeenNthCalledWith(
          1,
          'netlify-cdn-cache-control',
          's-maxage=31536000, stale-while-revalidate=31536000, durable',
        )
      })

      test('should set durable SWC=1yr with given TTL if "{netlify-,}cdn-cache-control" is not present and `revalidate` is a number (GET)', () => {
        const request = new Request(defaultUrl)
        const response = new Response()
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: 7200 }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(1)
        expect(response.headers.set).toHaveBeenNthCalledWith(
          1,
          'netlify-cdn-cache-control',
          's-maxage=7200, stale-while-revalidate=31536000, durable',
        )
      })

      test('should set durable SWC=1yr with 1yr TTL if "{netlify-,}cdn-cache-control" is not present and `revalidate` is a number (HEAD)', () => {
        const request = new Request(defaultUrl, { method: 'HEAD' })
        const response = new Response()
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: 7200 }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(1)
        expect(response.headers.set).toHaveBeenNthCalledWith(
          1,
          'netlify-cdn-cache-control',
          's-maxage=7200, stale-while-revalidate=31536000, durable',
        )
      })

      test('should not set any headers on POST request', () => {
        const request = new Request(defaultUrl, { method: 'POST' })
        const response = new Response()
        vi.spyOn(response.headers, 'set')

        const ctx: RequestContext = { ...createRequestContext(), routeHandlerRevalidate: false }
        setCacheControlHeaders(response, request, ctx)

        expect(response.headers.set).toHaveBeenCalledTimes(0)
      })
    })

    test('should not set any headers if "cache-control" is not set and "requestContext.usedFsReadForNonFallback" is not truthy', () => {
      const request = new Request(defaultUrl)
      const response = new Response()
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenCalledTimes(0)
    })

    test('should set permanent, durable "netlify-cdn-cache-control" if "cache-control" is not set and "requestContext.usedFsReadForNonFallback" is truthy', () => {
      const request = new Request(defaultUrl)
      const response = new Response()
      vi.spyOn(response.headers, 'set')

      const requestContext = createRequestContext()
      requestContext.usedFsReadForNonFallback = true

      setCacheControlHeaders(response, request, requestContext)

      expect(response.headers.set).toHaveBeenNthCalledWith(
        1,
        'cache-control',
        'public, max-age=0, must-revalidate',
      )
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'max-age=31536000, durable',
      )
    })

    test('should not set permanent "netlify-cdn-cache-control" if only the query of a 404 ends in .php', () => {
      const request = new Request(`${defaultUrl}/missing?x=.php`)
      const response = new Response(null, { status: 404 })

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.get('netlify-cdn-cache-control')).not.toBe(
        'max-age=31536000, durable',
      )
    })

    test('should set permanent, durable "netlify-cdn-cache-control" if 404 response for URl ending in .php', () => {
      const request = new Request(`${defaultUrl}/admin.php`)
      const response = new Response(null, { status: 404 })
      vi.spyOn(response.headers, 'set')

      const requestContext = createRequestContext()
      requestContext.usedFsReadForNonFallback = true

      setCacheControlHeaders(response, request, requestContext)

      expect(response.headers.set).toHaveBeenNthCalledWith(
        1,
        'cache-control',
        'public, max-age=0, must-revalidate',
      )
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'max-age=31536000, durable',
      )
    })

    test('should not set any headers if "cache-control" is set without x-nextjs-cache and "cdn-cache-control" is present', () => {
      const givenHeaders = {
        'cache-control': 'public, max-age=0, must-revalidate',
        'cdn-cache-control': 'public, max-age=0, must-revalidate',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenCalledTimes(0)
    })

    test('should not set any headers if "cache-control" is set without x-nextjs-cache and "netlify-cdn-cache-control" is present', () => {
      const givenHeaders = {
        'cache-control': 'public, max-age=0, must-revalidate',
        'netlify-cdn-cache-control': 'public, max-age=0, must-revalidate',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenCalledTimes(0)
    })

    test('should set expected headers if "cache-control" is set and "cdn-cache-control" and "netlify-cdn-cache-control" are not present (GET request)', () => {
      const givenHeaders = {
        'cache-control': 'public, max-age=0, must-revalidate',
        'x-nextjs-cache': 'HIT',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenNthCalledWith(
        1,
        'cache-control',
        'public, max-age=0, must-revalidate',
      )
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'public, max-age=0, must-revalidate, durable',
      )
    })

    test('should set expected headers if "cache-control" is set and "cdn-cache-control" and "netlify-cdn-cache-control" are not present (HEAD request)', () => {
      const givenHeaders = {
        'cache-control': 'public, max-age=0, must-revalidate',
        'x-nextjs-cache': 'HIT',
      }
      const request = new Request(defaultUrl, { method: 'HEAD' })
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenNthCalledWith(
        1,
        'cache-control',
        'public, max-age=0, must-revalidate',
      )
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'public, max-age=0, must-revalidate, durable',
      )
    })

    test('should not set any headers on POST request', () => {
      const givenHeaders = {
        'cache-control': 'public, max-age=0, must-revalidate',
      }
      const request = new Request(defaultUrl, { method: 'POST' })
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenCalledTimes(0)
    })

    test('should remove "s-maxage" from "cache-control" header', () => {
      const givenHeaders = {
        'cache-control': 'public, s-maxage=604800',
        'x-nextjs-cache': 'HIT',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenNthCalledWith(1, 'cache-control', 'public')
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'public, s-maxage=604800, durable',
      )
    })

    test('should remove "stale-while-revalidate" from "cache-control" header', () => {
      const givenHeaders = {
        'cache-control': 'max-age=604800, stale-while-revalidate=86400',
        'x-nextjs-cache': 'HIT',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenNthCalledWith(1, 'cache-control', 'max-age=604800')
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        'max-age=604800, stale-while-revalidate=86400, durable',
      )
    })

    test('should set default "cache-control" header if it contains only "s-maxage" and "stale-while-revalidate"', () => {
      const givenHeaders = {
        'cache-control': 's-maxage=604800, stale-while-revalidate=86400',
        'x-nextjs-cache': 'HIT',
      }
      const request = new Request(defaultUrl)
      const response = new Response(null, { headers: givenHeaders })
      vi.spyOn(response.headers, 'set')

      setCacheControlHeaders(response, request, createRequestContext())

      expect(response.headers.set).toHaveBeenNthCalledWith(
        1,
        'cache-control',
        'public, max-age=0, must-revalidate',
      )
      expect(response.headers.set).toHaveBeenNthCalledWith(
        2,
        'netlify-cdn-cache-control',
        's-maxage=604800, stale-while-revalidate=86400, durable',
      )
    })
  })
})
