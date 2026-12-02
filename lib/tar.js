/**
 * Minimal ustar reader/writer.
 *
 * `docker cp <ref> -` writes a tar archive to stdout and `docker cp - <ref>`
 * reads one from stdin, so this module is the plugin's file-transfer codec. It
 * needs no in-container tooling: the daemon materializes the archive, which keeps
 * binary files intact and works on images with no shell.
 *
 * Supported on read: ustar/GNU/PAX headers (PAX `path`/`linkpath`/`size`, GNU
 * long name/link), base-256 sizes, and the regular/dir/symlink/hardlink types the
 * Docker daemon emits. Written archives are plain ustar with a `prefix` split for
 * long paths.
 *
 * @module dsh-docker-workspace/tar
 */
import { TarFormatError } from './errors.js'

const BLOCK = 512

/**
 * Read a NUL-terminated string field.
 * @param {Buffer} block - the 512-byte header block.
 * @param {number} offset - field start.
 * @param {number} length - field length.
 * @returns {string} decoded text without trailing NULs.
 */
function field(block, offset, length) {
  const slice = block.subarray(offset, offset + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8')
}

/**
 * Read a numeric field, honouring GNU base-256 encoding and empty fields.
 * @param {Buffer} block - the header block.
 * @param {number} offset - field start.
 * @param {number} length - field length.
 * @returns {number} the decoded number, or 0 when the field is empty.
 */
function numeric(block, offset, length) {
  const slice = block.subarray(offset, offset + length)
  if (slice.length === 0) return 0
  if ((slice[0] & 0x80) !== 0) {
    // GNU base-256: the high bit is a marker, the rest is big-endian magnitude.
    let value = 0
    for (let index = 1; index < slice.length; index += 1) value = value * 256 + slice[index]
    return value
  }
  const text = slice.toString('ascii').replace(/\0.*$/, '').trim()
  if (text === '') return 0
  const parsed = Number.parseInt(text, 8)
  return Number.isFinite(parsed) ? parsed : 0
}

/**
 * Parse one PAX extended-header body into its key/value overrides.
 * @param {Buffer} body - the payload of an `x` entry.
 * @returns {Record<string, string>} overrides keyed by PAX keyword.
 */
function parsePax(body) {
  const overrides = {}
  let offset = 0
  while (offset < body.length) {
    const space = body.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(body.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = body.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals > 0) overrides[record.slice(0, equals)] = record.slice(equals + 1)
    offset += length
  }
  return overrides
}

/**
 * Read every entry from a tar archive held in memory.
 * @param {Buffer} buffer - the archive.
 * @returns {Array<{ name: string, type: 'file' | 'dir' | 'symlink' | 'hardlink' | 'other', size: number, mode: number, mtime: number, linkname: string, data: Buffer }>} entries in archive order.
 */
export function readTar(buffer) {
  const entries = []
  let offset = 0
  let pending = {}
  let longName
  let longLink

  while (offset + BLOCK <= buffer.length) {
    const block = buffer.subarray(offset, offset + BLOCK)
    offset += BLOCK
    if (block.every(byte => byte === 0)) break

    const stored = numeric(block, 148, 8)
    let checksum = 0
    for (let index = 0; index < BLOCK; index += 1) {
      checksum += index >= 148 && index < 156 ? 0x20 : block[index]
    }
    if (stored !== 0 && checksum !== stored) {
      throw new TarFormatError(`tar: header checksum mismatch at ${offset - BLOCK}`)
    }

    const typeflag = String.fromCharCode(block[156] || 0x30)
    const headerName = field(block, 0, 100)
    const prefix = field(block, 345, 155)
    let name = prefix === '' ? headerName : `${prefix}/${headerName}`
    let size = numeric(block, 124, 12)
    const dataStart = offset
    const dataEnd = dataStart + size
    if (dataEnd > buffer.length) throw new TarFormatError(`tar: truncated body for "${name}"`)
    const body = buffer.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK

    if (typeflag === 'x') {
      pending = { ...pending, ...parsePax(body) }
      continue
    }
    if (typeflag === 'g') continue
    if (typeflag === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/, '')
      continue
    }
    if (typeflag === 'K') {
      longLink = body.toString('utf8').replace(/\0.*$/, '')
      continue
    }

    if (pending.path !== undefined) name = pending.path
    if (longName !== undefined) name = longName
    if (pending.size !== undefined) size = Number.parseInt(pending.size, 10) || size
    let linkname = field(block, 157, 100)
    if (pending.linkpath !== undefined) linkname = pending.linkpath
    if (longLink !== undefined) linkname = longLink

    const type = typeflag === '5' ? 'dir'
      : typeflag === '2' ? 'symlink'
        : typeflag === '1' ? 'hardlink'
          : typeflag === '0' || typeflag === '\0' || typeflag === '7' ? 'file'
            : 'other'

    entries.push({
      name,
      type,
      size: type === 'file' ? size : 0,
      mode: numeric(block, 100, 8) & 0o7777,
      mtime: numeric(block, 136, 12),
      linkname,
      data: type === 'file' ? body : Buffer.alloc(0),
    })

    pending = {}
    longName = undefined
    longLink = undefined
  }

  return entries
}

