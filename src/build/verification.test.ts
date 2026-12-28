import { afterEach, describe, expect, test, vi } from 'vitest'

import type { PluginContext } from './plugin-context.js'
import { verifyGoOutputs } from './verification.js'

function verify(outputs: object | null) {
  const failBuild = vi.fn()
  verifyGoOutputs({
    adapterOutput: outputs && { outputs },
    failBuild,
  } as unknown as PluginContext)
  return failBuild
}

describe('verifyGoOutputs', () => {
  const goRoute = { pathname: '/api/go', runtime: 'go' }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('fails the build for a Go Proxy', () => {
    const failBuild = verify({ appRoutes: [], middleware: { runtime: 'go' } })
    expect(failBuild).toHaveBeenCalledOnce()
    expect(failBuild.mock.calls[0][0]).toContain('proxy.go')
  })

  test('accepts Go route handlers, and warns when they are not built for Linux', () => {
    const warn = vi.spyOn(console, 'warn').mockReturnValue()
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    expect(verify({ appRoutes: [goRoute] })).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()

    vi.stubGlobal('process', { ...process, platform: 'darwin' })
    expect(verify({ appRoutes: [goRoute] })).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  test('accepts JavaScript outputs and builds without the adapter', () => {
    const appRoutes = [
      { pathname: '/api/js', runtime: 'nodejs' },
      { pathname: '/api/edge', runtime: 'edge' },
    ]
    expect(verify({ appRoutes, middleware: { runtime: 'edge' } })).not.toHaveBeenCalled()
    expect(verify({ appRoutes })).not.toHaveBeenCalled()
    expect(verify(null)).not.toHaveBeenCalled()
  })
})
