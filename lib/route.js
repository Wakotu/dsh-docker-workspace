/**
 * The panel's transport.
 *
 * One loopback-only JSON endpoint carries every operation, and one byte endpoint
 * serves file contents for preview and download. Both answer only a request that
 * came from this machine: the container can read arbitrary files, so the route is
 * fenced the same way the packaged WSL plugin fences its own dialog route.
 *
 * @module dsh-docker-workspace/route
 */
import { DockerWorkspaceError, toWireError } from './errors.js'
import { normalizeContainerPath } from './paths.js'

/** Largest JSON request body accepted. */
const MAX_BODY_BYTES = 256 * 1024

/** Extensions whose bytes are rendered as text in the preview. */
const TEXT_EXTENSIONS = new Set([
  'c', 'cc', 'cfg', 'conf', 'cpp', 'cs', 'css', 'csv', 'dockerfile', 'env', 'go', 'h', 'hpp',
  'html', 'ini', 'java', 'js', 'json', 'jsx', 'kt', 'less', 'log', 'lua', 'md', 'mjs', 'php',
  'pl', 'properties', 'py', 'rb', 'rs', 'scss', 'sh', 'sql', 'svg', 'toml', 'ts', 'tsx', 'txt',
  'vue', 'xml', 'yaml', 'yml', 'zsh',
])

/** Media types for the binary previews the panel renders inline. */
const MEDIA_TYPES = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['ico', 'image/x-icon'],
  // The panel renders SVG through <img>, which needs a real image type; as
  // text/plain the browser refuses to decode it.
  ['svg', 'image/svg+xml'],
  ['pdf', 'application/pdf'],
])

/**
 * @param {string} path - a container path.
 * @returns {string} its lowercase extension without the dot.
 */
export function extensionOf(path) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/**
 * Whether a file should be previewed as text.
 * @param {string} path - container path.
 * @returns {boolean} true for known text extensions and extension-less files.
 */
export function isTextPath(path) {
  const extension = extensionOf(path)
  if (extension === '') return true
  if (TEXT_EXTENSIONS.has(extension)) return true
  return path.slice(path.lastIndexOf('/') + 1).toLowerCase() === 'dockerfile'
}

/**
 * Media type for a path.
 * @param {string} path - container path.
 * @returns {string} a media type usable in a response header.
 */
export function mediaTypeOf(path) {
  const extension = extensionOf(path)
  if (MEDIA_TYPES.has(extension)) return MEDIA_TYPES.get(extension)
  return isTextPath(path) ? 'text/plain; charset=utf-8' : 'application/octet-stream'
}

/**
 * Whether a socket address belongs to this machine.
 * @param {string | undefined} address - `req.socket.remoteAddress`.
 * @returns {boolean} true for loopback forms.
 */
export function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.')
}

/**
 * Whether a Host header names this machine.
 * @param {string | undefined} host - `req.headers.host`.
 * @returns {boolean} true for localhost/loopback hosts.
 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string' || host === '') return false
  const name = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.split(':')[0]
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name.startsWith('127.')
}

/**
 * Send a JSON response.
 * @param {import('node:http').ServerResponse} res - response.
 * @param {number} status - HTTP status.
 * @param {unknown} body - JSON-serializable payload.
 * @returns {void}
 */
function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  })
  res.end(text)
}

/**
 * Read a bounded JSON request body.
 * @param {import('node:http').IncomingMessage} req - request.
 * @returns {Promise<unknown>} the parsed body.
 * @throws {DockerWorkspaceError} when the body is too large or not JSON.
 */
async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new DockerWorkspaceError('BODY_TOO_LARGE', 'request body is too large')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (text === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new DockerWorkspaceError('BAD_REQUEST', 'request body must be JSON')
  }
}

/**
 * Build the API method table.
 * @param {import('./service.js').DockerWorkspaceService} service - the service.
 * @returns {Record<string, (params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>>} methods.
 */
