import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { trace } from '@opentelemetry/api'
import { wrapTracer } from '@opentelemetry/api/experimental'
import glob from 'fast-glob'

import type { HtmlBlob } from '../../shared/blob-types.cjs'
import { encodeBlobKey } from '../../shared/blobkey.js'
import { PluginContext } from '../plugin-context.js'
import { verifyNetlifyForms } from '../verification.js'

const tracer = wrapTracer(trace.getTracer('Next runtime'))

// `@next/routing` keeps `matchRoute` internal, and for rules with no `has`/`missing`/destination/
// status it is just the source regex plus placeholder substitution in the header key and value
// (`$1` per path segment, `$name` for a named group in an internal rule's regex).
const matchHeaderRoute = (
  route: { sourceRegex: string; headers?: Record<string, string> },
  pathname: string,
): Record<string, string> | undefined => {
  const matches = pathname.match(new RegExp(route.sourceRegex))
  if (!matches) {
    return undefined
  }
  // one pass, so a captured value that looks like a placeholder is not substituted again
  const replace = (value: string) =>
    value.replace(/\$([A-Za-z_]\w*|[1-9]\d*)/g, (placeholder, name: string) => {
      const index = Number(name)
      return Number.isInteger(index) && index > 0 && index < matches.length
        ? (matches[index] ?? '')
        : (matches.groups?.[name] ?? placeholder)
    })
  return Object.fromEntries(
    Object.entries(route.headers ?? {}).map(([key, value]) => [replace(key), replace(value)]),
  )
}

/**
 * Assemble the static content for being uploaded to the blob storage
 */
export const copyStaticContent = async (ctx: PluginContext): Promise<void> => {
  return tracer.withActiveSpan('copyStaticContent', async () => {
    const srcDir = join(ctx.publishDir, 'server/pages')
    const destDir = ctx.blobDir

    const paths = await glob('**/*.+(html|json)', {
      cwd: srcDir,
      extglob: true,
    })

    const fallbacks = ctx.getFallbacks(await ctx.getPrerenderManifest())
    const fullyStaticPages = await ctx.getFullyStaticHtmlPages()

    try {
      await mkdir(destDir, { recursive: true })
      await Promise.all(
        paths
          .filter((path) => !path.endsWith('.json') && !paths.includes(`${path.slice(0, -5)}.json`))
          .map(async (path): Promise<void> => {
            const isFallback = fallbacks.includes(path.slice(0, -5))
            // adapter mode serves fallbacks from their prerender group (copyPrerenderGroups)
            if (isFallback && ctx.hasAdapter()) {
              return
            }

            const html = await readFile(join(srcDir, path), 'utf-8')
            verifyNetlifyForms(ctx, html)
            // adapter mode publishes static HTML to the CDN (copyStaticAssets)
            if (ctx.hasAdapter()) {
              return
            }

            const isFullyStaticPage = !isFallback && fullyStaticPages.includes(path)

            await writeFile(
              join(destDir, await encodeBlobKey(path)),
              JSON.stringify({ html, isFullyStaticPage } satisfies HtmlBlob),
              'utf-8',
            )
          }),
      )
    } catch (error) {
      ctx.failBuild('Failed assembling static pages for upload', error)
    }
  })
}

/**
 * Copy static content to the static dir so it is uploaded to the CDN
 */
