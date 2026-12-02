/**
 * A small on-disk diagnostic log.
 *
 * The packaged desktop host does not persist a plugin's `console.warn`, so a
 * registration failure used to leave no trace the user or a maintainer could
 * read. This keeps the last few hundred lines next to the workspace records,
 * where they can be found without developer tools.
 *
 * @module dsh-docker-workspace/diagnostics
 */
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Rotate before the file grows past this size. */
const MAX_BYTES = 512 * 1024

/**
 * Create the diagnostic log.
 * @param {string} file - absolute path of the log file.
 * @param {{ keepLines?: number }} [options] - in-memory tail size.
 * @returns {{ write: (message: string) => void, tail: (count?: number) => string[], file: string }} the log.
 */
export function createDiagnosticsLog(file, options = {}) {
  const keepLines = Number.isFinite(options.keepLines) ? Number(options.keepLines) : 60
  /** @type {string[]} */
  const recent = []

  return {
    file,

    /**
     * Record one line. Never throws: diagnostics must not break a feature.
     * @param {string} message - what happened.
     * @returns {void}
     */
    write(message) {
      const line = `${new Date().toISOString()} ${message}`
      recent.push(line)
      if (recent.length > keepLines) recent.splice(0, recent.length - keepLines)
      console.warn(`dsh-docker-workspace: ${message}`)
      void (async () => {
        try {
          await mkdir(dirname(file), { recursive: true })
          try {
            const info = await stat(file)
            if (info.size > MAX_BYTES) await rename(file, `${file}.1`).catch(() => {})
          } catch {
            // The file does not exist yet.
          }
          await appendFile(file, `${line}\n`, 'utf8')
        } catch {
          // Losing a diagnostic line must never surface as a feature failure.
        }
      })()
    },

    /**
     * The most recent lines, newest last.
     * @param {number} [count] - how many to return.
     * @returns {string[]} the lines.
     */
    tail(count = 20) {
      const size = Number.isFinite(count) && count > 0 ? count : 20
      return recent.slice(Math.max(0, recent.length - size))
    },
  }
}

/**
 * Ensure the log exists so the user can always open it.
 * @param {string} file - absolute path.
 * @returns {Promise<void>} resolves after the best-effort create.
 */
export async function touchDiagnosticsLog(file) {
  try {
    await mkdir(dirname(file), { recursive: true })
    const existing = await readFile(file, 'utf8').catch(() => undefined)
    if (existing === undefined) await writeFile(file, '', 'utf8')
  } catch {
    // Nothing to do; writes will retry.
  }
}
