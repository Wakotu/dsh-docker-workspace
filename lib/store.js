/**
 * Durable workspace records.
 *
 * DSH itself only accepts a real host directory as a workspace
 * (`workspaceRegistry.create` canonicalizes with `fs.realpath`), so a container
 * folder cannot be one. This store keeps the truth the harness cannot hold — the
 * context, container and container path — beside a small real directory that is
 * registered with DSH as the workspace anchor. Sessions started in that anchor
 * resolve back to the container through the record, which is also how the agent
 * tools decide which container a session means.
 *
 * Writes are atomic (temp file then rename) so a crash cannot leave a half-written
 * registry, and every entry is validated on load rather than trusted.
 *
 * @module dsh-docker-workspace/store
 */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { baseName, normalizeContainerPath, slug } from './paths.js'

/**
 * Resolve the plugin's own directory.
 * @param {string | undefined} configured - `rootDir` from plugin config.
 * @returns {string} absolute directory for records and mirror anchors.
 */
export function resolveRootDir(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'docker-workspaces')
}

/**
 * Validate one stored record, dropping unknown fields.
 * @param {unknown} raw - candidate record.
 * @returns {{ id: string, title: string, context: string, container: string, path: string, mirrorPath: string, harnessWorkspaceId?: string, createdAt: string, updatedAt: string } | undefined} the record, or undefined when unusable.
 */
function normalizeRecord(raw) {
  if (raw === null || typeof raw !== 'object') return undefined
  const source = /** @type {Record<string, unknown>} */ (raw)
  const id = typeof source.id === 'string' ? source.id : ''
  const container = typeof source.container === 'string' ? source.container : ''
  const mirrorPath = typeof source.mirrorPath === 'string' ? source.mirrorPath : ''
  if (id === '' || container === '' || mirrorPath === '') return undefined
  let containerPath
  try {
    containerPath = normalizeContainerPath(source.path, '/')
  } catch {
    return undefined
  }
  const createdAt = typeof source.createdAt === 'string' ? source.createdAt : new Date(0).toISOString()
  return {
    id,
    title: typeof source.title === 'string' && source.title !== '' ? source.title : baseName(containerPath),
    context: typeof source.context === 'string' ? source.context : '',
    container,
    path: containerPath,
    mirrorPath,
    ...(typeof source.harnessWorkspaceId === 'string' && source.harnessWorkspaceId !== ''
      ? { harnessWorkspaceId: source.harnessWorkspaceId }
      : {}),
    createdAt,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : createdAt,
  }
}

/**
 * The workspace record store.
 */
export class WorkspaceStore {
  /**
   * @param {string} rootDir - directory holding `workspaces.json` and mirrors.
   */
  constructor(rootDir) {
    this.rootDir = rootDir
    this.file = join(rootDir, 'workspaces.json')
    /** @type {Map<string, ReturnType<typeof normalizeRecord>>} */
    this.records = new Map()
    this.loaded = false
  }

  /**
   * Read the registry from disk once, tolerating a missing or damaged file.
   * @returns {Promise<void>} resolves after the in-memory map is ready.
   */
  async load() {
    if (this.loaded) return
    this.loaded = true
    let text
    try {
      text = await readFile(this.file, 'utf8')
    } catch {
      return
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch {
      return
    }
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.workspaces) ? parsed.workspaces : []
    for (const entry of list) {
      const record = normalizeRecord(entry)
      if (record !== undefined) this.records.set(record.id, record)
    }
  }