export const copyStaticAssets = async (ctx: PluginContext): Promise<void> => {
  return tracer.withActiveSpan('copyStaticAssets', async (span): Promise<void> => {
    try {
      await rm(ctx.staticDir, { recursive: true, force: true })
      const { basePath } = await ctx.getRoutesManifest()
      const publicDir = ctx.resolveFromSiteDir('public')
      // never serve the build output, it contains secrets
      const distDir = resolve(ctx.distDir)
      if (relative(publicDir, distDir) === '') {
        ctx.failBuild(
          'Your Next.js `distDir` is the `public` directory, so its build output would be publicly served. Please set `distDir` to a directory outside of `public`.',
        )
      }
      const isInDistDir = (path: string) => {
        const pathInDistDir = relative(distDir, path)
        return !pathInDistDir.startsWith('..') && !isAbsolute(pathInDistDir)
      }
      if (existsSync(publicDir)) {
        await cp(publicDir, join(ctx.staticDir, basePath), {
          recursive: true,
          filter: (source) => !isInDistDir(source),
        })
      }
      const { adapterOutput, staticDir, netlifyConfig, publishDir } = ctx
      if (adapterOutput) {
        // the adapter output lists `<distDir>/static`, the static metadata routes (robots.txt,
        // sitemap.xml, manifest.webmanifest, static opengraph-image...) as `<route>.body` files and
        // the static Pages HTML (fully static pages, 404, 500) as `server/pages/*.html`; `public/` is
        // not in it (copied above)
        const { repoRoot, config, outputs, routing } = adapterOutput
        // `headers()` from next.config: the routing tables apply them before middleware runs, but a
        // file the CDN serves never reaches routing, so bake them into the deploy config. Rules with
        // `has`/`missing` conditions or a status (the internal redirects) can't be evaluated here.
        const headerRoutes = routing.beforeMiddleware.filter(
          (route) =>
            route.headers && !route.destination && !route.status && !route.has && !route.missing,
        )
        await Promise.all(
          outputs.staticFiles.map(async (output) => {
            // filePaths are repoRoot-relative once normalizeAdapterOutput ran, absolute before
            const filePath = isAbsolute(output.filePath)
              ? relative(repoRoot, output.filePath)
              : output.filePath
            const src = join(repoRoot, filePath)
            const dest = join(staticDir, getPublishedPath(output.pathname, filePath, config))
            if (isStatusPagePathname(output.pathname, config)) {
              // the CDN serves a file with 200, a direct request for the 404/500 page gets its status
              netlifyConfig.redirects.push({
                from: output.pathname,
                to: getPublishedPath(output.pathname, filePath, config),
                status: Number(output.pathname.slice(-3)),
                force: true,
              })
            }
            await mkdir(dirname(dest), { recursive: true })
            await cp(src, dest)
            let configHeaders = Object.assign(
              {},
              ...headerRoutes.map((route) => matchHeaderRoute(route, output.pathname) ?? {}),
            ) as Record<string, string>
            // hashed assets keep the Cache-Control from setHeadersConfig, a rule for a more specific
            // path would win over it
            if (output.pathname.startsWith(`${basePath}/_next/static/`)) {
              configHeaders = Object.fromEntries(
                Object.entries(configHeaders).filter(
                  ([name]) => name.toLowerCase() !== 'cache-control',
                ),
              )
            }

            if (!filePath.endsWith('.body')) {
              if (Object.keys(configHeaders).length !== 0) {
                netlifyConfig.headers.push({ for: output.pathname, values: configHeaders })
              }
              return
            }
            // the adapter output has no headers for STATIC_FILE outputs, Next's `.meta` sidecar has
            // the ones the route handler set (the CDN would guess `.webmanifest` wrong). Internal
            // `x-next-*` ones (cache tags) mean nothing for a file the CDN serves.
            let headers: Record<string, string> = {}
            try {
              const meta = JSON.parse(
                await readFile(`${src.slice(0, -'.body'.length)}.meta`, 'utf-8'),
              ) as { headers?: Record<string, string> }
              headers = meta.headers ?? {}
            } catch {
              // no sidecar: the CDN's extension-based content-type will have to do
            }
            const values = {
              ...Object.fromEntries(
                Object.entries(headers).filter(([name]) => !name.startsWith('x-next-')),
              ),
              // `headers()` wins over what the route handler set, like in Next
              ...configHeaders,
            }
            if (Object.keys(values).length !== 0) {
              netlifyConfig.headers.push({ for: output.pathname, values })
            }
          }),
        )
      } else if (existsSync(join(publishDir, 'static'))) {
        await cp(join(publishDir, 'static'), join(staticDir, basePath, '_next/static'), {
          recursive: true,
        })
      }
    } catch (error) {
      span.end()
      ctx.failBuild('Failed copying static assets', error)
    }
  })
}

