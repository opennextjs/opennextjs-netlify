import type { AdapterBuildCompleteContext } from '../adapter/adapter-output.js'

/**
 * The deployment id in the asset URLs Next.js renders (`?dpl=`, skew protection), empty when they
 * don't carry it. Next.js servers derive it from the config at startup (base-server.ts); we invoke
 * the built route handlers without one.
 */
export function getClientAssetToken(config: AdapterBuildCompleteContext['config']): string {
  // the `next` version our types come from may not have these fields yet
  const { deploymentId, supportsImmutableAssets, experimental } = config as {
    deploymentId?: string
    supportsImmutableAssets?: boolean
    experimental?: { useSkewCookie?: boolean }
  }
  return (!supportsImmutableAssets && !experimental?.useSkewCookie && deploymentId) || ''
}
