/**
 * Thin, dependency-free layer over the `docker` CLI.
 *
 * Every container operation in this plugin goes through here, so the rest of the
 * plugin never spawns processes. Two properties matter:
 *
 * - The `--context` flag is always explicit. A remote context (`ssh://host`) is
 *   reached by the CLI itself, which is what makes "remote docker context" work
 *   without this plugin owning an SSH client.
 * - Output is collected as Buffers. `docker cp <ref> -` streams a tar archive, and
 *   decoding it as text would corrupt binary files.
 *
 * @module dsh-docker-workspace/docker
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

/** A failed docker invocation, carrying the CLI's own stderr. */
export class DockerError extends Error {
  /**
   * @param {string} message - human-readable failure.
   * @param {object} [details] - `code` is a stable plugin error code.
   * @param {string} [details.code] - stable error code for the wire.
   * @param {number} [details.exitCode] - CLI exit status, when it ran.
   * @param {string} [details.stderr] - captured stderr, trimmed.
   * @param {string[]} [details.argv] - the arguments, for diagnostics.
   */
  constructor(message, details = {}) {
    super(message)
    this.name = 'DockerError'
    this.code = details.code ?? 'DOCKER_FAILED'
    this.exitCode = details.exitCode
    this.stderr = details.stderr ?? ''
    this.argv = details.argv ?? []
  }
}

/** Common install locations, used only when PATH resolution fails. */
const WINDOWS_FALLBACKS = [
  'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe',
  'C:\\Program Files\\Docker\\Docker\\resources\\docker.exe',
]

/**
 * Decide which `docker` executable to run.
 * @param {string | undefined} configured - explicit path from plugin config.
 * @returns {string} executable name or absolute path.
 */
export function resolveDockerPath(configured) {
  if (typeof configured === 'string' && configured.trim() !== '') return configured.trim()
  if (process.platform === 'win32') {
    for (const candidate of WINDOWS_FALLBACKS) {
      if (existsSync(candidate)) return candidate
    }
  }
  return 'docker'
}

/**
 * Build the shared option object once so every call honours the same limits.
 * @param {object} [options] - plugin configuration values.
 * @param {string} [options.dockerPath] - explicit CLI path.
 * @param {number} [options.timeoutMs] - per-invocation deadline.
 * @param {number} [options.maxOutputBytes] - guard against unbounded output.
 * @returns {{ dockerPath: string, timeoutMs: number, maxOutputBytes: number }}
 */
export function dockerLimits(options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
  const maxOutputBytes = Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0
    ? options.maxOutputBytes
    : 64 * 1024 * 1024
  return { dockerPath: resolveDockerPath(options.dockerPath), timeoutMs, maxOutputBytes }
}

/**
 * Run the CLI and collect its output.
 * @param {{ dockerPath: string, timeoutMs: number, maxOutputBytes: number }} limits - resolved limits.
 * @param {string[]} args - CLI arguments after the executable.
 * @param {{ input?: Buffer | string, timeoutMs?: number, signal?: AbortSignal, maxOutputBytes?: number }} [opts] - per-call overrides.
 * @returns {Promise<{ stdout: Buffer, stderr: string }>} captured streams.
 */
export function runDocker(limits, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? limits.timeoutMs
  const maxOutputBytes = opts.maxOutputBytes ?? limits.maxOutputBytes
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted === true) {
      reject(new DockerError('docker: aborted before start', { code: 'ABORTED', argv: args }))
      return
    }
    let child
    try {
      child = spawn(limits.dockerPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, DOCKER_CLI_HINTS: 'false' },
      })
    } catch (error) {
      reject(new DockerError(`cannot start docker: ${error.message}`, { code: 'DOCKER_MISSING', argv: args }))
      return
    }

    const chunks = []
    const errChunks = []
    let size = 0
    let settled = false
    let killedForSize = false
    let timedOut = false
    let aborted = false

    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    const onAbort = () => {
      if (settled) return
      aborted = true
      child.kill('SIGKILL')
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      fn(value)
    }

    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (size > maxOutputBytes) {
        killedForSize = true
        child.kill('SIGKILL')
        return
      }
      chunks.push(chunk)
    })
    child.stderr.on('data', (chunk) => {
      if (errChunks.length < 400) errChunks.push(chunk)
    })

    child.on('error', (error) => {
      finish(reject, new DockerError(`cannot start docker (${limits.dockerPath}): ${error.message}`, {
        code: 'DOCKER_MISSING',
        argv: args,
      }))
    })

    child.on('close', (code) => {
      const stderr = Buffer.concat(errChunks).toString('utf8').trim()
      if (aborted) {
        finish(reject, new DockerError('docker: aborted', { code: 'ABORTED', stderr, argv: args }))
        return
      }
      if (timedOut) {
        // A killed process reports no exit code; saying "docker is unavailable"
        // here would hide the real cause from the user.
        finish(reject, new DockerError(`docker did not finish within ${Math.round(timeoutMs / 1000)}s`, {
          code: 'TIMEOUT', stderr, argv: args,
        }))
        return
      }
      if (killedForSize) {
        finish(reject, new DockerError(`docker output exceeded ${maxOutputBytes} bytes`, {
          code: 'OUTPUT_TOO_LARGE', exitCode: code ?? undefined, stderr, argv: args,
        }))
        return
      }
      if (code !== 0) {
        const message = stderr === '' ? `docker exited with code ${code}` : stderr
        finish(reject, new DockerError(message, {
          code: classifyStderr(stderr), exitCode: code ?? undefined, stderr, argv: args,
        }))
        return
      }
      finish(resolve, { stdout: Buffer.concat(chunks), stderr })
    })

    if (opts.input !== undefined) {
      child.stdin.on('error', () => {})
      child.stdin.end(opts.input)
    } else {
      child.stdin.end()
    }
  })
}

/**
 * Map common CLI failures onto stable codes the UI can translate.
 * @param {string} stderr - trimmed CLI stderr.
 * @returns {string} a stable plugin error code.
 */
export function classifyStderr(stderr) {
  const text = stderr.toLowerCase()
  if (text.includes('i/o timeout') || text.includes('deadline exceeded') || text.includes('operation timed out')) return 'TIMEOUT'
  if (text.includes('cannot connect to the docker daemon') || text.includes('is the docker daemon running')) return 'DAEMON_UNREACHABLE'
  if (text.includes('permission denied')) return 'PERMISSION_DENIED'
  if (text.includes('no such container')) return 'NO_SUCH_CONTAINER'
  if (text.includes('no such file or directory') || text.includes('could not find the file')) return 'ENOENT'
  if (text.includes('is not a directory')) return 'NOT_A_DIRECTORY'
  if (text.includes('context') && text.includes('does not exist')) return 'NO_SUCH_CONTEXT'
  if (text.includes('command not found') || text.includes('executable file not found')) return 'NO_SHELL'
  if (text.includes('is a directory')) return 'IS_A_DIRECTORY'
  return 'DOCKER_FAILED'
}

/**
 * Argument prefix that selects a context explicitly.
 * @param {string} contextName - context name, `''`/`default` for the CLI default.
 * @returns {string[]} leading CLI arguments.
 */
export function contextArgs(contextName) {
  const name = typeof contextName === 'string' ? contextName.trim() : ''
  if (name === '' || name === 'default') return []
  return ['--context', name]
}