function createApi(service) {
  return {
    /** Panel bootstrap: everything needed for the first paint. */
    async status(params) {
      const workspaces = service.listWorkspaces()
      // Anchors created before the marker existed get one now, so the native
      // Files panel explains itself instead of showing an empty folder.
      void service.ensureAnchorMarkers().catch(() => {})
      let contexts = []
      let contextsError
      try {
        contexts = await service.listContexts({ force: params.force === true })
      } catch (error) {
        contextsError = error instanceof Error ? error.message : String(error)
      }
      const body = {
        workspaces,
        contexts,
        // A record without a project entry is the one failure the sidebar cannot
        // show by itself; surface it with the diagnostics that explain it.
        missingProjectEntries: service.missingProjectEntries(),
        diagnostics: service.recentDiagnostics(),
        ...(contextsError === undefined ? {} : { contextsError }),
      }
      return body
    },
    async contexts(params) {
      return { contexts: await service.listContexts({ force: params.force === true }) }
    },
    async probeContext(params) {
      return service.probeContext(String(params.context ?? ''))
    },
    async containers(params) {
      return {
        containers: await service.listContainers({
          context: typeof params.context === 'string' ? params.context : '',
          all: params.all === true,
          force: params.force === true,
        }),
      }
    },
    async workspaces() {
      return { workspaces: service.listWorkspaces() }
    },
    /**
     * Client-side diagnostic channel.
     *
     * The packaged host keeps no browser console, so a failed registration in the
     * client would otherwise be invisible. The client posts here and the line lands
     * in the same diagnostics file as the host's own.
     */
    async log(params) {
      const level = typeof params.level === 'string' ? params.level : 'info'
      const message = typeof params.message === 'string' ? params.message : ''
      const detail = params.detail === undefined ? '' : ` ${JSON.stringify(params.detail)}`
      service.log(`[client:${level}] ${message.slice(0, 400)}${detail.slice(0, 600)}`)
      return { ok: true }
    },
    /**
     * Which Docker workspace one session runs in.
     *
     * The right-sidebar file tab is session-scoped and holds no parameters, so it
     * asks this instead of trusting a workspace id from the browser.
     */
    async workspaceForSession(params) {
      return service.workspaceForSession(String(params.sessionId ?? ''))
    },
    async addWorkspace(params) {
      return service.addWorkspace({
        context: params.context,
        container: params.container,
        path: params.path,
        title: params.title,
      })
    },
    async removeWorkspace(params) {
      return service.removeWorkspace(String(params.workspaceId ?? params.id ?? ''))
    },
    /**
     * List a directory. The reference is either a stored workspace id or an
     * explicit container, so the add-workspace picker can browse before a record
     * exists.
     */
    async listDir(params) {
      const target = service.resolve(params)
      const path = params.path === undefined ? target.path : params.path
      return service.listDir(target, path)
    },
    async stat(params) {
      const target = service.resolve(params)
      return service.statPath(target, params.path === undefined ? target.path : params.path)
    },
    /** Read a file as text for the preview pane. */
    async readText(params) {
      const target = service.resolve(params)
      const path = normalizeContainerPath(params.path, target.path)
      const file = await service.readFile(target, path, {
        maxBytes: Number.isFinite(params.maxBytes) ? Number(params.maxBytes) : 1024 * 1024,
      })
      const text = file.data.toString('utf8')
      return {
        path: file.path,
        text,
        size: file.size,
        mtime: file.mtime,
        binary: file.data.includes(0),
        truncated: false,
      }
    },
    async writeText(params) {
      const target = service.resolve(params)
      const path = normalizeContainerPath(params.path, target.path)
      return service.writeFile(target, path, String(params.content ?? ''))
    },
    async mkdir(params) {
      const target = service.resolve(params)
      const path = normalizeContainerPath(params.path, target.path)
      return service.makeDirectory(target, path)
    },
    async exec(params) {
      const target = service.resolve(params)
      return service.exec(target, String(params.command ?? ''), {
        workdir: params.workdir === undefined ? target.path : params.workdir,
        timeoutMs: Number.isFinite(params.timeoutMs) ? Number(params.timeoutMs) : undefined,
      })
    },
  }
}