// HTML is published under a name the CDN serves for the route (`/about` from `about.html`, or
// `about/index.html` with trailingSlash); other static outputs keep their pathname (`robots.txt`).
// The CDN answers any other spelling of a file's path with a 301 to its canonical, lowercased one,
// so a page whose pathname it would rewrite (uppercase, `[param]`, non-ASCII) is published under a
// name only the function requests (by the manifest's publishedPath): a request for the route itself
// then finds no file and reaches routing instead of the CDN's redirect.
export function getPublishedPath(
  pathname: string,
  filePath: string,
  { trailingSlash }: { trailingSlash?: boolean },
): string {
  if (!filePath.endsWith('.html')) {
    return pathname
  }
  if (/[^a-z\d/._~-]/.test(pathname)) {
    return `/_netlify-next-pages/${createHash('sha256').update(pathname).digest('hex').slice(0, 16)}.html`
  }
  // an index page's output is `<dir>/index`, the route it serves is `<dir>`
  const route = pathname.replace(/\/(index)?$/, '')
  if (route === '') {
    return '/index.html'
  }
  return trailingSlash ? `${route}/index.html` : `${route}.html`
}

export function isStatusPagePathname(
  pathname: string,
  { basePath = '', i18n }: { basePath?: string; i18n?: { locales: readonly string[] } | null },
): boolean {
  const pages = ['404', '500']
  return pages.some(
    (page) =>
      pathname === `${basePath}/${page}` ||
      (i18n?.locales ?? []).some((locale) => pathname === `${basePath}/${locale}/${page}`),
  )
}

export const setHeadersConfig = async (ctx: PluginContext): Promise<void> => {
  // https://nextjs.org/docs/app/api-reference/config/next-config-js/headers#cache-control
  // Next.js sets the Cache-Control header of public, max-age=31536000, immutable for truly
  // immutable assets. It cannot be overridden. These immutable files contain a SHA-hash in
  // the file name, so they can be safely cached indefinitely.
  const { basePath } = ctx.buildConfig
  ctx.netlifyConfig.headers.push({
    for: `${basePath}/_next/static/*`,
    values: {
      'Cache-Control': 'public, max-age=31536000, immutable',
    },
  })

  // Next.js only serves `Service-Worker-Allowed` for `_next/static/service-worker/*` when that
  // directory exists and is non-empty. Netlify serves these files directly from the CDN, so we
  // replicate the check against the filesystem instead of `routes-manifest.json`, which isn't
  // generated for static exports. This is safe because `copyStaticAssets` only reads from
  // `ctx.publishDir`, so there's no concurrent write to race with.
  const serviceWorkerDir = join(ctx.publishDir, 'static', 'service-worker')
  let hasServiceWorker = existsSync(serviceWorkerDir)
  if (hasServiceWorker) {
    const serviceWorkerFiles = await readdir(serviceWorkerDir)
    hasServiceWorker = serviceWorkerFiles.length !== 0
  }

  if (hasServiceWorker) {
    ctx.netlifyConfig.headers.push({
      // tested when deployed, this ordering of Netlify headers works fine
      // for same header names, the more specific "for" wins
      // for different header names, the values get merged
      for: `${basePath}/_next/static/service-worker/*`,
      values: {
        'Cache-Control': 'public, max-age=0, must-revalidate',
        'Service-Worker-Allowed': basePath || '/',
      },
    })
  }
}

export const copyStaticExport = async (ctx: PluginContext): Promise<void> => {
  await tracer.withActiveSpan('copyStaticExport', async () => {
    if (!ctx.exportDetail?.outDirectory) {
      ctx.failBuild('Export directory not found')
    }
    try {
      await rm(ctx.staticDir, { recursive: true, force: true })
      await cp(ctx.exportDetail.outDirectory, ctx.staticDir, { recursive: true })
    } catch (error) {
      ctx.failBuild('Failed copying static export', error)
    }
  })
}

/**
 * Swap the static dir with the publish dir so it is uploaded to the CDN
 */
export const publishStaticDir = async (ctx: PluginContext): Promise<void> => {
  try {
    await rm(ctx.tempPublishDir, { recursive: true, force: true })
    await mkdir(basename(ctx.tempPublishDir), { recursive: true })
    await rename(ctx.publishDir, ctx.tempPublishDir)
    await rename(ctx.staticDir, ctx.publishDir)
  } catch (error) {
    ctx.failBuild('Failed publishing static content', error instanceof Error ? { error } : {})
  }
}

/**
 * Restore the publish dir that was swapped with the static dir
 */
export const unpublishStaticDir = async (ctx: PluginContext): Promise<void> => {
  try {
    if (existsSync(ctx.tempPublishDir)) {
      await rename(ctx.publishDir, ctx.staticDir)
      await rename(ctx.tempPublishDir, ctx.publishDir)
    }
  } catch {
    // ignore
  }
}
