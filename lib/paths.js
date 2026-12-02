/**
 * Container path rules.
 *
 * A container path is a POSIX absolute path that always starts at `/` and never
 * escapes its own root. Rejecting `..` traversal here, rather than trusting the
 * shell inside `docker exec`, is what keeps "browse this folder" from becoming
 * "read any file in the container": every entry point normalizes through
 * {@link normalizeContainerPath} before the path reaches the CLI.
 *
 * @module dsh-docker-workspace/paths
 */
import { DockerWorkspaceError } from './errors.js'

/**
 * Normalize a user-supplied container path.
 * @param {unknown} raw - candidate path from the wire, a tool argument or a record.
 * @param {string} [fallback] - value used when `raw` is empty.
 * @returns {string} an absolute POSIX path with no `.`/`..` segments and no trailing slash (except `/`).
 * @throws {DockerWorkspaceError} when the path is not a usable container path.
 */
export function normalizeContainerPath(raw, fallback = '/') {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const source = text === '' ? fallback : text
  if (source === '') {
    throw new DockerWorkspaceError('INVALID_PATH', 'a container path is required')
  }
  if (source.includes('\0')) {
    throw new DockerWorkspaceError('INVALID_PATH', 'a container path cannot contain a NUL byte')
  }
  const segments = source.split('/')
  const out = []
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (out.length === 0) {
        throw new DockerWorkspaceError('INVALID_PATH', `container path escapes its root: ${source}`)
      }
      out.pop()
      continue
    }
    out.push(segment)
  }
  return `/${out.join('/')}`.replace(/\/+$/, '') || '/'
}

/**
 * Join a container directory with a child name, staying inside the directory.
 * @param {string} parent - normalized parent path.
 * @param {string} name - one path segment (not a path).
 * @returns {string} the joined absolute path.
 */
export function joinContainerPath(parent, name) {
  if (typeof name !== 'string' || name === '' || name.includes('/') || name.includes('\0')) {
    throw new DockerWorkspaceError('INVALID_PATH', `invalid child name: ${String(name)}`)
  }
  return parent === '/' ? `/${name}` : `${parent}/${name}`
}

/**
 * The last segment of a container path, used as a default workspace title.
 * @param {string} path - normalized container path.
 * @returns {string} the final segment, or `/` for the root.
 */
export function baseName(path) {
  if (path === '/') return '/'
  const index = path.lastIndexOf('/')
  return index === -1 ? path : path.slice(index + 1)
}

/**
 * A filesystem-safe slug for a generated workspace directory.
 * @param {string} value - any label (context, container, title).
 * @returns {string} lowercase `[a-z0-9-]` text of at most 40 characters.
 */
export function slug(value) {
  const cleaned = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return (cleaned === '' ? 'docker' : cleaned).slice(0, 40)
}

/**
 * Whether a path is the given directory or lies inside it.
 * @param {string} parent - normalized container directory.
 * @param {string} candidate - normalized candidate path.
 * @returns {boolean} true when `candidate` is inside `parent`.
 */
export function isInside(parent, candidate) {
  if (parent === '/') return candidate.startsWith('/')
  return candidate === parent || candidate.startsWith(`${parent}/`)
}