  /**
   * Persist the current registry, atomically.
   * @returns {Promise<void>} resolves after the rename.
   */
  async save() {
    await mkdir(dirname(this.file), { recursive: true })
    const body = `${JSON.stringify({ version: 1, workspaces: this.list() }, null, 2)}\n`
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, body, 'utf8')
    await rename(temp, this.file)
  }

  /**
   * Every record, newest first.
   * @returns {Array<Record<string, string>>} the records.
   */
  list() {
    return [...this.records.values()]
      .filter((record) => record !== undefined)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  /**
   * Look a record up by id.
   * @param {string} id - workspace id.
   * @returns {Record<string, string> | undefined} the record.
   */
  get(id) {
    return this.records.get(id)
  }

  /**
   * Look a record up by its anchor directory, case-insensitively on Windows.
   * @param {string | undefined} mirrorPath - a session cwd.
   * @returns {Record<string, string> | undefined} the matching record.
   */
  findByMirror(mirrorPath) {
    if (typeof mirrorPath !== 'string' || mirrorPath === '') return undefined
    const needle = process.platform === 'win32' ? mirrorPath.toLowerCase() : mirrorPath
    for (const record of this.records.values()) {
      if (record === undefined) continue
      const candidate = process.platform === 'win32' ? record.mirrorPath.toLowerCase() : record.mirrorPath
      if (candidate === needle) return record
    }
    return undefined
  }

  /**
   * Look a record up by context, container and path.
   * @param {{ context: string, container: string, path: string }} key - the container target.
   * @returns {Record<string, string> | undefined} the matching record.
   */
  findTarget(key) {
    for (const record of this.records.values()) {
      if (record === undefined) continue
      if (record.context === key.context && record.container === key.container && record.path === key.path) {
        return record
      }
    }
    return undefined
  }

  /**
   * Insert or replace a record.
   * @param {Record<string, string>} record - a normalized record.
   * @returns {Promise<Record<string, string>>} the stored record.
   */
  async put(record) {
    this.records.set(record.id, record)
    await this.save()
    return record
  }

  /**
   * Delete a record and its anchor directory.
   * @param {string} id - workspace id.
   * @returns {Promise<boolean>} whether a record was removed.
   */
  async remove(id) {
    const record = this.records.get(id)
    if (record === undefined) return false
    this.records.delete(id)
    await this.save()
    try {
      await rm(record.mirrorPath, { recursive: true, force: true })
    } catch {
      // The anchor is a convenience, not data: a failed cleanup must not fail the delete.
    }
    return true
  }

  /**
   * Create the anchor directory for a new record and leave a marker file in it.
   *
   * The anchor exists only because the harness requires a real host directory for
   * a workspace. Without a note, the native Files panel shows it as an empty
   * folder and looks broken; the marker says where the files really live.
   * @param {{ context: string, container: string, path: string }} target - the container target.
   * @returns {Promise<string>} absolute anchor path.
   */
  async createAnchor(target) {
    const id = randomUUID()
    const label = `${slug(target.context || 'default')}-${slug(target.container)}-${slug(baseName(target.path))}-${id.slice(0, 8)}`
    const mirrorPath = join(this.rootDir, 'anchors', label)
    await mkdir(mirrorPath, { recursive: true })
    await this.writeMarker(mirrorPath, target)
    return mirrorPath
  }

  /**
   * Write the explanatory marker into an anchor directory, when absent.
   * @param {string} mirrorPath - the anchor directory.
   * @param {{ context: string, container: string, path: string }} target - the container target.
   * @returns {Promise<void>} resolves after the write attempt.
   */
  async writeMarker(mirrorPath, target) {
    const marker = join(mirrorPath, 'README.md')
    const body = [
      '# Docker workspace anchor',
      '',
      'This directory is a placeholder, not a copy of your files.',
      '',
      `The real folder is \`${target.path}\` inside container \`${target.container}\``,
      `on Docker context \`${target.context || 'default'}\`.`,
      '',
      'Browse, preview and download those files from the **Docker workspaces** panel',
      '(the Docker icon in the sidebar). The agent reaches them through the `dw_*` tools,',
      'and `docker exec` shows the same content.',
      '',
    ].join('\n')
    try {
      await writeFile(marker, body, { encoding: 'utf8', flag: 'wx' })
    } catch {
      // An existing marker is fine; a failure here must not fail the workspace.
    }
  }
}
