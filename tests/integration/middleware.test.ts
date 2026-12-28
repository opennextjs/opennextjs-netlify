import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { v4 } from 'uuid'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { type FixtureTestContext } from '../utils/contexts.js'
import {
  createFixture,
  EDGE_MIDDLEWARE_FUNCTION_NAME,
  EDGE_MIDDLEWARE_SRC_FUNCTION_NAME,
  NODE_MIDDLEWARE_FUNCTION_NAME,
  getNetlifyVaryHeaderNames,
  invokeEdgeFunction,
  invokeFunction,
  invokeFunctionAsRSCRequest,
  runPlugin,
} from '../utils/fixture.js'
import { generateRandomObjectID, isAdapterMode, startMockBlobStore } from '../utils/helpers.js'
import { LocalServer } from '../utils/local-server.js'
import { hasNodeMiddlewareSupport, nextVersionSatisfies } from '../utils/next-version-helpers.mjs'

beforeEach<FixtureTestContext>(async (ctx) => {
  // set for each test a new deployID and siteID
  ctx.deployID = generateRandomObjectID()
  ctx.siteID = v4()
  vi.stubEnv('DEPLOY_ID', ctx.deployID)

  await startMockBlobStore(ctx)
})

for (const {
  edgeFunctionNameRoot,
  edgeFunctionNameSrc,
  expectedRuntime,
  isNodeMiddleware,
  label,
  runPluginConstants,
} of [
  {
    edgeFunctionNameRoot: EDGE_MIDDLEWARE_FUNCTION_NAME,
    edgeFunctionNameSrc: EDGE_MIDDLEWARE_SRC_FUNCTION_NAME,
    expectedRuntime: 'edge-runtime',
    isNodeMiddleware: false,
    label: 'Edge runtime middleware',
  },
  hasNodeMiddlewareSupport()
    ? {
        edgeFunctionNameRoot: NODE_MIDDLEWARE_FUNCTION_NAME,
        edgeFunctionNameSrc: NODE_MIDDLEWARE_FUNCTION_NAME,
        expectedRuntime: 'node',
        isNodeMiddleware: true,
        label: 'Node.js runtime middleware',
        runPluginConstants: { PUBLISH_DIR: '.next-node-middleware' },
      }
    : undefined,
].filter(function isDefined<T>(argument: T | undefined): argument is T {
  return typeof argument !== 'undefined'
})) {
  describe(label, () => {
    test<FixtureTestContext>('should add request/response headers', async (ctx) => {
      await createFixture('middleware', ctx)
      await runPlugin(ctx, runPluginConstants)

      const origin = await LocalServer.run(async (req, res) => {
        expect(req.url).toBe('/test/next')
        expect(req.headers['x-hello-from-middleware-req']).toBe('hello')

        res.write('Hello from origin!')
        res.end()
      })

      ctx.cleanup?.push(() => origin.stop())

      const response = await invokeEdgeFunction(ctx, {
        functions: [edgeFunctionNameRoot],
        origin,
        url: '/test/next',
      })
      const text = await response.text()

      expect(text).toBe('Hello from origin!')
      expect(response.status).toBe(200)
      expect(
        response.headers.get('x-hello-from-middleware-res'),
        'added a response header',
      ).toEqual('hello')
      expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      expect(origin.calls).toBe(1)
    })

    test<FixtureTestContext>('should add request/response headers when using src dir', async (ctx) => {
      await createFixture('middleware-src', ctx)
      await runPlugin(ctx, runPluginConstants)

      const origin = await LocalServer.run(async (req, res) => {
        expect(req.url).toBe('/test/next')
        expect(req.headers['x-hello-from-middleware-req']).toBe('hello')

        res.write('Hello from origin!')
        res.end()
      })

      ctx.cleanup?.push(() => origin.stop())

      const response = await invokeEdgeFunction(ctx, {
        functions: [edgeFunctionNameSrc],
        origin,
        url: '/test/next',
      })

      expect(await response.text()).toBe('Hello from origin!')
      expect(response.status).toBe(200)
      expect(
        response.headers.get('x-hello-from-middleware-res'),
        'added a response header',
      ).toEqual('hello')
      expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      expect(origin.calls).toBe(1)
    })

    describe('redirect', () => {
      test<FixtureTestContext>('should return a redirect response', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          redirect: 'manual',
          url: '/test/redirect',
        })

        ctx.cleanup?.push(() => origin.stop())

        expect(response.status).toBe(307)
        expect(response.headers.get('location'), 'added a location header').toBeTypeOf('string')
        expect(
          new URL(response.headers.get('location') as string, 'http://n').pathname,
          'redirected to the correct path',
        ).toEqual('/other')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(0)
      })

      test<FixtureTestContext>('should return a redirect response with additional headers', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          redirect: 'manual',
          url: '/test/redirect-with-headers',
        })

        ctx.cleanup?.push(() => origin.stop())

        expect(response.status).toBe(307)
        expect(response.headers.get('location'), 'added a location header').toBeTypeOf('string')
        expect(
          new URL(response.headers.get('location') as string, 'http://n').pathname,
          'redirected to the correct path',
        ).toEqual('/other')
        expect(response.headers.get('x-header-from-redirect'), 'hello').toBe('hello')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(0)
      })

      test<FixtureTestContext>('should skip redirect if redirecting to self and ensure response headers are set', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/test/redirect-to-self')

          res.write('Hello from origin!')
          res.end()
        })

        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/test/redirect-to-self',
        })
        const text = await response.text()

        expect(text).toBe('Hello from origin!')
        expect(response.status).toBe(200)
        expect(
          response.headers.get('x-hello-from-middleware-res'),
          'added a response header',
        ).toEqual('hello')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(1)
      })
    })

    // Next.js mirrors cookies into the internal x-middleware-set-cookie header. Unlike set-cookie,
    // it's readable with fetch()/XHR, so it would expose HttpOnly cookie values if it reached the client
    describe('cookies set by middleware', () => {
      const expectCookieWithoutInternalHeader = (response: Response) => {
        const setCookie = response.headers.get('set-cookie')
        expect(setCookie).toContain('session=http-only-value')
        expect(setCookie).toMatch(/;\s*HttpOnly/i)
        expect(response.headers.get('x-middleware-set-cookie')).toBeNull()
        // catches the value leaking through any other header too, e.g. if Next.js renames it
        expect(
          [...response.headers].filter(
            ([name, value]) => name !== 'set-cookie' && value.includes('http-only-value'),
          ),
        ).toEqual([])
      }

      test<FixtureTestContext>('are not exposed in an internal header for responses returned by middleware', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/test/set-cookie/direct',
        })

        expect(await response.json()).toEqual({ ok: true })
        expectCookieWithoutInternalHeader(response)
        expect(origin.calls).toBe(0)
      })

      test<FixtureTestContext>('are not exposed in an internal header for redirects', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          redirect: 'manual',
          url: '/test/set-cookie/redirect',
        })

        expect(response.status).toBe(307)
        expect(new URL(response.headers.get('location') as string, 'http://n').pathname).toBe(
          '/other',
        )
        expectCookieWithoutInternalHeader(response)
        expect(origin.calls).toBe(0)
      })

      test<FixtureTestContext>('are not exposed in an internal header for external rewrites', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const external = await LocalServer.run(async (req, res) => {
          res.write('Hello from external host!')
          res.end()
        })
        ctx.cleanup?.push(() => external.stop())

        const origin = new LocalServer()
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/test/set-cookie/rewrite-external?external-url=http://localhost:${external.port}/some-path`,
        })

        expect(await response.text()).toBe('Hello from external host!')
        expectCookieWithoutInternalHeader(response)
        expect(origin.calls).toBe(0)
      })

      // The internal header is read to forward the cookies to the origin, so it must only be removed
      // after that. Next.js only sets it since 14.2.8.
      for (const { kind, originPath } of [
        { kind: 'next', originPath: '/test/set-cookie/next' },
        { kind: 'rewrite-internal', originPath: '/rewrite-target' },
      ]) {
        test.skipIf(!nextVersionSatisfies('>=14.2.8'))<FixtureTestContext>(
          `are still forwarded to the origin for ${kind}`,
          async (ctx) => {
            await createFixture('middleware', ctx)
            await runPlugin(ctx, runPluginConstants)

            let originRequest: { url?: string; cookies?: string } | undefined
            const origin = await LocalServer.run(async (req, res) => {
              if (isAdapterMode) {
                // Next's render reads the cookies from the internal header itself, and removes it
                // from its response
                originRequest = {
                  url: req.url,
                  cookies: req.headers['x-middleware-set-cookie'] as string | undefined,
                }
              } else {
                originRequest = { url: req.url, cookies: req.headers.cookie }
                // mergeMiddlewareCookies already removed the middleware's own copy, so this checks that
                // the header is also removed from the origin's response returned by the edge function
                res.setHeader(
                  'x-middleware-set-cookie',
                  'session=http-only-value; Path=/; HttpOnly',
                )
              }
              res.write('Hello from origin!')
              res.end()
            })
            ctx.cleanup?.push(() => origin.stop())

            const response = await invokeEdgeFunction(ctx, {
              functions: [edgeFunctionNameRoot],
              origin,
              url: `/test/set-cookie/${kind}`,
            })

            expect(await response.text()).toBe('Hello from origin!')
            expect(originRequest?.url).toBe(originPath)
            expect(originRequest?.cookies).toContain('session=http-only-value')
            expectCookieWithoutInternalHeader(response)
            expect(origin.calls).toBe(1)
          },
        )
      }
    })

    describe('rewrite', () => {
      test<FixtureTestContext>('should rewrite to an external URL', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const external = await LocalServer.run(async (req, res) => {
          const url = new URL(req.url ?? '', 'http://localhost')

          expect(url.pathname).toBe('/some-path')
          expect(url.searchParams.get('from')).toBe('middleware')

          res.write('Hello from external host!')
          res.end()
        })
        ctx.cleanup?.push(() => external.stop())

        const origin = new LocalServer()
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/test/rewrite-external?external-url=http://localhost:${external.port}/some-path`,
        })

        expect(await response.text()).toBe('Hello from external host!')
        expect(response.status).toBe(200)
        expect(external.calls).toBe(1)
        expect(origin.calls).toBe(0)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('rewriting to external URL that redirects should return said redirect', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const external = await LocalServer.run(async (req, res) => {
          res.writeHead(302, {
            location: 'http://example.com/redirected',
          })
          res.end()
        })
        ctx.cleanup?.push(() => external.stop())

        const origin = new LocalServer()
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/test/rewrite-external?external-url=http://localhost:${external.port}/some-path`,
          redirect: 'manual',
        })

        expect(await response.text()).toBe('')

        expect(response.status).toBe(302)
        expect(response.headers.get('location')).toBe('http://example.com/redirected')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should add request/response headers when rewriting to self', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/test/rewrite-to-self')
          expect(req.headers['x-hello-from-middleware-req']).toBe('hello')

          res.write('Hello from origin!')
          res.end()
        })

        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/test/rewrite-to-self',
        })
        const text = await response.text()

        expect(text).toBe('Hello from origin!')
        expect(response.status).toBe(200)
        expect(
          response.headers.get('x-hello-from-middleware-res'),
          'added a response header',
        ).toEqual('hello')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(1)
      })

      test<FixtureTestContext>('should pass the public URL vouched for by the request id to the origin', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/rewrite-target')
          const meta = JSON.parse(req.headers['x-next-request-meta'] as string)
          expect(new URL(meta.publicUrl).pathname).toBe('/test/rewrite-internal')
          expect(meta.requestID).toBe('01JTESTREQUESTID0000000000')

          res.write('Hello from origin!')
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/test/rewrite-internal',
          headers: {
            'x-nf-request-id': '01JTESTREQUESTID0000000000',
            // a client can't pre-populate what the edge sets on rewrite
            'x-next-request-meta': JSON.stringify({
              requestID: 'forged',
              publicUrl: 'https://example.com/forged',
            }),
          },
        })

        expect(await response.text()).toBe('Hello from origin!')
        expect(response.status).toBe(200)
        expect(origin.calls).toBe(1)
      })

      test<FixtureTestContext>('should strip client-sent public URL headers when not rewriting', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/test/next')
          const meta = req.headers['x-next-request-meta'] as string | undefined
          if (process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER) {
            // the resolved route travels in the same header, so adapter middleware sets it on every
            // request - what the client sent still has to be gone
            expect(JSON.parse(meta ?? '{}')).toMatchObject({
              requestID: expect.not.stringMatching('forged'),
              publicUrl: expect.not.stringMatching('example.com'),
            })
          } else {
            expect(meta).toBeUndefined()
          }

          res.write('Hello from origin!')
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/test/next',
          headers: {
            'x-next-request-meta': JSON.stringify({
              requestID: 'forged',
              publicUrl: 'https://example.com/forged',
            }),
          },
        })

        expect(await response.text()).toBe('Hello from origin!')
        expect(response.status).toBe(200)
        expect(origin.calls).toBe(1)
      })
    })

    describe("aborts middleware execution when the matcher conditions don't match the request", () => {
      test<FixtureTestContext>('when the path is excluded', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/_next/data')
          expect(req.headers['x-hello-from-middleware-req']).toBeUndefined()

          res.write('Hello from origin!')
          res.end()
        })

        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/_next/data',
        })

        expect(await response.text()).toBe('Hello from origin!')
        expect(response.status).toBe(200)
        expect(response.headers.has('x-hello-from-middleware-res')).toBeFalsy()
        expect(origin.calls).toBe(1)
      })

      test<FixtureTestContext>('when a request header matches a condition', async (ctx) => {
        await createFixture('middleware-conditions', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.url).toBe('/foo')
          expect(req.headers['x-hello-from-middleware-req']).toBeUndefined()

          res.write('Hello from origin!')
          res.end()
        })

        ctx.cleanup?.push(() => origin.stop())

        // Request 1: Middleware should run because we're not sending the header.
        const response1 = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/foo',
        })

        expect(await response1.text()).toBe('Hello from origin!')
        expect(response1.status).toBe(200)
        expect(response1.headers.has('x-hello-from-middleware-res')).toBeTruthy()
        expect(response1.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(1)

        // Request 2: Middleware should not run because we're sending the header.
        const response2 = await invokeEdgeFunction(ctx, {
          headers: {
            'x-custom-header': 'custom-value',
          },
          functions: [edgeFunctionNameRoot],
          origin,
          url: '/foo',
        })

        expect(await response2.text()).toBe('Hello from origin!')
        expect(response2.status).toBe(200)
        expect(response2.headers.has('x-hello-from-middleware-res')).toBeFalsy()
        expect(origin.calls).toBe(2)
      })

      // the adapter mode edge function runs for every path, middleware matchers are checked in it
      test.skipIf(isAdapterMode)<FixtureTestContext>(
        'should generate edge function patterns matching locales in any letter case',
        async (ctx) => {
          await createFixture('middleware-conditions', ctx)
          await runPlugin(ctx, runPluginConstants)

          const manifest = JSON.parse(
            await readFile(join(ctx.cwd, '.netlify/edge-functions/manifest.json'), 'utf8'),
          )
          const patterns: RegExp[] = manifest.functions
            .filter(({ function: name }: { function: string }) => name === edgeFunctionNameRoot)
            .map(({ pattern }: { pattern: string }) => new RegExp(pattern))

          for (const path of [
            '/hello',
            '/en/hello',
            '/EN/hello',
            '/nL/hello',
            '/api/foo',
            '/FR/api/foo',
            '/_next/data/build-id/EN/hello.json',
          ]) {
            expect(
              patterns.some((pattern) => pattern.test(path)),
              `edge function should match ${path}`,
            ).toBe(true)
          }
          // only locale is matched case-insensitively, rest of the path is case-sensitive
          for (const path of [
            '/invalid/hello',
            '/ens/hello',
            '/about',
            '/HELLO',
            '/EN/HELLO',
            '/API/foo',
            '/EN/API/foo',
          ]) {
            expect(
              patterns.some((pattern) => pattern.test(path)),
              `edge function should not match ${path}`,
            ).toBe(false)
          }
        },
      )

      test<FixtureTestContext>('should handle locale matching correctly', async (ctx) => {
        await createFixture('middleware-conditions', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = await LocalServer.run(async (req, res) => {
          expect(req.headers['x-hello-from-middleware-req']).toBeUndefined()

          res.write('Hello from origin!')
          res.end()
        })

        ctx.cleanup?.push(() => origin.stop())

        for (const path of [
          '/hello',
          '/en/hello',
          '/nl/hello',
          '/nl/about',
          // Next.js matches locales case-insensitively
          '/EN/hello',
          '/Nl/hello',
          // Next.js adds default locale to `/api` paths too before matching middleware
          '/api/foo',
          '/en/api/foo',
          '/EN/api/foo',
          '/FR/api/foo',
        ]) {
          const response = await invokeEdgeFunction(ctx, {
            functions: [edgeFunctionNameRoot],
            origin,
            url: path,
          })
          expect(
            response.headers.has('x-hello-from-middleware-res'),
            `should match ${path}`,
          ).toBeTruthy()
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(await response.text()).toBe('Hello from origin!')
          expect(response.status).toBe(200)
        }

        for (const path of [
          '/invalid/hello',
          '/hello/invalid',
          '/about',
          '/en/about',
          // only locale is matched case-insensitively, rest of the path is case-sensitive
          // TODO(adapter): `@next/routing` matches middleware case-insensitively (unless
          // `caseSensitiveRoutes` is set), so unlike in Next middleware runs for those too
          ...(isAdapterMode ? [] : ['/HELLO', '/EN/HELLO', '/API/foo', '/EN/API/foo']),
        ]) {
          const response = await invokeEdgeFunction(ctx, {
            functions: [edgeFunctionNameRoot],
            origin,
            url: path,
          })
          expect(
            response.headers.has('x-hello-from-middleware-res'),
            `should not match ${path}`,
          ).toBeFalsy()
          expect(await response.text()).toBe('Hello from origin!')
          expect(response.status).toBe(200)
        }
      })
    })

    describe('should run middleware on data requests', () => {
      test<FixtureTestContext>('when `trailingSlash: false`', async (ctx) => {
        await createFixture('middleware', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          redirect: 'manual',
          url: '/_next/data/build-id/test/redirect-with-headers.json',
          headers: {
            'x-nextjs-data': '1',
          },
        })

        ctx.cleanup?.push(() => origin.stop())

        // like `next start`, a /_next/data request is a data request even without the header, so the
        // redirect is left to the client router
        expect(response.status).toBe(307)
        expect(response.headers.get('location'), 'no location header').toBeNull()
        expect(
          new URL(response.headers.get('x-nextjs-redirect') as string, 'http://n').pathname,
          'redirected to the correct path',
        ).toEqual('/other')
        expect(response.headers.get('x-header-from-redirect'), 'hello').toBe('hello')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(0)
      })

      test<FixtureTestContext>('when `trailingSlash: true`', async (ctx) => {
        await createFixture('middleware-trailing-slash', ctx)
        await runPlugin(ctx, runPluginConstants)

        const origin = new LocalServer()
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          redirect: 'manual',
          url: '/_next/data/build-id/test/redirect-with-headers.json',
          headers: {
            'x-nextjs-data': '1',
          },
        })

        ctx.cleanup?.push(() => origin.stop())

        // like `next start`, a /_next/data request is a data request even without the header, so the
        // redirect is left to the client router
        expect(response.status).toBe(307)
        expect(response.headers.get('location'), 'no location header').toBeNull()
        expect(
          new URL(response.headers.get('x-nextjs-redirect') as string, 'http://n').pathname,
          'redirected to the correct path',
        ).toEqual('/other')
        expect(response.headers.get('x-header-from-redirect'), 'hello').toBe('hello')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        expect(origin.calls).toBe(0)
      })
    })

    describe('page router', () => {
      test<FixtureTestContext>('edge api routes should work with middleware', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/api/edge-headers`,
        })
        const res = await response.json()
        expect(res.url).toBe(
          process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER
            ? // trailing slash handling redirect is part of routing in adapter middleware
              // so middleware response is different than standalone handling which offloads this to server handler
              '/api/edge-headers/'
            : '/api/edge-headers',
        )
        expect(response.status).toBe(200)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })
      test<FixtureTestContext>('middleware should rewrite data requests', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          headers: {
            'x-nextjs-data': '1',
          },
          origin,
          url: `/_next/data/build-id/ssr-page.json`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/data/build-id/ssr-page-2.json')
        expect(res.headers['x-nextjs-data']).toBe('1')
        expect(response.status).toBe(200)
        expect(response.headers.get('x-nextjs-rewrite')).toBe('/ssr-page-2/')
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('middleware should rewrite data requests without x-nextjs-data header to data route', async (ctx) => {
        // The rewrite target is the cache key, so routing this to the page would cache JSON as HTML.
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.setHeader('content-type', 'application/json')
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/_next/data/build-id/ssr-page.json`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/data/build-id/ssr-page-2.json')
        expect(response.status).toBe(200)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      for (const [label, headers] of [
        ['with', { 'x-nextjs-data': '1' }],
        ['without', {}],
      ] as const) {
        test<FixtureTestContext>(`middleware replacing request headers keeps data requests ${label} x-nextjs-data header on the data route`, async (ctx) => {
          await createFixture('middleware-pages', ctx)
          await runPlugin(ctx, runPluginConstants)
          const origin = await LocalServer.run(async (req, res) => {
            res.setHeader('content-type', 'application/json')
            res.write(JSON.stringify({ url: req.url, headers: req.headers }))
            res.end()
          })
          ctx.cleanup?.push(() => origin.stop())
          const response = await invokeEdgeFunction(ctx, {
            functions: [edgeFunctionNameRoot],
            headers,
            origin,
            url: `/_next/data/build-id/ssr-page-replaced-request-headers.json`,
          })
          const res = await response.json()
          const url = new URL(res.url, 'http://n/')
          expect(url.pathname).toBe('/_next/data/build-id/ssr-page-2.json')
          expect(response.status).toBe(200)
        })
      }

      for (const [label, url, headers] of [
        ['page request', '/json/', {}],
        [
          'data request with x-nextjs-data header',
          '/_next/data/build-id/json.json',
          { 'x-nextjs-data': '1' },
        ],
        ['data request without x-nextjs-data header', '/_next/data/build-id/json.json', {}],
      ] as const) {
        test<FixtureTestContext>(`should return response produced by middleware for ${label} without calling origin`, async (ctx) => {
          await createFixture('middleware-pages', ctx)
          await runPlugin(ctx, runPluginConstants)
          let originCalls = 0
          const origin = await LocalServer.run(async (req, res) => {
            originCalls++
            res.write(JSON.stringify({ from: 'origin' }))
            res.end()
          })
          ctx.cleanup?.push(() => origin.stop())
          const response = await invokeEdgeFunction(ctx, {
            functions: [edgeFunctionNameRoot],
            headers,
            origin,
            url,
          })
          expect(response.status).toBe(200)
          expect(await response.json()).toEqual({ from: 'middleware' })
          expect(originCalls).toBe(0)
        })
      }

      test<FixtureTestContext>('middleware should leave non-data requests untouched', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/_next/static/build-id/_devMiddlewareManifest.json?foo=1`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/static/build-id/_devMiddlewareManifest.json')
        expect(url.search).toBe('?foo=1')
        expect(res.headers['x-nextjs-data']).toBeUndefined()
        expect(response.status).toBe(200)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should NOT rewrite un-rewritten data requests to page route', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          headers: {
            'x-nextjs-data': '1',
          },
          origin,
          url: `/_next/data/build-id/ssg/hello.json`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/data/build-id/ssg/hello.json')
        expect(res.headers['x-nextjs-data']).toBe('1')
        expect(response.status).toBe(200)

        // there is some middleware handling problem where we are not applying additional response headers
        // set in middleware, so skipping assertion for now
        // expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should NOT rewrite un-rewritten data requests without x-nextjs-data header to page route', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.setHeader('content-type', 'application/json')
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/_next/data/build-id/ssg/hello.json`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/data/build-id/ssg/hello.json')
        // middleware sees it as a data request, but the origin only gets headers the client sent. In
        // adapter mode routing sets the header for the render, like Next's own router does
        expect(res.headers['x-nextjs-data']).toBe(isAdapterMode ? '1' : undefined)
        expect(response.status).toBe(200)
      })

      test<FixtureTestContext>('should preserve query params in rewritten data requests', async (ctx) => {
        await createFixture('middleware-pages', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          headers: {
            'x-nextjs-data': '1',
          },
          origin,
          url: `/_next/data/build-id/blog/first.json?slug=first`,
        })
        const res = await response.json()
        const url = new URL(res.url, 'http://n/')
        expect(url.pathname).toBe('/_next/data/build-id/blog/first.json')
        expect(url.searchParams.get('slug')).toBe('first')
        expect(res.headers['x-nextjs-data']).toBe('1')
        expect(response.status).toBe(200)

        // there is some middleware handling problem where we are not applying additional response headers
        // set in middleware, so skipping assertion for now
        // expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should preserve locale in redirects', async (ctx) => {
        await createFixture('middleware-i18n', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/fr/old-home`,
          redirect: 'manual',
        })
        const url = new URL(response.headers.get('location') ?? '', 'http://n/')
        expect(url.pathname).toBe('/fr/new-home')
        expect(response.status).toBe(307)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should support redirects to default locale without changing path', async (ctx) => {
        await createFixture('middleware-i18n', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())
        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/fr/redirect-to-same-page-but-default-locale`,
          redirect: 'manual',
        })
        const url = new URL(response.headers.get('location') ?? '', 'http://n/')
        expect(url.pathname).toBe('/redirect-to-same-page-but-default-locale')
        expect(response.status).toBe(307)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
      })

      test<FixtureTestContext>('should preserve locale in request.nextUrl', async (ctx) => {
        await createFixture('middleware-i18n', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/json`,
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        const body = await response.json()

        expect(body.requestUrlPathname).toBe('/json')
        expect(body.nextUrlPathname).toBe('/json')
        expect(body.nextUrlLocale).toBe('en')

        const responseEn = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/en/json`,
        })
        expect(responseEn.status).toBe(200)
        expect(responseEn.headers.get('x-runtime')).toEqual(expectedRuntime)
        const bodyEn = await responseEn.json()

        expect(bodyEn.requestUrlPathname).toBe('/json')
        expect(bodyEn.nextUrlPathname).toBe('/json')
        expect(bodyEn.nextUrlLocale).toBe('en')

        const responseFr = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/fr/json`,
        })
        expect(responseFr.status).toBe(200)
        expect(responseFr.headers.get('x-runtime')).toEqual(expectedRuntime)
        const bodyFr = await responseFr.json()

        expect(bodyFr.requestUrlPathname).toBe('/fr/json')
        expect(bodyFr.nextUrlPathname).toBe('/json')
        expect(bodyFr.nextUrlLocale).toBe('fr')
      })

      test<FixtureTestContext>('should preserve locale in request.nextUrl for api paths', async (ctx) => {
        await createFixture('middleware-i18n', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(JSON.stringify({ url: req.url }))
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())

        for (const { url, requestUrlPathname, nextUrlPathname, nextUrlLocale } of [
          {
            url: '/api/json',
            requestUrlPathname: '/api/json',
            nextUrlPathname: '/api/json',
            nextUrlLocale: 'en',
          },
          {
            url: '/en/api/json',
            requestUrlPathname: '/api/json',
            nextUrlPathname: '/api/json',
            nextUrlLocale: 'en',
          },
          // API routes are not localized (Next.js serves 404 for `/fr/api/*`), current behavior
          // is that locale is stripped from request url passed to middleware and default locale is used
          {
            url: '/fr/api/json',
            requestUrlPathname: '/api/json',
            nextUrlPathname: '/api/json',
            nextUrlLocale: 'en',
          },
        ]) {
          const response = await invokeEdgeFunction(ctx, {
            functions: [edgeFunctionNameRoot],
            origin,
            url,
          })
          expect(response.status, url).toBe(200)
          expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
          expect(await response.json(), url).toEqual({
            requestUrlPathname,
            nextUrlPathname,
            nextUrlLocale,
          })
        }
      })

      test<FixtureTestContext>('should preserve locale in request.nextUrl with skipMiddlewareUrlNormalize', async (ctx) => {
        await createFixture('middleware-i18n-skip-normalize', ctx)
        await runPlugin(ctx, runPluginConstants)
        const origin = await LocalServer.run(async (req, res) => {
          res.write(
            JSON.stringify({
              url: req.url,
              headers: req.headers,
            }),
          )
          res.end()
        })
        ctx.cleanup?.push(() => origin.stop())

        const response = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/json`,
        })
        expect(response.status).toBe(200)
        expect(response.headers.get('x-runtime')).toEqual(expectedRuntime)
        const body = await response.json()

        expect(body.requestUrlPathname).toBe('/json')
        expect(body.nextUrlPathname).toBe('/json')
        expect(body.nextUrlLocale).toBe('en')

        const responseEn = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/en/json`,
        })
        expect(responseEn.status).toBe(200)
        expect(responseEn.headers.get('x-runtime')).toEqual(expectedRuntime)
        const bodyEn = await responseEn.json()

        expect(bodyEn.requestUrlPathname).toBe('/en/json')
        expect(bodyEn.nextUrlPathname).toBe('/json')
        expect(bodyEn.nextUrlLocale).toBe('en')

        const responseFr = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/fr/json`,
        })
        expect(responseFr.status).toBe(200)
        expect(responseFr.headers.get('x-runtime')).toEqual(expectedRuntime)
        const bodyFr = await responseFr.json()

        expect(bodyFr.requestUrlPathname).toBe('/fr/json')
        expect(bodyFr.nextUrlPathname).toBe('/json')
        expect(bodyFr.nextUrlLocale).toBe('fr')

        const responseData = await invokeEdgeFunction(ctx, {
          functions: [edgeFunctionNameRoot],
          origin,
          url: `/_next/data/build_id/en/dynamic/test.json?slug=test`,
        })

        expect(
          responseData.headers.get('x-next-url-pathname'),
          'nextUrl.pathname should not be normalized due to skipMiddlewareUrlNormalize',
        ).toEqual('/_next/data/build_id/en/dynamic/test.json')
      })
    })

    if (isNodeMiddleware) {
      describe('Node.js Middleware specific', () => {
        test<FixtureTestContext>('should fail to deploy when using unsupported C++ Addons with meaningful message about limitation', async (ctx) => {
          await createFixture('middleware-node-unsupported-cpp-addons', ctx)

          const runPluginPromise = runPlugin(ctx)

          await expect(
            runPluginPromise,
            'error message should describe error cause',
          ).rejects.toThrow('Usage of unsupported C++ Addon(s) found in Node.js Middleware')
          await expect(
            runPluginPromise,
            'error message should mention c++ addons (.node) file names to help finding the package(s) that contain them',
          ).rejects.toThrow(/node_modules\/bcrypt\/.*\.node/)
          await expect(
            runPluginPromise,
            'link to documentation should be provided',
          ).rejects.toThrow(
            'https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/#limitations',
          )
        })
      })

      describe('Proxy specific', () => {
        test.skipIf(!nextVersionSatisfies('>=16.0.0-alpha.0'))<FixtureTestContext>(
          'skipProxyUrlNormalize in proxy.ts is supported',
          async (ctx) => {
            await createFixture('proxy-i18n-skip-normalize', ctx)
            await runPlugin(ctx)
            const origin = await LocalServer.run(async (req, res) => {
              res.write(
                JSON.stringify({
                  url: req.url,
                  headers: req.headers,
                }),
              )
              res.end()
            })
            ctx.cleanup?.push(() => origin.stop())

            const responseData = await invokeEdgeFunction(ctx, {
              functions: [edgeFunctionNameRoot],
              origin,
              url: `/_next/data/build_id/en/dynamic/test.json`,
            })

            expect(
              responseData.headers.get('x-next-url-pathname'),
              'nextUrl.pathname should not be normalized due to skipProxyUrlNormalize',
            ).toEqual('/_next/data/build_id/en/dynamic/test.json')
          },
        )
      })
    }
  })
}

// test.skipIf(!nextVersionSatisfies('>=15.2.0'))<FixtureTestContext>(
//   'should throw an Not Supported error when node middleware is used',
// async (ctx) => {
//   await createFixture('middleware-node', ctx)

//   const runPluginPromise = runPlugin(ctx)

//   await expect(runPluginPromise).rejects.toThrow('Node.js middleware is not yet supported.')
//   await expect(runPluginPromise).rejects.toThrow(
//     'Future @netlify/plugin-nextjs release will support node middleware with following limitations:',
//   )
//   await expect(runPluginPromise).rejects.toThrow(
//     ' - usage of C++ Addons (https://nodejs.org/api/addons.html) not supported (for example `bcrypt` npm module will not be supported, but `bcryptjs` will be supported)',
//   )
//   await expect(runPluginPromise).rejects.toThrow(
//     ' - usage of Filesystem (https://nodejs.org/api/fs.html) not supported',
//   )
// },
// )

test<FixtureTestContext>('cookies set by edge runtime API routes are not exposed in an internal header', async (ctx) => {
  await createFixture('middleware-pages', ctx)
  await runPlugin(ctx)

  const response = await invokeFunction(ctx, { url: '/api/edge-set-cookie/' })

  expect(response.statusCode).toBe(200)
  expect(response.headers['set-cookie']).toContain('session=http-only-value')
  expect(response.headers['set-cookie']).toMatch(/;\s*HttpOnly/i)
  expect(response.headers['x-middleware-set-cookie']).toBeUndefined()
  expect(
    Object.entries(response.headers).filter(
      ([name, value]) => name !== 'set-cookie' && String(value).includes('http-only-value'),
    ),
  ).toEqual([])
})

describe('public URL of a middleware rewrite in the server handler', () => {
  const requestId = '01JTESTREQUESTID0000000000'
  const target = '/api/echo-url?added=1'
  const publicUrl = 'https://example.netlify/test/public-prefix/echo?ref=xyz'

  // Route Handlers derive request.url from initURL since https://github.com/vercel/next.js/pull/80008
  // Standalone only: in adapter mode the edge function always sends its routing result along with the
  // public URL, the server handler never routes a request the edge function already rewrote.
  test.skipIf(
    !nextVersionSatisfies('>=15.4.0') || Boolean(process.env.NETLIFY_NEXT_EXPERIMENTAL_ADAPTER),
  )<FixtureTestContext>(
    'is used as request.url when vouched for by the request id',
    async (ctx) => {
      await createFixture('middleware', ctx)
      await runPlugin(ctx)

      const response = await invokeFunction(ctx, {
        url: target,
        headers: {
          'x-nf-request-id': requestId,
          'x-next-request-meta': JSON.stringify({ requestID: requestId, publicUrl }),
        },
      })

      expect(response.statusCode).toBe(200)
      const url = new URL(JSON.parse(response.body).url)
      expect(url.pathname).toBe('/test/public-prefix/echo')
      expect(url.search).toBe('?ref=xyz&added=1')
    },
  )

  test<FixtureTestContext>('is ignored when the request id does not match', async (ctx) => {
    await createFixture('middleware', ctx)
    await runPlugin(ctx)

    const response = await invokeFunction(ctx, {
      url: target,
      headers: {
        'x-nf-request-id': requestId,
        'x-next-request-meta': JSON.stringify({ requestID: 'guessed', publicUrl }),
      },
    })

    expect(response.statusCode).toBe(200)
    const url = new URL(JSON.parse(response.body).url)
    expect(url.pathname).toBe('/api/echo-url')
    expect(url.search).toBe('?added=1')
  })
})

// The edge function routes when the app has middleware, the server handler when nothing ran in front
// of it. Both go through the shared `resolve()`/`answerWithoutCompute()`, so what routing answers on
// its own (no output invoked) must come out the same from either.
describe.skipIf(!isAdapterMode)(
  'routing answers from the edge function and the server handler',
  () => {
    test<FixtureTestContext>('agree on redirects and unmatched data requests', async (ctx) => {
      await createFixture('middleware-pages', ctx)
      await runPlugin(ctx)

      const origin = await LocalServer.run(async (_req, res) => {
        res.write('origin')
        res.end()
      })
      ctx.cleanup?.push(() => origin.stop())

      for (const url of ['/redirect-1', '/_next/data/build-id/does/not/exist.json']) {
        const edge = await invokeEdgeFunction(ctx, {
          functions: [EDGE_MIDDLEWARE_FUNCTION_NAME],
          origin,
          redirect: 'manual',
          url,
        })
        const server = await invokeFunction(ctx, { url })

        expect(server.statusCode, url).toBe(edge.status)
        const location = (value: string | null | undefined) =>
          value ? new URL(value, 'http://n').pathname : value
        expect(location(server.headers.location as string | undefined), url).toBe(
          location(edge.headers.get('location')) ?? undefined,
        )
        expect(server.body, url).toBe(await edge.text())
      }
      expect(origin.calls).toBe(0)
    })
  },
)

// Regression: since #2957, the server handler keeps a dummy middleware entry to enable
// `_next/data` normalization. With `skipMiddlewareUrlNormalize` + `trailingSlash`, Next.js
// skips restoring the trailing slash, causing its own redirect to send data requests to
// the HTML page with a 308.
describe('skipMiddlewareUrlNormalize with trailingSlash', () => {
  const runPluginConstants = { PUBLISH_DIR: '.next-trailing-slash' }

  test<FixtureTestContext>('data requests reaching the server handler are not redirected', async (ctx) => {
    await createFixture('middleware-i18n-skip-normalize', ctx)
    await runPlugin(ctx, runPluginConstants)

    for (const [url, slug] of [
      ['/_next/data/build-id/en/dynamic/test.json', 'test'],
      ['/_next/data/build-id/fr/dynamic/other.json', 'other'],
    ]) {
      const response = await invokeFunction(ctx, { url, headers: { 'x-nextjs-data': '1' } })
      expect(response.statusCode, url).toBe(200)
      expect(response.headers.location, url).toBeUndefined()
      expect(JSON.parse(response.body).pageProps, url).toEqual({ slug })
    }
  })

  test<FixtureTestContext>('page requests keep trailing slash behavior', async (ctx) => {
    await createFixture('middleware-i18n-skip-normalize', ctx)
    await runPlugin(ctx, runPluginConstants)

    for (const url of ['/dynamic/test/', '/fr/dynamic/test/']) {
      const response = await invokeFunction(ctx, { url })
      expect(response.statusCode, url).toBe(200)
      expect(response.headers['content-type'], url).toMatch(/text\/html/)
    }

    for (const [url, location] of [
      // TODO(adapter): `@next/routing` adds the default locale to the redirect
      ['/dynamic/test', isAdapterMode ? '/en/dynamic/test/' : '/dynamic/test/'],
      ['/fr/dynamic/test', '/fr/dynamic/test/'],
    ]) {
      const response = await invokeFunction(ctx, { url })
      expect(response.statusCode, url).toBe(308)
      expect(response.headers.location, url).toBe(location)
    }
  })

  test<FixtureTestContext>('middleware still receives non-normalized data URLs', async (ctx) => {
    await createFixture('middleware-i18n-skip-normalize', ctx)
    await runPlugin(ctx, runPluginConstants)
    const origin = await LocalServer.run(async (req, res) => {
      res.write(JSON.stringify({ url: req.url }))
      res.end()
    })
    ctx.cleanup?.push(() => origin.stop())

    const response = await invokeEdgeFunction(ctx, {
      functions: [EDGE_MIDDLEWARE_FUNCTION_NAME],
      headers: { 'x-nextjs-data': '1' },
      origin,
      url: '/_next/data/build-id/en/dynamic/test.json',
    })

    expect(response.status).toBe(200)
    expect(response.headers.get('x-next-url-pathname')).toBe(
      '/_next/data/build-id/en/dynamic/test.json',
    )
    expect(new URL((await response.json()).url, 'http://n/').pathname).toBe(
      '/_next/data/build-id/en/dynamic/test.json',
    )
  })
})

// Middleware rewrites and redirects to a cacheable page used to let the CDN serve a cached RSC
// payload for a regular HTML navigation (and vice versa). The rewrite or redirect itself happens
// in middleware, but whether the CDN may cache, and what it varies the cache key on, is decided by
// the server handler response for the target page, which is what these tests check.
describe('RSC cache poisoning: server handler responses for middleware rewrite/redirect targets', () => {
  for (const target of ['/caching-rewrite-target', '/caching-redirect-target']) {
    test<FixtureTestContext>(`${target} RSC and HTML responses are cacheable and vary on RSC request headers`, async (ctx) => {
      await createFixture('middleware', ctx)
      await runPlugin(ctx)

      const rscResponse = await invokeFunctionAsRSCRequest(ctx, { url: target })
      expect(rscResponse.statusCode).toBe(200)
      expect(rscResponse.headers['content-type']).toMatch(/text\/x-component/)
      expect(rscResponse.headers['netlify-cdn-cache-control']).toMatch(
        /(max-age|s-maxage)=31536000/,
      )
      expect(getNetlifyVaryHeaderNames(rscResponse.headers)).toContain('rsc')

      const htmlResponse = await invokeFunction(ctx, { url: target })
      expect(htmlResponse.statusCode).toBe(200)
      expect(htmlResponse.headers['content-type']).toMatch(/text\/html/)
      expect(htmlResponse.headers['netlify-cdn-cache-control']).toMatch(
        /(max-age|s-maxage)=31536000/,
      )
      expect(getNetlifyVaryHeaderNames(htmlResponse.headers)).toContain('rsc')
    })
  }
})
