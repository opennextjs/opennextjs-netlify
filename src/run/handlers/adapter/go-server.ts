// Runs `runtime: 'go'` outputs. Next compiles all of an app's `route.go` files into one executable, an
// HTTP server that picks the handler by the `x-matched-path` of each request. It is started on the
// first request to a Go route and kept for the life of the function instance.
import { type ChildProcess, spawn } from 'node:child_process'
import { once } from 'node:events'
import { Agent, type IncomingMessage, request as sendRequest } from 'node:http'
import { type AddressInfo, connect, createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { setTimeout as sleep } from 'node:timers/promises'

const HOST = '127.0.0.1'
const START_TIMEOUT_MS = 10_000

// they describe one connection, ours to the Go server has its own
const HOP_BY_HOP_HEADERS = [
  'connection',
  'expect',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]

type GoServer = { port: number; agent: Agent; child: ChildProcess }

const servers = new Map<string, Promise<GoServer>>()
const children = new Set<ChildProcess>()

process.once('exit', () => {
  for (const child of children) {
    child.kill()
  }
})

async function getFreePort(): Promise<number> {
  const server = createServer()
  server.listen(0, HOST)
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  server.close()
  await once(server, 'close')
  return port
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, HOST)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

async function startServer(executable: string): Promise<GoServer> {
  const port = await getFreePort()
  // same working directory and environment as JavaScript routes
  const child = spawn(executable, [], {
    env: { ...process.env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  children.add(child)

  let failure: Error | undefined
  child.once('error', (error) => {
    failure = error
  })
  child.once('exit', (code, signal) => {
    children.delete(child)
    failure ??= new Error(`Go server exited (${signal ?? `code ${code}`})`)
  })
  // through the console, to end up in the function's logs like the output of JavaScript routes
  createInterface({ input: child.stdout }).on('line', (line) => console.log(line))
  createInterface({ input: child.stderr }).on('line', (line) => console.error(line))

  // the executable doesn't say when it's ready
  const deadline = Date.now() + START_TIMEOUT_MS
  while (!(await canConnect(port))) {
    if (failure) {
      throw failure
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL')
      throw new Error(`Go server did not start within ${START_TIMEOUT_MS}ms`)
    }
    await sleep(5)
  }
  if (failure) {
    // something else answered on the port
    throw failure
  }
  return { port, agent: new Agent({ keepAlive: true }), child }
}

function getServer(executable: string): Promise<GoServer> {
  const running = servers.get(executable)
  if (running) {
    return running
  }
  const starting = startServer(executable)
  servers.set(executable, starting)
  // the next request starts a new one
  const forget = () => {
    if (servers.get(executable) === starting) {
      servers.delete(executable)
    }
  }
  starting.then(({ child, agent }) => {
    const onExit = () => {
      agent.destroy()
      forget()
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.once('exit', onExit)
    } else {
      onExit()
    }
  }, forget)
  return starting
}

// Every character escaped, brackets included: the server decodes it before looking the route up
export function getMatchedPathHeader(routeId: string): string {
  return routeId.split('/').map(encodeURIComponent).join('/')
}

function getRequestHeaders(headers: Headers, routeId: string): Record<string, string> {
  const forwarded = Object.fromEntries(headers)
  for (const name of HOP_BY_HOP_HEADERS) {
    delete forwarded[name]
  }
  // the server trusts it, so never the client's
  forwarded['x-matched-path'] = getMatchedPathHeader(routeId)
  return forwarded
}

function toResponse(message: IncomingMessage): Response {
  const headers = new Headers()
  for (let index = 0; index < message.rawHeaders.length; index += 2) {
    if (!HOP_BY_HOP_HEADERS.includes(message.rawHeaders[index].toLowerCase())) {
      headers.append(message.rawHeaders[index], message.rawHeaders[index + 1])
    }
  }
  const status = message.statusCode ?? 500
  const hasBody = ![204, 205, 304].includes(status)
  if (!hasBody) {
    message.resume()
  }
  return new Response(hasBody ? (Readable.toWeb(message) as ReadableStream) : null, {
    status,
    headers,
  })
}

/**
 * The final destination, pathname and query, which the handler reads its params from. A rewrite to an
 * optional catch-all without a value (`/docs/:slug*`) resolves to `/docs/`, `/docs` for Next.
 */
export function getGoRequestPath(destination: URL, requested: URL): string {
  const { pathname, search } = destination
  const addedSlash = pathname !== '/' && pathname.endsWith('/') && !requested.pathname.endsWith('/')
  return `${addedSlash ? pathname.slice(0, -1) : pathname}${search}`
}

/** `path` is what `getGoRequestPath` gives. */
export async function invokeGoOutput({
  executable,
  routeId,
  path,
  request,
}: {
  executable: string
  routeId: string
  path: string
  request: Request
}): Promise<Response> {
  const { port, agent } = await getServer(executable)

  return new Promise((resolve, reject) => {
    const outgoing = sendRequest({
      host: HOST,
      port,
      agent,
      method: request.method,
      path,
      headers: getRequestHeaders(request.headers, routeId),
      signal: request.signal,
    })
    outgoing.once('response', (message) => resolve(toResponse(message)))
    outgoing.on('error', reject)
    if (request.body) {
      // a handler may answer without reading the body, which is not a failure once it responded
      pipeline(Readable.fromWeb(request.body as NodeReadableStream), outgoing).catch(reject)
    } else {
      outgoing.end()
    }
  })
}
