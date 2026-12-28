import type { RemotePattern } from 'next/dist/shared/lib/image-config.js'
import { makeRe } from 'picomatch'

import { PluginContext } from './plugin-context.js'

const escapeRegExp = (value: string) => value.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&')

// The Image CDN matches the whole URL string, so pin the host, port and query like Next.js does
export function generateRegexFromPattern(
  pattern: string,
  { port, search }: { port?: string; search?: string } = {},
): string {
  const host = '[^/?#\\\\@:]*'
  const authority =
    port === undefined ? `${host}(?::\\d+)?` : port ? `${host}:${escapeRegExp(port)}` : host
  const guards = [
    `(?=[^/?#]*\\/\\/${authority}(?:\\/|$))`,
    `(?![^?#]*\\/(?:\\.|%2[eE]){1,2}(?:[/?#]|$))`,
  ]
  if (search !== undefined) {
    guards.push(`(?=[^?#]*${escapeRegExp(search)}(?:#.*)?$)`)
  }
  return makeRe(pattern).source.replace(/^\^/, () => `^${guards.join('')}`)
}

/**
 * Rewrite next/image to netlify image cdn
 */
export const setImageConfig = async (ctx: PluginContext): Promise<void> => {
  const {
    images: { domains, remotePatterns, path: imageEndpointPath, loader: imageLoader },
    basePath,
  } = await ctx.buildConfig
  if (imageLoader !== 'default') {
    return
  }

  // `images.path` is where next/image points, Next.js serves its image endpoint at `/_next/image`
  // either way. In standalone mode the server handler answers that one.
  const defaultEndpointPath = `${basePath ?? ''}/_next/image`
  if (ctx.adapterOutput && imageEndpointPath !== defaultEndpointPath) {
    ctx.netlifyConfig.redirects.push(
      {
        from: defaultEndpointPath,
        // eslint-disable-next-line id-length
        query: { url: ':url', w: ':width', q: ':quality' },
        to: '/.netlify/images?url=:url&w=:width&q=:quality',
        status: 200,
      },
      { from: defaultEndpointPath, to: '/.netlify/images', status: 200 },
    )
  }

  ctx.netlifyConfig.redirects.push(
    {
      from: imageEndpointPath,
      // w and q are too short to be used as params with id-length rule
      // but we are forced to do so because of the next/image loader decides on their names
      // eslint-disable-next-line id-length
      query: { url: ':url', w: ':width', q: ':quality' },
      to: '/.netlify/images?url=:url&w=:width&q=:quality',
      status: 200,
    },
    // when migrating from @netlify/plugin-nextjs@4 image redirect to ipx might be cached in the browser
    {
      from: '/_ipx/*',
      // w and q are too short to be used as params with id-length rule
      // but we are forced to do so because of the next/image loader decides on their names
      // eslint-disable-next-line id-length
      query: { url: ':url', w: ':width', q: ':quality' },
      to: '/.netlify/images?url=:url&w=:width&q=:quality',
      status: 200,
    },
    // Catch-all for anything else hitting the image endpoint. Must stay last, because query
    // matching is exact and this rule has no query constraint, so it would otherwise shadow the
    // rule above.
    //
    // `url`, `w` and `q` are all required by Next.js' own image optimizer (each is a hard 400 in
    // `ImageOptimizerCache.validateParams`), and they are the only params next/image emits - the
    // `dpl` param it adds for local images when skew protection is on is consumed and stripped
    // before redirects are matched. So a request reaching this rule is one the optimizer could not
    // have served anyway: crawlers probing /_next/image, or markup that mangled the query (an
    // HTML-escaped `&amp;` turns `w`/`q` into `amp;w`/`amp;q`).
    //
    // Sending those to the Image CDN without a `url` lets it reject them at the edge instead of
    // booting the server function only for Next.js to reject them itself. The Image CDN answers a
    // missing `url` with the same status Next.js would have:
    //   HTTP 400 {"code":400,"msg":"must provide the url param","error_id":"..."}
    // served from the edge, and `error_id` matches `x-nf-request-id` so these stay traceable.
    {
      from: imageEndpointPath,
      to: '/.netlify/images',
      status: 200,
    },
  )

  if (remotePatterns?.length !== 0 || domains?.length !== 0) {
    ctx.netlifyConfig.images ||= { remote_images: [] }
    ctx.netlifyConfig.images.remote_images ||= []

    if (remotePatterns && remotePatterns.length !== 0) {
      for (const remotePattern of remotePatterns) {
        let { protocol, hostname, port, pathname }: RemotePattern = remotePattern

        if (pathname) {
          pathname = pathname.startsWith('/') ? pathname : `/${pathname}`
        }

        const combinedRemotePattern = `${protocol ?? 'http?(s)'}://${hostname}${
          port ? `:${port}` : ''
        }${pathname ?? '/**'}`

        try {
          ctx.netlifyConfig.images.remote_images.push(
            generateRegexFromPattern(combinedRemotePattern, {
              port,
              search: (remotePattern as RemotePattern & { search?: string }).search,
            }),
          )
        } catch (error) {
          ctx.failBuild(
            `Failed to generate Image CDN remote image regex from Next.js remote pattern: ${JSON.stringify(
              { remotePattern, combinedRemotePattern },
              null,
              2,
            )}`,
            error,
          )
        }
      }
    }

    if (domains && domains.length !== 0) {
      for (const domain of domains) {
        const patternFromDomain = `http?(s)://${domain}/**`
        try {
          ctx.netlifyConfig.images.remote_images.push(generateRegexFromPattern(patternFromDomain))
        } catch (error) {
          ctx.failBuild(
            `Failed to generate Image CDN remote image regex from Next.js domain: ${JSON.stringify(
              { domain, patternFromDomain },
              null,
              2,
            )}`,
            error,
          )
        }
      }
    }
  }
}
