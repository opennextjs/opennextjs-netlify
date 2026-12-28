import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import type { NextConfigComplete } from 'next/dist/server/config-shared.js'
import type { AdapterOutput } from 'next-with-adapters'

import type { AdapterBuildCompleteContext } from '../adapter/adapter-output.js'
import type { RoutingConfig } from '../adapter-runtime-shared/next-routing.js'

import { ADAPTER_MANIFEST_FILE, PLUGIN_DIR, RUN_CONFIG_FILE } from './constants.js'
import { setInMemoryCacheMaxSizeFromNextConfig } from './storage/storage.cjs'

export type RunConfig = {
  nextConfig: NextConfigComplete
  enableUseCacheHandler: boolean
}

/**
 * Fields of a compute output that route resolution needs. The raw adapter output additionally
 * carries `assets`/`assetsHashes`, which are only used for build-time file copying and account for
 * ~96% of its serialized size, so the manifest is projected down to this (see writeAdapterManifest).
 */
export type AdapterManifestComputeOutput = Pick<
  AdapterOutput['PAGES'],
  'id' | 'pathname' | 'sourcePage' | 'runtime' | 'filePath'
>

/**
 * Subset of the adapter output that is needed at runtime for route resolution
 */
export type AdapterManifest = Pick<AdapterBuildCompleteContext, 'buildId'> & {
  // the same config the routing edge function resolves with (getRoutingConfig)
  routingConfig: RoutingConfig
  rsc: AdapterBuildCompleteContext['routing']['rsc']
  // the config fields the runtime reads, route modules read the full config from required-server-files.json
  config: Pick<
    AdapterBuildCompleteContext['config'],
    | 'basePath'
    | 'i18n'
    | 'trailingSlash'
    | 'assetPrefix'
    | 'distDir'
    | 'htmlLimitedBots'
    | 'cacheMaxMemorySize'
  > & {
    experimental: Pick<AdapterBuildCompleteContext['config']['experimental'], 'caseSensitiveRoutes'>
  }
  outputs: {
    pages: AdapterManifestComputeOutput[]
    pagesApi: AdapterManifestComputeOutput[]
    appPages: AdapterManifestComputeOutput[]
    appRoutes: AdapterManifestComputeOutput[]
    prerenders: (Pick<
      AdapterOutput['PRERENDER'],
      'id' | 'pathname' | 'parentOutputId' | 'route' | 'groupId'
    > &
      Pick<AdapterOutput['PRERENDER']['config'], 'allowQuery' | 'bypassFor' | 'bypassToken'> & {
        // the group's HTML (or route handler) output, the one carrying `routeType`
        isGroupEntry: boolean
        // a static shell to serve while the path is not generated (`fallback: true`)
        fallbackShell: boolean
        // the PPR fallback shell gets upgraded to the requested path in the background
        partialFallback?: boolean
        // PPR: headers of the request resuming a postponed render (`next-resume: 1`)
        resumeHeaders?: Record<string, string>
      })[]
    staticFiles: (Pick<AdapterOutput['STATIC_FILE'], 'pathname' | 'filePath'> & {
      // shipped with the function (an error page renderErrorPage serves), read from disk instead of
      // fetched from the CDN, which would route the request again
      bundled?: true
    })[]
  }
  // deployment id for the asset URLs Next.js renders, empty when they have none (getClientAssetToken)
  clientAssetToken: string
  // app dir inside the handler, relative to the handler root (outputs' filePaths are relative to that root)
  relativeAppDir: string
  // `public/` files: the CDN serves them, but routing needs to know they exist (see getPublicPathnames)
  publicPathnames: string[]
}

/**
 * Get Next.js config from the build output
 */
export const getRunConfig = async () => {
  return JSON.parse(await readFile(resolve(PLUGIN_DIR, RUN_CONFIG_FILE), 'utf-8')) as RunConfig
}

/**
 * Get the adapter manifest written at build time.
 * Uses the same PLUGIN_DIR resolution as getRunConfig() — both files are
 * written to ctx.serverHandlerDir during the build.
 */
