import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readTar, writeTar, firstFile, normalizeTarName } from '../lib/tar.js'
import {
  baseName, isInside, joinContainerPath, normalizeContainerPath, slug,
} from '../lib/paths.js'
import { extensionOf, isLoopbackAddress, isLoopbackHost, isTextPath, mediaTypeOf } from '../lib/route.js'
import { createDiagnosticsLog } from '../lib/diagnostics.js'
import { WorkspaceStore } from '../lib/store.js'
import { parseFindListing, parseShellListing, DockerWorkspaceService } from '../lib/service.js'
import { createTools } from '../lib/tools.js'
import { DockerWorkspaceError, toWireError } from '../lib/errors.js'

test('tar round-trips file contents and metadata', () => {
  const archive = writeTar([
    { name: 'hello.txt', data: 'hello\n', mode: 0o600, mtime: 1_700_000_000_000 },
    { name: 'nested/dir/', type: 'dir', mode: 0o755 },
  ])
  const entries = readTar(archive)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].name, 'hello.txt')
  assert.equal(entries[0].type, 'file')
  assert.equal(entries[0].data.toString('utf8'), 'hello\n')
  assert.equal(entries[0].mode, 0o600)
  assert.equal(entries[0].mtime, 1_700_000_000)
  assert.equal(entries[1].type, 'dir')
})

test('tar keeps binary payloads byte-exact', () => {
  const payload = Buffer.from([0, 1, 2, 255, 254, 0, 65])
  const entries = readTar(writeTar([{ name: 'blob.bin', data: payload }]))
  assert.deepEqual([...entries[0].data], [...payload])
})

test('tar encodes paths longer than the 100-byte name field', () => {
  const deep = `${'a'.repeat(60)}/${'b'.repeat(60)}/${'c'.repeat(60)}.txt`
  const entries = readTar(writeTar([{ name: deep, data: 'x' }]))
  assert.equal(entries[0].name, deep)
  assert.equal(entries[0].data.toString('utf8'), 'x')
})

test('tar refuses a path that cannot be encoded without PAX', () => {
  const tooLong = `${'segment/'.repeat(40)}file.txt`
  assert.throws(() => writeTar([{ name: tooLong, data: 'x' }]), /path too long/)
})

