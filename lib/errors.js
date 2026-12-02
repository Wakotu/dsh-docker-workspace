/**
 * Error values shared by the host service, the route and the tools.
 *
 * A single error type lets every caller — the panel over HTTP and the agent
 * through a tool — receive the same stable `code` plus a readable message,
 * instead of each translating raw CLI stderr on its own.
 *
 * @module dsh-docker-workspace/errors
 */

/**
 * A failure the user can act on, addressed by a stable code.
 */
export class DockerWorkspaceError extends Error {
  /**
   * @param {string} code - stable identifier such as `ENOENT` or `NOT_A_DIRECTORY`.
   * @param {string} message - human-readable explanation.
   * @param {object} [details] - extra fields copied onto the error.
   */
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'DockerWorkspaceError'
    this.code = code
    Object.assign(this, details)
  }
}

/** A malformed tar archive received from the Docker daemon. */
export class TarFormatError extends DockerWorkspaceError {
  /**
   * @param {string} message - what could not be decoded.
   */
  constructor(message) {
    super('TAR_FORMAT', message)
    this.name = 'TarFormatError'
  }
}

/**
 * Normalize any thrown value into `{ code, message }` for the wire.
 * @param {unknown} error - whatever a handler threw.
 * @returns {{ code: string, message: string }} a stable shape.
 */
export function toWireError(error) {
  if (error !== null && typeof error === 'object') {
    const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'INTERNAL'
    const message = typeof error.message === 'string' && error.message !== '' ? error.message : String(error)
    return { code, message }
  }
  return { code: 'INTERNAL', message: String(error) }
}