export const getAdapterManifest = async (): Promise<AdapterManifest> => {
  return JSON.parse(
    await readFile(resolve(PLUGIN_DIR, ADAPTER_MANIFEST_FILE), 'utf-8'),
  ) as AdapterManifest
}

export type NextConfigForMultipleVersions = NextConfigComplete & {
  experimental: NextConfigComplete['experimental'] & {
    // those are pre 14.1.0 options that were moved out of experimental in // https://github.com/vercel/next.js/pull/57953/files#diff-c49c4767e6ed8627e6e1b8f96b141ee13246153f5e9142e1da03450c8e81e96fL311

    // https://github.com/vercel/next.js/blob/v14.0.4/packages/next/src/server/config-shared.ts#L182-L183
    // custom path to a cache handler to use
    incrementalCacheHandlerPath?: string
    // https://github.com/vercel/next.js/blob/v14.0.4/packages/next/src/server/config-shared.ts#L207-L212
    /**
     * In-memory cache size in bytes.
     *
     * If `isrMemoryCacheSize: 0` disables in-memory caching.
     */
    isrMemoryCacheSize?: number
  }
}

/**
 * Configure the custom cache handler at request time
 */
export const setRunConfig = (config: NextConfigForMultipleVersions) => {
  const cacheHandler = join(PLUGIN_DIR, '.netlify/dist/run/handlers/cache.cjs')
  if (!existsSync(cacheHandler)) {
    throw new Error(`Cache handler not found at ${cacheHandler}`)
  }

  // set the path to the cache handler
  config.experimental = {
    ...config.experimental,
    // Before Next.js 14.1.0 path to the cache handler was in experimental section, see NextConfigForMultipleVersions type
    incrementalCacheHandlerPath: cacheHandler,
  }

  // Next.js 14.1.0 moved the cache handler from experimental to stable, see NextConfigForMultipleVersions type
  config.cacheHandler = cacheHandler

  // Next.js >=15.5.14 keeps an on-disk LRU cache for the image optimizer in
  // `<distDir>/cache/images`. `ImageOptimizerCache`'s constructor eagerly starts initializing it
  // and does not await the result, and when `images.maximumDiskCacheSize` is not set that
  // initialization `mkdir`s the cache directory to measure available disk space. In a function
  // `<distDir>` lives in the read-only deployment directory, so the mkdir rejects with nobody
  // holding the promise - which surfaces as an unhandled rejection and tears the worker down
  // mid-invocation, dropping any request in flight.
  //
  // Disk caching would be pointless here regardless: the filesystem is read-only and per-worker,
  // and images are normally served by Netlify Image CDN and cached at the edge. Setting this to 0
  // disables the disk cache entirely, so the directory is never touched.
  // See https://github.com/opennextjs/opennextjs-netlify/issues/3546
  config.images = {
    ...config.images,
    // @ts-expect-error `maximumDiskCacheSize` is not typed in min Next.js config type
    maximumDiskCacheSize: 0,
  }

  // This setting controls URL normalization in middleware, which runs in the edge function,
  // not the server handler. The server handler still needs a dummy middleware entry to normalize
  // `_next/data` requests (see `replaceMiddlewareManifest`). With this enabled, Next.js skips
  // restoring the trailing slash, causing `trailingSlash: true` to redirect data requests to
  // the HTML page with a 308. Only enabled settings are overridden, leaving other configs untouched.
  const configWithSkipNormalize = config as Record<string, unknown>
  for (const key of ['skipMiddlewareUrlNormalize', 'skipProxyUrlNormalize']) {
    if (configWithSkipNormalize[key]) {
      configWithSkipNormalize[key] = false
    }
  }

  // honor the in-memory cache size from next.config (either one set by user or Next.js default)
  setInMemoryCacheMaxSizeFromNextConfig(
    config.cacheMaxMemorySize ?? config.experimental?.isrMemoryCacheSize,
  )

  // set config
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify(config)

  return config
}