test('readTar decodes a PAX extended header', () => {
  /**
   * Build one PAX record whose declared length counts its own digits.
   * @param {string} key - PAX keyword.
   * @param {string} value - PAX value.
   * @returns {string} the encoded record.
   */
  const paxRecord = (key, value) => {
    const tail = ` ${key}=${value}\n`
    let length = Buffer.byteLength(tail) + 1
    while (`${length}`.length + Buffer.byteLength(tail) !== length) length = `${length}`.length + Buffer.byteLength(tail)
    return `${length}${tail}`
  }
  const paxBody = Buffer.from(paxRecord('path', 'p'.repeat(120)), 'utf8')
  const paxHeader = Buffer.alloc(512)
  paxHeader.write('PaxHeader', 0, 100, 'utf8')
  paxHeader.write('0000644\0', 100, 8, 'ascii')
  paxHeader.write('0000000\0', 108, 8, 'ascii')
  paxHeader.write('0000000\0', 116, 8, 'ascii')
  paxHeader.write(`${paxBody.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  paxHeader.write('00000000000\0', 136, 12, 'ascii')
  paxHeader.fill(0x20, 148, 156)
  paxHeader.write('x', 156, 1, 'ascii')
  paxHeader.write('ustar\0', 257, 6, 'ascii')
  paxHeader.write('00', 263, 2, 'ascii')
  let sum = 0
  for (const byte of paxHeader) sum += byte
  paxHeader.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')

  const dataBody = Buffer.alloc(512)
  dataBody.write('realname.txt', 0, 100, 'utf8')
  dataBody.write('0000644\0', 100, 8, 'ascii')
  dataBody.write('0000000\0', 108, 8, 'ascii')
  dataBody.write('0000000\0', 116, 8, 'ascii')
  dataBody.write('00000000002\0', 124, 12, 'ascii')
  dataBody.write('00000000000\0', 136, 12, 'ascii')
  dataBody.fill(0x20, 148, 156)
  dataBody.write('0', 156, 1, 'ascii')
  dataBody.write('ustar\0', 257, 6, 'ascii')
  dataBody.write('00', 263, 2, 'ascii')
  sum = 0
  for (const byte of dataBody) sum += byte
  dataBody.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')

  const archive = Buffer.concat([paxHeader, paxBody, Buffer.alloc(512 - paxBody.length), dataBody, Buffer.from('hi'), Buffer.alloc(510), Buffer.alloc(1024)])
  const entries = readTar(archive)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].name, 'p'.repeat(120))
  assert.equal(entries[0].data.toString('utf8'), 'hi')
})

test('readTar reports a truncated body instead of returning partial data', () => {
  const archive = writeTar([{ name: 'a.txt', data: 'abcdef' }])
  assert.throws(() => readTar(archive.subarray(0, 512 + 3)), /truncated body/)
})

test('firstFile finds the payload of a single-file archive', () => {
  const entry = firstFile(writeTar([{ name: 'notes.md', data: '# hi' }]))
  assert.equal(entry.name, 'notes.md')
  assert.equal(entry.data.toString('utf8'), '# hi')
})

test('normalizeTarName strips the leading dot-slash and trailing slash', () => {
  assert.equal(normalizeTarName('./workspace/src/'), 'workspace/src')
  assert.equal(normalizeTarName('file.txt'), 'file.txt')
})

test('container paths are absolute, clean and cannot escape the root', () => {
  assert.equal(normalizeContainerPath('/workspace/'), '/workspace')
  assert.equal(normalizeContainerPath('workspace/src'), '/workspace/src')
  assert.equal(normalizeContainerPath('/a/./b/../c'), '/a/c')
  assert.equal(normalizeContainerPath(''), '/')
  assert.throws(() => normalizeContainerPath('/../etc'), DockerWorkspaceError)
  assert.throws(() => normalizeContainerPath('..'), DockerWorkspaceError)
  assert.throws(() => normalizeContainerPath('/a\0b'), DockerWorkspaceError)
})

test('joinContainerPath stays inside its parent', () => {
  assert.equal(joinContainerPath('/', 'etc'), '/etc')
  assert.equal(joinContainerPath('/workspace', 'a.txt'), '/workspace/a.txt')
  assert.throws(() => joinContainerPath('/workspace', 'a/b'), DockerWorkspaceError)
})

test('baseName and slug produce usable labels', () => {
  assert.equal(baseName('/workspace'), 'workspace')
  assert.equal(baseName('/'), '/')
  assert.equal(slug('My Container 01'), 'my-container-01')
  assert.equal(slug('***'), 'docker')
  assert.equal(slug('x'.repeat(80)).length, 40)
})

test('isInside respects the parent boundary', () => {
  assert.equal(isInside('/workspace', '/workspace/a'), true)
  assert.equal(isInside('/workspace', '/workspace'), true)
  assert.equal(isInside('/workspace', '/workspace-other/a'), false)
  assert.equal(isInside('/', '/anything'), true)
})

test('the GNU find listing parser handles types, sizes and symlink targets', () => {
  // Six NUL-separated fields per entry, exactly what `find -printf` emits.
  const text = [
    '.', 'd', '4096', '1700000000.5', '755', '',
    './src', 'd', '4096', '1700000001.0', '755', '',
    './README.md', 'f', '12', '1700000002.25', '644', '',
    './link.txt', 'l', '9', '1700000003.0', '777', '/workspace/README.md',
    './sock', 's', '0', '1700000004.0', '755', '',
  ].join('\0') + '\0'
  const entries = parseFindListing(text, '/workspace')
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  assert.equal(byName.has('.'), false, 'the directory itself is skipped')
  assert.equal(byName.get('src').type, 'dir')
  assert.equal(byName.get('README.md').type, 'file')
  assert.equal(byName.get('README.md').size, 12)
  assert.equal(byName.get('README.md').mtime, 1_700_000_002_250)
  assert.equal(byName.get('README.md').mode, 0o644)
  assert.equal(byName.get('link.txt').type, 'symlink')
  assert.equal(byName.get('link.txt').linkTarget, '/workspace/README.md')
  assert.equal(byName.get('sock').type, 'other')
  assert.equal(byName.get('src').path, '/workspace/src')
  assert.equal(entries[0].type, 'dir', 'directories sort first')
})

test('the busybox fallback parser reads three tokens per entry', () => {
  const text = [
    'bin', 'directory|4096|1700000000|755', '/usr/bin',
    'README.md', 'regular file|12|1700000001|644', '',
    'missing-link', 'symbolic link|9|1700000002|777', '/gone/target',
  ].join('\0') + '\0'
  const entries = parseShellListing(text, '/app')
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  assert.equal(byName.get('bin').type, 'dir')
  assert.equal(byName.get('bin').linkTarget, '/usr/bin')
  assert.equal(byName.get('README.md').type, 'file')
  assert.equal(byName.get('README.md').size, 12)
  assert.equal(byName.get('README.md').linkTarget, undefined)
  assert.equal(byName.get('missing-link').type, 'symlink')
  assert.equal(byName.get('missing-link').linkTarget, '/gone/target')
  assert.equal(byName.get('README.md').path, '/app/README.md')
})

test('route helpers classify previewable paths', () => {
  assert.equal(extensionOf('/a/b/app.tsx'), 'tsx')
  assert.equal(extensionOf('/a/b/Dockerfile'), '')
  assert.equal(isTextPath('/a/b/Dockerfile'), true)
  assert.equal(isTextPath('/a/b/main.ts'), true)
  assert.equal(isTextPath('/a/b/blob.bin'), false)
  assert.equal(mediaTypeOf('/a/b/logo.png'), 'image/png')
  assert.equal(mediaTypeOf('/a/b/logo.svg'), 'image/svg+xml')
  assert.equal(mediaTypeOf('/a/b/notes.md'), 'text/plain; charset=utf-8')
  assert.equal(mediaTypeOf('/a/b/archive.zip'), 'application/octet-stream')
})

test('the loopback fence accepts only this machine', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true)
  assert.equal(isLoopbackAddress('::1'), true)
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackAddress('10.0.0.2'), false)
  assert.equal(isLoopbackHost('127.0.0.1:60486'), true)
  assert.equal(isLoopbackHost('localhost:60486'), true)
  assert.equal(isLoopbackHost('[::1]:60486'), true)
  assert.equal(isLoopbackHost('evil.example:80'), false)
  assert.equal(isLoopbackHost(undefined), false)
})

test('the store persists, resolves and removes records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dw-store-'))
  try {
    const store = new WorkspaceStore(root)
    await store.load()
    const anchor = await store.createAnchor({ context: 'desktop-linux', container: 'abc', path: '/workspace' })
    const record = {
      id: 'desktop-linux:abc:/workspace',
      title: 'abc:/workspace',
      context: 'desktop-linux',
      container: 'abc',
      path: '/workspace',
      mirrorPath: anchor,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    await store.put(record)

    const reopened = new WorkspaceStore(root)
    await reopened.load()
    assert.equal(reopened.list().length, 1)
    assert.equal(reopened.get(record.id).title, 'abc:/workspace')
    assert.equal(reopened.findByMirror(anchor).id, record.id)
    assert.equal(reopened.findTarget({ context: 'desktop-linux', container: 'abc', path: '/workspace' }).id, record.id)
    assert.equal(reopened.findTarget({ context: 'other', container: 'abc', path: '/workspace' }), undefined)

    assert.equal(await reopened.remove(record.id), true)
    assert.equal(reopened.list().length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the store ignores a damaged registry instead of throwing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dw-store-bad-'))
  try {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(root, 'workspaces.json'), '{ not json', 'utf8')
    const store = new WorkspaceStore(root)
    await store.load()
    assert.deepEqual(store.list(), [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('every tool definition satisfies the registry contract', () => {
  const tools = createTools({ resolve: () => ({ context: '', container: 'x', path: '/' }) })
  assert.ok(tools.length >= 6)
  const names = new Set()
  const allowedKeys = new Set([
    'type', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'oneOf',
  ])

  /** Walk the parameter schema and assert the enforced keyword subset. */
  const check = (node, path) => {
    assert.equal(typeof node, 'object', `${path} must be an object`)
    for (const key of Object.keys(node)) assert.ok(allowedKeys.has(key), `${path}.${key} is not supported`)
    if (node.type === 'object' && node.properties !== undefined) {
      for (const [name, child] of Object.entries(node.properties)) check(child, `${path}.properties.${name}`)
    }
  }

  for (const definition of tools) {
    assert.equal(typeof definition.name, 'string')
    assert.ok(definition.name.startsWith('dw_'))
    assert.equal(names.has(definition.name), false, `duplicate tool ${definition.name}`)
    names.add(definition.name)
    assert.equal(typeof definition.description, 'string')
    assert.ok(definition.description.length > 20)
    assert.equal(typeof definition.execute, 'function')
    assert.equal(typeof definition.output.render, 'function')
    assert.equal(definition.output.schema.type, 'string')
    check(definition.parameters, `${definition.name}.parameters`)
    assert.equal(definition.parameters.type, 'object')
    const rendered = definition.output.render({}, 'plain text')
    assert.deepEqual(rendered, [{ type: 'text', text: 'plain text' }])
  }
})

test('container listing never uses the slow {{json .}} template, and caches', async () => {
  const service = new DockerWorkspaceService({ config: {}, store: { list: () => [] } })
  const calls = []
  service.run = async (args) => {
    calls.push(args)
    return {
      stdout: Buffer.from('abc123\tdemo-app\tubuntu:22.04\trunning\tUp 1 hour\t2026-01-01 00:00:00 +0800 CST\n'),
      stderr: '',
    }
  }

  const list = await service.listContainers({ context: 'server3', all: true })
  assert.equal(list.length, 1)
  assert.deepEqual(list[0], {
    id: 'abc123',
    name: 'demo-app',
    image: 'ubuntu:22.04',
    state: 'running',
    status: 'Up 1 hour',
    createdAt: '2026-01-01 00:00:00 +0800 CST',
  })

  const args = calls[0].join(' ')
  assert.equal(args.includes('{{json .}}'), false, '{{json .}} is pathologically slow on some hosts')
  assert.equal(args.includes('--all'), true)
  assert.equal(args.includes('--context server3'), true)

  // A repeat within the cache window must not spawn the CLI again.
  await service.listContainers({ context: 'server3', all: true })
  assert.equal(calls.length, 1)

  // A forced refresh must.
  await service.listContainers({ context: 'server3', all: true, force: true })
  assert.equal(calls.length, 2)
})

test('context listing parses the tab format and reads the current context', async () => {
  const service = new DockerWorkspaceService({ config: {}, store: { list: () => [] } })
  const calls = []
  service.run = async (args) => {
    calls.push(args)
    return {
      stdout: Buffer.from([
        'default\tCurrent DOCKER_HOST based configuration\tnpipe:////./pipe/docker_engine\tfalse',
        'server3\tserver3 docker backend\tssh://user@192.168.15.127\ttrue',
        '',
      ].join('\n')),
      stderr: '',
    }
  }

  const contexts = await service.listContexts()
  assert.equal(contexts.length, 2)
  assert.equal(contexts[0].name, 'server3', 'the current context sorts first')
  assert.equal(contexts[0].current, true)
  assert.equal(contexts[0].type, 'ssh')
  assert.equal(contexts[1].type, 'moby')
  assert.equal(calls[0].join(' ').includes('{{json .}}'), false)
})

test('a CLI timeout is reported as a timeout, not as an unreachable daemon', async () => {
  const { runDocker, dockerLimits } = await import('../lib/docker.js')
  // A process that outlives the deadline: the runner must kill it and say why.
  const limits = { ...dockerLimits({}), dockerPath: process.execPath }
  await assert.rejects(
    () => runDocker(limits, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 300 }),
    (error) => error.code === 'TIMEOUT' && /did not finish within/.test(error.message),
  )
})

test('a registry that becomes available after activation is still used', async () => {
  let lookups = 0
  const live = []
  const registry = {
    async create(path, title) {
      const entry = { id: `h${live.length + 1}`, path, title }
      live.push(entry)
      return entry
    },
    list() { return live },
  }
  const service = new DockerWorkspaceService({ config: {}, store: { list: () => [], put: async () => {} } })
  // The first lookup during activation finds nothing; the service must not
  // remember that miss forever.
  service.useWorkspaceRegistry(() => {
    lookups += 1
    return lookups >= 2 ? registry : undefined
  })

  assert.equal(await service.ensureHarnessWorkspace({ title: 'T', mirrorPath: 'C:\\anchors\\t' }), undefined)
  const harness = await service.ensureHarnessWorkspace({ title: 'T', mirrorPath: 'C:\\anchors\\t' })
  assert.equal(harness.id, 'h1')
})

test('the repair pass registers only records that never had a project entry', async () => {
  const records = [
    { id: 'a', title: 'A', context: 'c', container: 'x', path: '/', mirrorPath: 'C:\\anchors\\a', createdAt: '', updatedAt: '' },
    { id: 'b', title: 'B', context: 'c', container: 'y', path: '/', mirrorPath: 'C:\\anchors\\b', harnessWorkspaceId: 'deleted-by-user', createdAt: '', updatedAt: '' },
  ]
  const created = []
  const service = new DockerWorkspaceService({
    config: {},
    store: { list: () => records, put: async () => {}, get: (id) => records.find((entry) => entry.id === id) },
  })
  service.useWorkspaceRegistry(() => ({
    async create(path, title) {
      created.push(path)
      return { id: `h-${created.length}`, title }
    },
    list() { return [] },
  }))

  const repaired = await service.repairMissingHarnessWorkspaces()
  assert.equal(repaired, 1)
  assert.deepEqual(created, ['C:\\anchors\\a'], 'a record the user deleted must stay deleted')
})

test('the diagnostic log persists lines and keeps a readable tail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dw-diag-'))
  try {
    const file = join(root, 'diagnostics.log')
    const diagnostics = createDiagnosticsLog(file)
    diagnostics.write('first line')
    diagnostics.write('second line')
    assert.deepEqual(diagnostics.tail(1).length, 1)
    assert.match(diagnostics.tail(1)[0], /second line$/)

    // Writes are asynchronous; give the file system a moment.
    await new Promise((resolve) => setTimeout(resolve, 120))
    const text = await readFile(file, 'utf8')
    assert.match(text, /first line/)
    assert.match(text, /second line/)
    assert.match(text, /^\d{4}-\d{2}-\d{2}T/, 'each line is timestamped')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a project-registration failure is recorded, not swallowed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dw-diag-fail-'))
  try {
    const diagnostics = createDiagnosticsLog(join(root, 'diagnostics.log'))
    const service = new DockerWorkspaceService({
      config: { rootDir: root },
      store: { list: () => [], put: async () => {}, get: () => undefined },
      log: (message) => diagnostics.write(message),
      diagnostics,
    })
    service.useWorkspaceRegistry(() => ({
      async create() { throw new Error('storage is not ready') },
      list() { return [] },
    }))

    const harness = await service.ensureHarnessWorkspace({ title: 'T', mirrorPath: join(root, 'anchor') })
    assert.equal(harness, undefined)
    const tail = diagnostics.tail(5).join('\n')
    assert.match(tail, /registration failed/)
    assert.match(tail, /storage is not ready/)
    assert.deepEqual(service.recentDiagnostics().file, join(root, 'diagnostics.log'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('records without a project entry are reported for the panel', () => {
  const records = [
    { id: 'a', title: 'A', context: 'c', container: 'x', path: '/', mirrorPath: 'C:\\a', createdAt: '', updatedAt: '' },
    { id: 'b', title: 'B', context: 'c', container: 'y', path: '/', mirrorPath: 'C:\\b', harnessWorkspaceId: 'h1', createdAt: '', updatedAt: '' },
  ]
  const service = new DockerWorkspaceService({ config: {}, store: { list: () => records } })
  assert.deepEqual(service.missingProjectEntries(), [{ id: 'a', title: 'A' }])
})

test('wire errors keep a stable code', () => {
  assert.deepEqual(toWireError(new DockerWorkspaceError('ENOENT', 'missing')), { code: 'ENOENT', message: 'missing' })
  assert.deepEqual(toWireError(new Error('boom')), { code: 'INTERNAL', message: 'boom' })
  assert.deepEqual(toWireError('text'), { code: 'INTERNAL', message: 'text' })
})
