/**
 * The one place that talks to Docker.
 *
 * Every operation the panel and the agent tools can perform is a method here, so
 * a UI action and a tool call run the same code instead of keeping two copies of
 * the container logic. Nothing in this module knows about HTTP or about tools.
 *
 * Container identity is `{ context, container }`: the context is a Docker CLI
 * context name (`default`, `desktop-linux`, or an `ssh://` context), and the
 * container is a name or id the daemon accepts.
 *
 * @module dsh-docker-workspace/service
 */
import { DockerError, contextArgs, dockerLimits, runDocker } from './docker.js'
import { DockerWorkspaceError } from './errors.js'
import { baseName, joinContainerPath, normalizeContainerPath } from './paths.js'
import { readTar, writeTar } from './tar.js'

/** Guards the panel against a directory with an unbounded number of entries. */
const MAX_DIR_ENTRIES = 5000
/** Default cap for a single file read over the wire. */
const DEFAULT_READ_LIMIT = 4 * 1024 * 1024
/**
 * Separator for `--format` output.
 *
 * The Docker CLI's `{{json .}}` template is pathologically slow on some hosts
 * (measured: 162s for 198 containers, against 0.5s for the same fields spelled
 * out). Explicit fields with a tab keep the call in the millisecond range, so the
 * plugin never builds a listing through `{{json .}}`.
 */
const FIELD_SEP = '\t'

/** Container fields requested from `docker ps`, in the order parsed below. */
const PS_FIELDS = '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.CreatedAt}}'
/** Context fields requested from `docker context ls` (`ContextType` is not a template field). */
const CONTEXT_FIELDS = '{{.Name}}\t{{.Description}}\t{{.DockerEndpoint}}\t{{.Current}}'

/** How long a listing stays fresh, so re-opening a dialog does not re-dial. */
const CACHE_TTL_MS = 15_000

/**
 * Map `find -printf %y` letters onto the plugin's entry types.
 * @param {string} letter - one type character from `find`.
 * @returns {'file' | 'dir' | 'symlink' | 'other'} the entry type.
 */
function typeFromFindLetter(letter) {
  if (letter === 'f') return 'file'
  if (letter === 'd') return 'dir'
  if (letter === 'l') return 'symlink'
  return 'other'
}

/**
 * Map `stat -c %F` wording onto the plugin's entry types.
 * @param {string} wording - the textual type from `stat`.
 * @returns {'file' | 'dir' | 'symlink' | 'other'} the entry type.
 */
function typeFromStatWording(wording) {
  if (wording.startsWith('regular')) return 'file'
  if (wording.startsWith('directory')) return 'dir'
  if (wording.startsWith('symbolic')) return 'symlink'
  return 'other'
}

/**
 * Parse NUL-separated `find -printf` records into entries.
 * @param {string} text - raw stdout.
 * @param {string} parent - the listed directory, used to build absolute paths.
 * @returns {Array<{ name: string, type: string, size: number, mtime: number, mode: number, path: string, linkTarget?: string }>} entries.
 */