/**
 * Register the panel's HTTP routes.
 * @param {{ register: (route: { kind: 'exact' | 'prefix', path: string, handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => unknown }) => () => void }} webServer - the host webserver service.
 * @param {import('./service.js').DockerWorkspaceService} service - the service.
 * @param {{ route?: string, log?: (message: string) => void }} [options] - route base and diagnostics.
 * @returns {() => void} disposer for both routes.
 */
export function registerRoutes(webServer, service, options = {}) {
  const base = typeof options.route === 'string' && options.route.startsWith('/') ? options.route : '/dsh-docker-workspace/api'
  const api = createApi(service)
  const log = options.log ?? (() => {})

  const fenced = (req, res) => {
    if (!isLoopbackAddress(req.socket.remoteAddress) || !isLoopbackHost(req.headers.host)) {
      sendJson(res, 403, { ok: false, error: { code: 'LOOPBACK_ONLY', message: 'this route accepts requests from this machine only' } })
      return false
    }
    return true
  }

  const disposeApi = webServer.register({
    kind: 'exact',
    path: base,
    handler: async (req, res) => {
      if (!fenced(req, res)) return
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'use POST' } })
        return
      }
      const controller = new AbortController()
      res.on('close', () => { if (!res.writableEnded) controller.abort() })
      let body
      try {
        body = await readJsonBody(req)
      } catch (error) {
        sendJson(res, 400, { ok: false, error: toWireError(error) })
        return
      }
      const method = typeof body?.method === 'string' ? body.method : ''
      const params = body?.params !== null && typeof body?.params === 'object' ? body.params : {}
      const handler = api[method]
      if (handler === undefined) {
        sendJson(res, 404, { ok: false, error: { code: 'NO_SUCH_METHOD', message: `unknown method: ${method}` } })
        return
      }
      try {
        const value = await handler(params, controller.signal)
        sendJson(res, 200, { ok: true, value })
      } catch (error) {
        const wire = toWireError(error)
        log(`dsh-docker-workspace: ${method} failed: ${wire.message}`)
        sendJson(res, 200, { ok: false, error: wire })
      }
    },
  })

  const disposeRaw = webServer.register({
    kind: 'exact',
    path: `${base}/raw`,
    handler: async (req, res) => {
      if (!fenced(req, res)) return
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'use GET' } })
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const params = {
        workspaceId: url.searchParams.get('workspaceId') ?? undefined,
        context: url.searchParams.get('context') ?? undefined,
        container: url.searchParams.get('container') ?? undefined,
        path: url.searchParams.get('path') ?? '/',
      }
      const controller = new AbortController()
      res.on('close', () => { if (!res.writableEnded) controller.abort() })
      try {
        const target = service.resolve(params)
        const file = await service.readFile(target, params.path, {
          maxBytes: Number(url.searchParams.get('maxBytes')) || 32 * 1024 * 1024,
          signal: controller.signal,
        })
        const download = url.searchParams.get('download') === '1'
        const name = file.path.slice(file.path.lastIndexOf('/') + 1) || 'file'
        const headers = {
          'content-type': mediaTypeOf(file.path),
          'content-length': String(file.data.length),
          'cache-control': 'no-store',
          'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
        }
        res.writeHead(200, headers)
        if (req.method === 'HEAD') res.end()
        else res.end(file.data)
      } catch (error) {
        const wire = toWireError(error)
        sendJson(res, 404, { ok: false, error: wire })
      }
    },
  })

  return () => {
    disposeApi()
    disposeRaw()
  }
}