/**
 * Strip a leading `./` and a trailing `/` from an archive path.
 * @param {string} raw - archive entry name.
 * @returns {string} the normalized relative path.
 */
export function normalizeTarName(raw) {
  return raw.replace(/^\.\//, '').replace(/\/+$/, '')
}

/**
 * Extract the single file an archive for one `docker cp` source holds.
 * @param {Buffer} buffer - the archive.
 * @returns {{ name: string, type: string, size: number, mode: number, mtime: number, data: Buffer } | undefined} the first non-directory entry.
 */
export function firstFile(buffer) {
  for (const entry of readTar(buffer)) {
    if (entry.type === 'file') return entry
    if (entry.type === 'symlink' || entry.type === 'other') return entry
  }
  return undefined
}

/**
 * Write one octal header field.
 * @param {Buffer} block - the block being filled.
 * @param {number} offset - field start.
 * @param {number} length - field length including its NUL.
 * @param {number} value - the numeric value.
 * @returns {void}
 */
function writeOctal(block, offset, length, value) {
  const text = Math.max(0, Math.floor(value)).toString(8).padStart(length - 1, '0')
  block.write(text.slice(-(length - 1)), offset, 'ascii')
  block[offset + length - 1] = 0
}

/**
 * Split a long path into the ustar prefix/name pair.
 * @param {string} fullPath - archive path.
 * @returns {{ name: string, prefix: string }} the pair, or a single name when short enough.
 */
function splitName(fullPath) {
  if (Buffer.byteLength(fullPath) <= 100) return { name: fullPath, prefix: '' }
  const segments = fullPath.split('/')
  let name = segments.pop() ?? ''
  let prefix = segments.join('/')
  if (Buffer.byteLength(name) > 100 || Buffer.byteLength(prefix) > 155) {
    throw new TarFormatError(`tar: path too long to encode without PAX: ${fullPath}`)
  }
  return { name, prefix }
}

/**
 * Build a tar archive holding the given entries.
 * @param {Array<{ name: string, data?: Buffer | string, mode?: number, mtime?: number, type?: 'file' | 'dir' }>} entries - entries to encode.
 * @returns {Buffer} the archive, terminated by two zero blocks.
 */
export function writeTar(entries) {
  const parts = []
  for (const entry of entries) {
    const type = entry.type ?? 'file'
    const data = type === 'file'
      ? (Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8'))
      : Buffer.alloc(0)
    const name = type === 'dir' && !String(entry.name).endsWith('/') ? `${entry.name}/` : String(entry.name)
    const { name: shortName, prefix } = splitName(name)

    const block = Buffer.alloc(BLOCK)
    block.write(shortName, 0, 100, 'utf8')
    writeOctal(block, 100, 8, entry.mode ?? (type === 'dir' ? 0o755 : 0o644))
    writeOctal(block, 108, 8, 0)
    writeOctal(block, 116, 8, 0)
    writeOctal(block, 124, 12, data.length)
    writeOctal(block, 136, 12, Math.floor((entry.mtime ?? Date.now()) / 1000))
    block.fill(0x20, 148, 156)
    block.write(type === 'dir' ? '5' : '0', 156, 1, 'ascii')
    block.write('ustar\0', 257, 6, 'ascii')
    block.write('00', 263, 2, 'ascii')
    block.write(prefix, 345, 155, 'utf8')

    let checksum = 0
    for (const byte of block) checksum += byte
    block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')

    parts.push(block)
    if (data.length > 0) {
      parts.push(data)
      const padding = (BLOCK - (data.length % BLOCK)) % BLOCK
      if (padding > 0) parts.push(Buffer.alloc(padding))
    }
  }
  parts.push(Buffer.alloc(BLOCK * 2))
  return Buffer.concat(parts)
}
