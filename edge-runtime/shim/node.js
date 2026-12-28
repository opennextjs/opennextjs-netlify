// NOTE: This is a fragment of a JavaScript program that will be inlined with
// a Webpack bundle. You should not import this file from anywhere in the
// application.
import { createRequire } from 'node:module' // used in dynamically generated part
import os from 'node:os'

import { registerCJSModules } from '../edge-runtime/lib/cjs.ts' // used in dynamically generated part

if (typeof process === 'undefined') {
  globalThis.process = (await import('node:process')).default
}

if (typeof AsyncLocalStorage === 'undefined') {
  globalThis.AsyncLocalStorage = (await import('node:async_hooks')).AsyncLocalStorage
}

if (typeof Buffer === 'undefined') {
  globalThis.Buffer = (await import('node:buffer')).Buffer
}

// needed for path.relative and path.resolve to work
if (typeof Deno !== 'undefined') {
  Deno.cwd = () => ''
}

// The edge runtime has no permission to read system information, so these `node:os` functions throw
// there. Packages call them while they load (`@vercel/otel` calls `os.homedir()`),
// which would fail every request, so answer with a neutral value instead.
for (const [name, fallback] of Object.entries({
  cpus: [],
  freemem: 0,
  homedir: '/',
  hostname: 'localhost',
  loadavg: [0, 0, 0],
  networkInterfaces: {},
  release: '',
  totalmem: 0,
  uptime: 0,
})) {
  const original = os[name]
  os[name] = (...args) => {
    try {
      return original(...args)
    } catch {
      return structuredClone(fallback)
    }
  }
}