export function parseFindListing(text, parent) {
  const tokens = text.split('\0')
  const entries = []
  for (let index = 0; index + 5 < tokens.length; index += 6) {
    const rawPath = tokens[index]
    if (rawPath === '') continue
    const name = rawPath.replace(/^\.\//, '')
    if (name === '' || name === '.' || name.includes('/')) continue
    const mtimeSeconds = Number.parseFloat(tokens[index + 3])
    entries.push({
      name,
      type: typeFromFindLetter(tokens[index + 1] ?? ''),
      size: Number.parseInt(tokens[index + 2] ?? '0', 10) || 0,
      mtime: Number.isFinite(mtimeSeconds) ? Math.round(mtimeSeconds * 1000) : 0,
      mode: Number.parseInt(tokens[index + 4] ?? '0', 8) || 0,
      path: joinContainerPath(parent, name),
      ...(tokens[index + 5] === '' ? {} : { linkTarget: tokens[index + 5] }),
    })
    if (entries.length >= MAX_DIR_ENTRIES) break
  }
  entries.sort((left, right) => {
    if (left.type === 'dir' && right.type !== 'dir') return -1
    if (right.type === 'dir' && left.type !== 'dir') return 1
    return left.name.localeCompare(right.name)
  })
  return entries
}

/**
 * The Docker workspace service.
 */
export class DockerWorkspaceService {
  /**
   * @param {object} options - service dependencies.
   * @param {Record<string, unknown>} [options.config] - plugin row config.
   * @param {import('./store.js').WorkspaceStore} options.store - record store.
   * @param {(message: string, detail?: unknown) => void} [options.log] - diagnostic sink.
   */
  constructor({ config = {}, store, log = () => {}, diagnostics }) {
    this.config = config
    this.store = store
    this.log = log
    this.diagnostics = diagnostics
    this.limits = dockerLimits(config)
    /** @type {{ create?: (path: string, title?: string) => Promise<{ id: unknown, title: string }>, delete?: (id: string) => Promise<unknown> } | undefined} */
    this.registry = undefined
    /** @type {((sessionId: string) => string | undefined) | undefined} */
    this.sessionCwd = undefined
    /** @type {Map<string, { at: number, value: any }>} short-lived listing cache */
    this.cache = new Map()
  }

  /**
   * Attach the harness workspace registry.
   *
   * The value is re-read on demand: at plugin activation the registry may not be
   * active yet, and capturing `undefined` once would silently disable project
   * registration for the rest of the process.
   * @param {() => { create?: Function, delete?: Function, list?: Function } | undefined} getter - resolves the service.
   * @returns {void}
   */
  useWorkspaceRegistry(getter) {
    this.getRegistry = typeof getter === 'function' ? getter : () => getter
  }

  /**
   * The workspace registry, resolved now.
   * @returns {{ create?: Function, delete?: Function, list?: Function } | undefined} the service when available.
   */
  registryNow() {
    if (this.registry !== undefined) return this.registry
    try {
      const found = typeof this.getRegistry === 'function' ? this.getRegistry() : undefined
      if (found !== undefined && found !== null) this.registry = found
    } catch (error) {
      this.log(`workspaceRegistry lookup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return this.registry
  }

  /**
   * Register the anchor directory as a harness workspace, when possible.
   * @param {string} mirrorPath - the anchor directory.
   * @param {string} title - display title.
   * @returns {Promise<{ id: string, title: string } | undefined>} the harness workspace, or undefined when unavailable.
   */
  async registerHarnessWorkspace(mirrorPath, title) {
    const registry = this.registryNow()
    if (registry === undefined || typeof registry.create !== 'function') {
      this.log('workspaceRegistry is unavailable, so the project list entry was not created')
      return undefined
    }
    try {
      const created = await registry.create(mirrorPath, title)
      return { id: String(created.id), title: created.title }
    } catch (error) {
      this.log(`harness workspace registration failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  /**
   * Make sure a record has a live harness workspace, and remember its id.
   *
   * A user can delete the project from the harness's own sidebar; the plugin's
   * record then outlives it. Re-adding the same container folder must restore the
   * entry instead of reporting success over an empty sidebar, and a stored id that
   * no longer exists must be replaced rather than trusted.
   * @param {Record<string, string>} record - the plugin record (mutated when the id changes).
   * @returns {Promise<{ id: string, title: string } | undefined>} the live harness workspace.
   */
  async ensureHarnessWorkspace(record) {
    const registry = this.registryNow()
    if (registry === undefined) return undefined
    const samePath = (left, right) => (process.platform === 'win32'
      ? left.toLowerCase() === right.toLowerCase()
      : left === right)

    if (typeof registry.list === 'function') {
      let live = []
      try {
        live = [...registry.list()]
      } catch {
        live = []
      }
      const found = live.find((entry) => typeof entry?.path === 'string' && samePath(entry.path, record.mirrorPath))
      if (found !== undefined) {
        const id = String(found.id)
        if (record.harnessWorkspaceId !== id) {
          record.harnessWorkspaceId = id
          record.updatedAt = new Date().toISOString()
          await this.store.put(record)
        }
        return { id, title: String(found.title ?? record.title) }
      }
    }

    const created = await this.registerHarnessWorkspace(record.mirrorPath, record.title)
    if (created === undefined) return undefined
    record.harnessWorkspaceId = created.id
    record.updatedAt = new Date().toISOString()
    await this.store.put(record)
    return created
  }
  /**
   * Remove the harness workspace that mirrors a record, so the project list does
   * not keep an entry whose anchor directory is gone.
   * @param {Record<string, string> | undefined} record - the plugin record.
   * @returns {Promise<boolean>} whether a harness workspace was deleted.
   */
  async unregisterHarnessWorkspace(record) {
    const id = record?.harnessWorkspaceId
    if (id === undefined || id === '') return false
    const registry = this.registryNow()
    if (registry === undefined || typeof registry.delete !== 'function') return false
    try {
      await registry.delete(id)
      return true
    } catch (error) {
      this.log(`harness workspace removal failed: ${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  /**
   * Restore project entries for records that never got one.
   *
   * A record with no `harnessWorkspaceId` was created while the registry was not
   * resolvable; the workspace was usable but never appeared in the project list.
   * Records that do carry an id are left alone on purpose: a missing entry there
   * means the user deleted the project themselves.
   * @returns {Promise<number>} how many entries were created.
   */
  async repairMissingHarnessWorkspaces() {
    if (this.registryNow() === undefined) return 0
    let repaired = 0
    for (const record of this.store.list()) {
      if (typeof record.harnessWorkspaceId === 'string' && record.harnessWorkspaceId !== '') continue
      const harness = await this.ensureHarnessWorkspace(record)
      if (harness !== undefined) repaired += 1
    }
    return repaired
  }

  /**
   * Run one CLI call with this service's limits.
   * @param {string[]} args - CLI arguments.
   * @param {{ input?: Buffer, timeoutMs?: number, signal?: AbortSignal, maxOutputBytes?: number }} [opts] - overrides.
   * @returns {Promise<{ stdout: Buffer, stderr: string }>} captured output.
   */
  run(args, opts = {}) {
    return runDocker(this.limits, args, opts)
  }

  /**
   * Normalize a target descriptor.
   * @param {{ context?: unknown, container?: unknown, path?: unknown }} raw - candidate.
   * @returns {{ context: string, container: string, path: string }} a usable target.
   * @throws {DockerWorkspaceError} when the container is missing or the path is invalid.
   */
  static target(raw) {
    const container = typeof raw?.container === 'string' ? raw.container.trim() : ''
    if (container === '') {
      throw new DockerWorkspaceError('NO_CONTAINER', 'a container name or id is required')
    }
    const context = typeof raw?.context === 'string' ? raw.context.trim() : ''
    return { context, container, path: normalizeContainerPath(raw?.path, '/') }
  }

  /**
   * List the Docker CLI contexts.
   * @param {{ force?: boolean }} [options] - `force` bypasses the short-lived cache.
   * @returns {Promise<Array<{ name: string, description: string, endpoint: string, current: boolean, type: string }>>} contexts.
   */
  async listContexts(options = {}) {
    const cached = options.force === true ? undefined : this.readCache('contexts')
    if (cached !== undefined) return cached
    const { stdout } = await this.run(
      ['context', 'ls', '--format', CONTEXT_FIELDS],
      { timeoutMs: 20_000 },
    )
    const contexts = []
    for (const line of stdout.toString('utf8').split('\n')) {
      if (line.trim() === '') continue
      const [name = '', description = '', endpoint = '', current = ''] = line.split(FIELD_SEP)
      if (name === '') continue
      contexts.push({
        name,
        description,
        endpoint,
        current: current === 'true',
        type: endpoint.startsWith('ssh://') ? 'ssh' : 'moby',
      })
    }
    contexts.sort((left, right) => (left.current === right.current ? left.name.localeCompare(right.name) : left.current ? -1 : 1))
    this.writeCache('contexts', contexts, options.force !== true)
    return contexts
  }

  /**
   * Check that one context answers, without listing anything.
   * @param {string} contextName - context name.
   * @returns {Promise<{ reachable: boolean, serverVersion?: string, error?: string }>} probe result.
   */
  async probeContext(contextName) {
    try {
      const { stdout } = await this.run([...contextArgs(contextName), 'info', '--format', '{{.ServerVersion}}'], { timeoutMs: 15_000 })
      return { reachable: true, serverVersion: stdout.toString('utf8').trim() }
    } catch (error) {
      return { reachable: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * List containers on a context.
   * @param {{ context?: string, all?: boolean, force?: boolean }} options - context, whether stopped containers are included, and cache bypass.
   * @returns {Promise<Array<{ id: string, name: string, image: string, state: string, status: string, createdAt: string }>>} containers.
   */
  async listContainers({ context, all = false, force = false } = {}) {
    const cacheKey = `containers:${context ?? ''}:${all === true ? 'all' : 'running'}`
    const cached = force === true ? undefined : this.readCache(cacheKey)
    if (cached !== undefined) return cached

    const args = [...contextArgs(context), 'ps', '--format', PS_FIELDS]
    if (all) args.push('--all')
    const { stdout } = await this.run(args, { timeoutMs: 60_000 })
    const containers = []
    for (const line of stdout.toString('utf8').split('\n')) {
      if (line.trim() === '') continue
      const [id = '', name = '', image = '', state = '', status = '', createdAt = ''] = line.split(FIELD_SEP)
      if (id === '') continue
      containers.push({ id, name: name === '' ? id : name, image, state, status, createdAt })
    }
    containers.sort((left, right) => left.name.localeCompare(right.name))
    this.writeCache(cacheKey, containers, force !== true)
    return containers
  }

  /**
   * Read one cache entry when it is still fresh.
   * @param {string} key - cache key.
   * @returns {any} the cached value, or undefined.
   */
  readCache(key) {
    const hit = this.cache.get(key)
    if (hit === undefined) return undefined
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      this.cache.delete(key)
      return undefined
    }
    return hit.value
  }

  /**
   * Store one cache entry.
   * @param {string} key - cache key.
   * @param {any} value - the value to keep.
   * @param {boolean} keep - false discards instead of storing.
   * @returns {void}
   */
  writeCache(key, value, keep) {
    if (keep === false) {
      this.cache.delete(key)
      return
    }
    this.cache.set(key, { at: Date.now(), value })
  }

  /**
   * List one container directory.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {unknown} path - container directory.
   * @param {AbortSignal} [signal] - cancellation.
   * @returns {Promise<{ path: string, entries: Array<Record<string, unknown>>, truncated: boolean }>} the listing.
   */
  async listDir(target, path, signal) {
    const location = normalizeContainerPath(path, '/')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: location })
    const prefix = contextArgs(context)

    try {
      const { stdout } = await this.run(
        [...prefix, 'exec', container, 'sh', '-c',
          'cd -- "$1" || exit 3; find . -maxdepth 1 -mindepth 1 -printf \'%p\\000%y\\000%s\\000%T@\\000%m\\000%l\\000\'',
          'sh', location],
        { signal, timeoutMs: 20_000 },
      )
      const entries = parseFindListing(stdout.toString('utf8'), location)
      return { path: location, entries, truncated: entries.length >= MAX_DIR_ENTRIES }
    } catch (findError) {
      if (findError instanceof DockerError && findError.code === 'ABORTED') throw findError
      // A minimal image without GNU find still gets a listing from `sh` + `stat`.
      // `%l` is a GNU extension (busybox has no such field), so the link target
      // comes from `readlink`, which both worlds provide.
      const fallback = await this.run(
        [...prefix, 'exec', container, 'sh', '-c',
          'cd -- "$1" || exit 3; for f in * .[!.]*; do [ -e "$f" ] || [ -L "$f" ] || continue; '
          + 'printf \'%s\\000\' "$f"; '
          + 'printf \'%s\\000\' "$(stat -c \'%F|%s|%Y|%a\' -- "$f" 2>/dev/null || echo other)"; '
          + 'printf \'%s\\000\' "$(readlink -- "$f" 2>/dev/null)"; done',
          'sh', location],
        { signal, timeoutMs: 20_000 },
      ).catch((error) => {
        throw new DockerWorkspaceError(
          error instanceof DockerError && error.code === 'NO_SUCH_CONTAINER' ? 'NO_SUCH_CONTAINER' : 'LIST_FAILED',
          `cannot list ${location} in ${container}: ${error instanceof Error ? error.message : String(error)}`,
        )
      })
      return { path: location, entries: parseShellListing(fallback.stdout.toString('utf8'), location), truncated: false }
    }
  }

  /**
   * Stat one container path.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {unknown} path - container path.
   * @param {AbortSignal} [signal] - cancellation.
   * @returns {Promise<{ path: string, name: string, type: string, size: number, mtime: number, mode: number }>} path facts.
   */
  async statPath(target, path, signal) {
    const location = normalizeContainerPath(path, '/')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: location })
    let stdout
    try {
      const result = await this.run(
        [...contextArgs(context), 'exec', container, 'stat', '-c', '%F|%s|%Y|%a', '--', location],
        { signal, timeoutMs: 20_000 },
      )
      stdout = result.stdout.toString('utf8').trim()
    } catch (error) {
      if (error instanceof DockerError && error.code === 'ENOENT') {
        throw new DockerWorkspaceError('ENOENT', `no such path in ${container}: ${location}`)
      }
      throw error
    }
    const [wording, size, mtime, mode] = stdout.split('|')
    return {
      path: location,
      name: baseName(location),
      type: typeFromStatWording(wording ?? ''),
      size: Number.parseInt(size ?? '0', 10) || 0,
      mtime: (Number.parseInt(mtime ?? '0', 10) || 0) * 1000,
      mode: Number.parseInt(mode ?? '0', 8) || 0,
    }
  }

  /**
   * Read one container file's bytes.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {unknown} path - container file path.
   * @param {{ maxBytes?: number, signal?: AbortSignal }} [options] - size cap and cancellation.
   * @returns {Promise<{ path: string, name: string, size: number, mtime: number, mode: number, data: Buffer }>} the file.
   */
  async readFile(target, path, options = {}) {
    const location = normalizeContainerPath(path, '/')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: location })
    const limit = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : DEFAULT_READ_LIMIT

    const info = await this.statPath({ context, container }, location, options.signal)
    if (info.type === 'dir') {
      throw new DockerWorkspaceError('IS_A_DIRECTORY', `${location} is a directory in ${container}`)
    }
    if (info.size > limit) {
      throw new DockerWorkspaceError('TOO_LARGE', `${location} is ${info.size} bytes, above the ${limit}-byte read limit`)
    }

    const { stdout } = await this.run(
      [...contextArgs(context), 'cp', `${container}:${location}`, '-'],
      { signal: options.signal, timeoutMs: 60_000 },
    )
    const archive = readTar(stdout)
    const file = archive.find((entry) => entry.type === 'file')
    if (file === undefined) {
      const link = archive.find((entry) => entry.type === 'symlink')
      if (link !== undefined) {
        throw new DockerWorkspaceError('IS_SYMLINK', `${location} is a symlink to ${link.linkname}`)
      }
      throw new DockerWorkspaceError('NOT_A_FILE', `${location} is not a regular file in ${container}`)
    }
    return { path: location, name: baseName(location), size: file.size, mtime: info.mtime, mode: file.mode, data: file.data }
  }

  /**
   * Write bytes to a container path, creating the parent directory when needed.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {unknown} path - destination container path.
   * @param {Buffer | string} data - file contents.
   * @param {{ signal?: AbortSignal }} [options] - cancellation.
   * @returns {Promise<{ path: string, size: number }>} what was written.
   */
  async writeFile(target, path, data, options = {}) {
    const location = normalizeContainerPath(path, '/')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: location })
    if (location === '/') throw new DockerWorkspaceError('IS_A_DIRECTORY', 'cannot write to the container root')
    const parent = location.slice(0, location.lastIndexOf('/')) || '/'
    const name = baseName(location)

    await this.run([...contextArgs(context), 'exec', container, 'mkdir', '-p', '--', parent], {
      signal: options.signal, timeoutMs: 20_000,
    })
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
    await this.run([...contextArgs(context), 'cp', '-', `${container}:${parent}`], {
      input: writeTar([{ name, data: buffer, mode: 0o644 }]),
      signal: options.signal,
      timeoutMs: 60_000,
    })
    return { path: location, size: buffer.length }
  }

  /**
   * Create a directory inside the container.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {unknown} path - directory path.
   * @param {{ signal?: AbortSignal }} [options] - cancellation.
   * @returns {Promise<{ path: string }>} the created directory.
   */
  async makeDirectory(target, path, options = {}) {
    const location = normalizeContainerPath(path, '/')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: location })
    await this.run([...contextArgs(context), 'exec', container, 'mkdir', '-p', '--', location], {
      signal: options.signal, timeoutMs: 20_000,
    })
    return { path: location }
  }

  /**
   * Run a shell command inside the container.
   * @param {{ context?: string, container: string }} target - container identity.
   * @param {string} command - command line for `sh -c`.
   * @param {{ workdir?: unknown, timeoutMs?: number, signal?: AbortSignal }} [options] - working directory and deadline.
   * @returns {Promise<{ stdout: string, stderr: string, code: number, truncated: boolean }>} command output.
   */
  async exec(target, command, options = {}) {
    const text = typeof command === 'string' ? command.trim() : ''
    if (text === '') throw new DockerWorkspaceError('INVALID_COMMAND', 'a command is required')
    const { context, container } = DockerWorkspaceService.target({ ...target, path: '/' })
    const workdir = options.workdir === undefined || options.workdir === null
      ? undefined
      : normalizeContainerPath(options.workdir, '/')
    const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(options.timeoutMs, 600_000)
      : 120_000
    const args = [...contextArgs(context), 'exec']
    if (workdir !== undefined) args.push('-w', workdir)
    args.push(container, 'sh', '-c', text)
    try {
      const { stdout, stderr } = await this.run(args, { timeoutMs, signal: options.signal })
      return { stdout: stdout.toString('utf8'), stderr, code: 0, truncated: false }
    } catch (error) {
      if (error instanceof DockerError) {
        return {
          stdout: '',
          stderr: error.stderr === '' ? error.message : error.stderr,
          code: typeof error.exitCode === 'number' ? error.exitCode : 1,
          truncated: false,
        }
      }
      throw error
    }
  }

  /**
   * Attach the session lookup, so the sidebar tab can name the workspace of the
   * session it was opened in.
   * @param {(sessionId: string) => string | undefined} resolveCwd - returns a session's recorded cwd.
   * @returns {void}
   */
  useSessionLookup(resolveCwd) {
    this.sessionCwd = resolveCwd
  }

  /**
   * The Docker workspace bound to one session, if any.
   * @param {string} sessionId - session id from the browser.
   * @returns {{ workspace: Record<string, string> | null, cwd?: string }} the binding and the recorded cwd.
   */
  workspaceForSession(sessionId) {
    const cwd = typeof this.sessionCwd === 'function' ? this.sessionCwd(String(sessionId)) : undefined
    if (typeof cwd !== 'string' || cwd === '') return { workspace: null }
    const record = this.store.findByMirror(cwd)
    return { workspace: record ?? null, cwd }
  }

  /**
   * Recent diagnostic lines, for the panel and for support.
   * @returns {{ file?: string, tail: string[] }} the log location and its newest lines.
   */
  recentDiagnostics() {
    if (this.diagnostics === undefined) return { tail: [] }
    return { file: this.diagnostics.file, tail: this.diagnostics.tail(20) }
  }

  /**
   * Records whose project entry is missing from the harness list.
   * @returns {Array<{ id: string, title: string }>} the affected records.
   */
  missingProjectEntries() {
    return this.store.list()
      .filter((record) => typeof record.harnessWorkspaceId !== 'string' || record.harnessWorkspaceId === '')
      .map((record) => ({ id: record.id, title: record.title }))
  }

  /**
   * Every stored workspace record.
   * @returns {Array<Record<string, string>>} records, newest first.
   */
  listWorkspaces() {
    return this.store.list()
  }

  /**
   * Make sure every anchor directory carries the marker that explains it.
   *
   * Records created before the marker existed would otherwise keep showing an
   * empty folder in the native Files panel.
   * @returns {Promise<void>} resolves after the best-effort pass.
   */
  async ensureAnchorMarkers() {
    for (const record of this.store.list()) {
      if (typeof record.mirrorPath !== 'string' || record.mirrorPath === '') continue
      await this.store.writeMarker(record.mirrorPath, record)
    }
  }

  /**
   * Resolve a caller's workspace reference into a container target.
   * @param {{ workspaceId?: string, workspacePath?: string, context?: string, container?: string, path?: string }} [ref] - explicit or session-derived reference.
   * @returns {{ id?: string, title?: string, context: string, container: string, path: string }} the target.
   * @throws {DockerWorkspaceError} when nothing resolves to a container.
   */
  resolve(ref = {}) {
    const id = typeof ref.workspaceId === 'string' ? ref.workspaceId : ''
    if (id !== '') {
      const record = this.store.get(id)
      if (record === undefined) throw new DockerWorkspaceError('NO_SUCH_WORKSPACE', `unknown workspace: ${id}`)
      return { id: record.id, title: record.title, context: record.context, container: record.container, path: record.path }
    }
    const sessionPath = typeof ref.workspacePath === 'string' ? ref.workspacePath : ''
    if (sessionPath !== '') {
      const record = this.store.findByMirror(sessionPath)
      if (record === undefined) {
        throw new DockerWorkspaceError('NO_WORKSPACE', `this session's directory is not a Docker workspace: ${sessionPath}`)
      }
      return { id: record.id, title: record.title, context: record.context, container: record.container, path: record.path }
    }
    if (typeof ref.container === 'string' && ref.container.trim() !== '') {
      return {
        context: typeof ref.context === 'string' ? ref.context : '',
        container: ref.container,
        path: normalizeContainerPath(ref.path, '/'),
      }
    }
    throw new DockerWorkspaceError('NO_WORKSPACE', 'no Docker workspace is bound to this session; pass workspaceId or container')
  }

  /**
   * The CLI's current context name.
   *
   * A record must carry a concrete context: `''` and the current context name
   * address the same daemon, so storing `''` would create a second record for a
   * folder that already has one. Everything else may omit the context and let the
   * CLI resolve it.
   *
   * @returns {Promise<string>} the current context name, or `''` when unknown.
   */
  async currentContext() {
    try {
      const { stdout } = await this.run(['context', 'show'], { timeoutMs: 10_000 })
      return stdout.toString('utf8').trim()
    } catch {
      return ''
    }
  }

  /**
   * Add a container folder as a workspace.
   *
   * The record is the plugin's own truth. The harness workspace is registered on a
   * real anchor directory so a session can be started in it and DSH can group that
   * session; registration failure is reported but does not undo the add.
   *
   * @param {{ context?: string, container: string, path?: string, title?: string }} request - the container folder.
   * @returns {Promise<{ workspace: Record<string, string>, harness?: { id: string, title: string }, harnessError?: string }>} the created record.
   */
  async addWorkspace(request) {
    const target = DockerWorkspaceService.target(request)
    if (target.context === '') target.context = await this.currentContext()
    if (target.context === '') {
      throw new DockerWorkspaceError('NO_CONTEXT', 'a Docker context is required')
    }
    const info = await this.statPath(target, target.path)
    if (info.type !== 'dir') {
      throw new DockerWorkspaceError('NOT_A_DIRECTORY', `${target.path} is not a directory in ${target.container}`)
    }

    const existing = this.store.findTarget(target)
    if (existing !== undefined) {
      // The container folder is already known. The harness entry may still be
      // missing (a user can delete the project from the harness's own sidebar), so
      // restore it instead of reporting success over an empty sidebar.
      const harness = await this.ensureHarnessWorkspace(existing)
      this.log(`add ${target.context}:${target.container}${target.path}: existing record, project entry ${harness === undefined ? 'MISSING' : `ok (${harness.id})`}`)
      return { workspace: existing, created: false, ...(harness === undefined ? {} : { harness }) }
    }

    const title = typeof request?.title === 'string' && request.title.trim() !== ''
      ? request.title.trim()
      : `${target.container}:${target.path === '/' ? 'root' : target.path}`
    const mirrorPath = await this.store.createAnchor(target)
    const now = new Date().toISOString()
    const record = {
      id: `${target.context}:${target.container}:${target.path}`,
      title,
      context: target.context,
      container: target.container,
      path: target.path,
      mirrorPath,
      createdAt: now,
      updatedAt: now,
    }

    // `ensureHarnessWorkspace` also persists the record once it knows the id.
    const harness = await this.ensureHarnessWorkspace(record)
    if (harness === undefined) await this.store.put(record)
    this.log(`add ${target.context}:${target.container}${target.path}: created, project entry ${harness === undefined ? 'MISSING' : `ok (${harness.id})`}`)
    return { workspace: record, created: true, ...(harness === undefined ? {} : { harness }) }
  }

  /**
   * Remove a workspace record, its harness workspace entry and its anchor
   * directory. Container files are never touched.
   * @param {string} id - record id.
   * @returns {Promise<{ removed: boolean, harnessRemoved: boolean }>} what was deleted.
   */
  async removeWorkspace(id) {
    const record = this.store.get(String(id))
    const harnessRemoved = await this.unregisterHarnessWorkspace(record)
    const removed = await this.store.remove(String(id))
    this.log(`remove ${id}: record ${removed ? 'deleted' : 'was absent'}, project entry ${harnessRemoved ? 'deleted' : 'not present'}`)
    return { removed, harnessRemoved }
  }
}

/**
 * Parse the `sh` + `stat` fallback listing, which emits three tokens per entry:
 * the name, `type|size|mtime|mode`, and the symlink target (empty when none).
 * @param {string} text - raw stdout.
 * @param {string} parent - the listed directory.
 * @returns {Array<Record<string, unknown>>} entries.
 */
export function parseShellListing(text, parent) {
  const tokens = text.split('\0')
  const entries = []
  for (let index = 0; index + 2 < tokens.length; index += 3) {
    const name = tokens[index]
    const details = tokens[index + 1]
    const linkTarget = tokens[index + 2]
    if (name === undefined || name === '' || details === undefined) continue
    const [wording, size, mtime, mode] = details.split('|')
    entries.push({
      name,
      type: typeFromStatWording(wording ?? ''),
      size: Number.parseInt(size ?? '0', 10) || 0,
      mtime: (Number.parseInt(mtime ?? '0', 10) || 0) * 1000,
      mode: Number.parseInt(mode ?? '0', 8) || 0,
      path: joinContainerPath(parent, name),
      ...(linkTarget === undefined || linkTarget === '' ? {} : { linkTarget }),
    })
    if (entries.length >= MAX_DIR_ENTRIES) break
  }
  entries.sort((left, right) => {
    if (left.type === 'dir' && right.type !== 'dir') return -1
    if (right.type === 'dir' && left.type !== 'dir') return 1
    return String(left.name).localeCompare(String(right.name))
  })
  return entries
}

