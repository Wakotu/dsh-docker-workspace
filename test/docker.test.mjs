import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'node:http'
import { request as httpRequest } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DockerWorkspaceService } from '../lib/service.js'
import { WorkspaceStore } from '../lib/store.js'
import { registerRoutes } from '../lib/route.js'
import { dockerLimits, runDocker } from '../lib/docker.js'
import { createTools } from '../lib/tools.js'

const CONTAINER = `dsh-dw-test-${process.pid}`
const limits = dockerLimits({ timeoutMs: 60_000 })
let dockerReady = false
let containerStarted = false
let service
let store
let tempRoot

/**
 * Run a docker CLI call in the test container.
 * @param {string[]} args - arguments.
 * @returns {Promise<string>} stdout.
 */
async function sh(args) {
  const { stdout } = await runDocker(limits, args)
  return stdout.toString('utf8')
}

before(async () => {
  try {
    await runDocker(limits, ['info', '--format', '{{.ServerVersion}}'], { timeoutMs: 20_000 })
    dockerReady = true
  } catch {
    dockerReady = false
    return
  }
  try {
    await runDocker(limits, ['rm', '-f', CONTAINER], { timeoutMs: 30_000 })
  } catch { /* no stale container */ }
  await runDocker(limits, [
    'run', '-d', '--name', CONTAINER, 'ubuntu:22.04', 'sh', '-c',
    'mkdir -p /fixture/sub && printf "hello world\\n" > /fixture/hello.txt '
    + '&& printf "nested\\n" > /fixture/sub/nested.md '
    + '&& head -c 3000000 /dev/zero > /fixture/huge.bin '
    + '&& ln -s /fixture/hello.txt /fixture/link.txt && sleep infinity',
  ], { timeoutMs: 120_000 })
  containerStarted = true

  tempRoot = await mkdtemp(join(tmpdir(), 'dw-it-'))
  store = new WorkspaceStore(tempRoot)
  await store.load()
  service = new DockerWorkspaceService({ config: { rootDir: tempRoot }, store })
})

after(async () => {
  if (containerStarted) {
    try {
      await runDocker(limits, ['rm', '-f', CONTAINER], { timeoutMs: 60_000 })
    } catch { /* best effort */ }
  }
  if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true })
})

test('lists docker contexts and finds this local one', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const contexts = await service.listContexts()
  assert.ok(contexts.length > 0)
  assert.ok(contexts.some((context) => context.name === 'desktop-linux' || context.current === true))
  for (const context of contexts) {
    assert.equal(typeof context.endpoint, 'string')
    assert.equal(typeof context.current, 'boolean')
  }
})

test('lists containers on the local context', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const containers = await service.listContainers({ context: '' })
  const found = containers.find((container) => container.name === CONTAINER)
  assert.ok(found !== undefined, 'the fixture container should be listed')
  assert.equal(found.state, 'running')
})

test('lists a container directory with types, sizes and symlinks', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const listing = await service.listDir({ context: '', container: CONTAINER }, '/fixture')
  assert.equal(listing.path, '/fixture')
  const byName = new Map(listing.entries.map((entry) => [entry.name, entry]))
  assert.equal(byName.get('hello.txt').type, 'file')
  assert.equal(byName.get('hello.txt').size, 12)
  assert.equal(byName.get('sub').type, 'dir')
  assert.equal(byName.get('link.txt').type, 'symlink')
  assert.equal(byName.get('link.txt').linkTarget, '/fixture/hello.txt')
  // Directories sort before files.
  assert.equal(listing.entries[0].type, 'dir')
})

test('reads a file byte-exactly and refuses what it cannot read', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const target = { context: '', container: CONTAINER }
  const file = await service.readFile(target, '/fixture/hello.txt')
  assert.equal(file.data.toString('utf8'), 'hello world\n')
  assert.equal(file.size, 12)

  await assert.rejects(() => service.readFile(target, '/fixture/sub'), /is a directory/)
  await assert.rejects(() => service.readFile(target, '/fixture/huge.bin', { maxBytes: 1024 }), /above the 1024-byte read limit/)
  await assert.rejects(() => service.readFile(target, '/fixture/missing.txt'), /no such path/)
})

test('stats a path and rejects a traversal escape', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const info = await service.statPath({ context: '', container: CONTAINER }, '/fixture')
  assert.equal(info.type, 'dir')
  await assert.rejects(
    () => service.statPath({ context: '', container: CONTAINER }, '/../etc'),
    /escapes its root/,
  )
})

test('writes a file, creating parent directories', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const target = { context: '', container: CONTAINER }
  const written = await service.writeFile(target, '/fixture/deep/a/b/note.txt', 'written by dsh\n')
  assert.equal(written.size, 15)
  const back = await service.readFile(target, '/fixture/deep/a/b/note.txt')
  assert.equal(back.data.toString('utf8'), 'written by dsh\n')

  await service.writeFile(target, '/fixture/deep/a/b/note.txt', 'replaced\n')
  const replaced = await service.readFile(target, '/fixture/deep/a/b/note.txt')
  assert.equal(replaced.data.toString('utf8'), 'replaced\n')
})

test('runs a command inside the container with a working directory', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const result = await service.exec({ context: '', container: CONTAINER }, 'pwd && cat hello.txt', { workdir: '/fixture' })
  assert.equal(result.code, 0)
  assert.match(result.stdout, /^\/fixture\nhello world\n$/)

  const failure = await service.exec({ context: '', container: CONTAINER }, 'exit 7')
  assert.equal(failure.code, 7)
})

test('adds, resolves and removes a workspace record', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const added = await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Fixture' })
  assert.equal(added.workspace.title, 'Fixture')
  assert.equal(added.workspace.path, '/fixture')
  assert.equal(service.listWorkspaces().length, 1)

  const resolved = service.resolve({ workspaceId: added.workspace.id })
  assert.equal(resolved.container, CONTAINER)
  assert.equal(resolved.path, '/fixture')

  const byCwd = service.resolve({ workspacePath: added.workspace.mirrorPath })
  assert.equal(byCwd.id, added.workspace.id)

  // Adding the same target twice returns the existing record.
  const again = await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture' })
  assert.equal(again.workspace.id, added.workspace.id)
  assert.equal(service.listWorkspaces().length, 1)

  await assert.rejects(
    () => service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture/hello.txt' }),
    /is not a directory/,
  )

  const removed = await service.removeWorkspace(added.workspace.id)
  assert.equal(removed.removed, true)
  assert.equal(service.listWorkspaces().length, 0)
})

test('the harness workspace is registered and removed with the record', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const calls = []
  const withRegistry = new DockerWorkspaceService({ config: { rootDir: tempRoot }, store })
  withRegistry.useWorkspaceRegistry({
    async create(path, title) {
      calls.push(['create', path, title])
      return { id: 'harness-1', title }
    },
    async delete(id) {
      calls.push(['delete', id])
    },
  })

  const added = await withRegistry.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Harness linked' })
  assert.equal(added.harness.id, 'harness-1')
  assert.equal(added.workspace.harnessWorkspaceId, 'harness-1')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'create')

  const result = await withRegistry.removeWorkspace(added.workspace.id)
  assert.equal(result.removed, true)
  assert.equal(result.harnessRemoved, true)
  assert.deepEqual(calls[1], ['delete', 'harness-1'])
})

test('a failing harness registry does not fail the add', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const withBrokenRegistry = new DockerWorkspaceService({ config: { rootDir: tempRoot }, store })
  withBrokenRegistry.useWorkspaceRegistry({
    async create() { throw new Error('registry is unavailable') },
    async delete() { throw new Error('registry is unavailable') },
  })

  const added = await withBrokenRegistry.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'No harness' })
  assert.equal(added.harness, undefined)
  assert.equal(added.workspace.harnessWorkspaceId, undefined)
  const result = await withBrokenRegistry.removeWorkspace(added.workspace.id)
  assert.equal(result.removed, true)
  assert.equal(result.harnessRemoved, false)
})

test('resolves the workspace of a session from its recorded cwd', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const linked = new DockerWorkspaceService({ config: { rootDir: tempRoot }, store })
  const added = await linked.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Tab target' })

  // Before a session lookup is attached, nothing resolves.
  assert.equal(linked.workspaceForSession('s1').workspace, null)

  linked.useSessionLookup((sessionId) => (sessionId === 's1' ? added.workspace.mirrorPath : undefined))
  const hit = linked.workspaceForSession('s1')
  assert.equal(hit.workspace.id, added.workspace.id)
  assert.equal(hit.cwd, added.workspace.mirrorPath)

  // A session outside the anchor resolves to nothing rather than throwing.
  assert.equal(linked.workspaceForSession('s2').workspace, null)

  await linked.removeWorkspace(added.workspace.id)
})

test('re-adding restores a project entry deleted from the native sidebar', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  // The reported bug: the plugin record survived, the harness project did not,
  // and pressing Add appeared to succeed while the sidebar stayed empty.
  let live = []
  let sequence = 0
  const service = new DockerWorkspaceService({ config: { rootDir: tempRoot }, store })
  service.useWorkspaceRegistry({
    async create(path, title) {
      const entry = { id: `h${++sequence}`, path, title }
      live.push(entry)
      return entry
    },
    async delete(id) {
      live = live.filter((entry) => entry.id !== id)
    },
    list() { return live },
  })

  const first = await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Restorable' })
  assert.equal(first.created, true)
  assert.equal(live.length, 1)
  assert.equal(first.workspace.harnessWorkspaceId, 'h1')

  // The user deletes the project from the harness's own sidebar.
  live = []

  const second = await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Restorable' })
  assert.equal(second.created, false, 'the container folder is already known')
  assert.equal(live.length, 1, 'the project entry must be recreated')
  assert.equal(second.workspace.harnessWorkspaceId, 'h2', 'the stored id must follow the new entry')

  // Idempotent: a third add finds the live entry instead of creating another.
  const third = await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture' })
  assert.equal(third.created, false)
  assert.equal(live.length, 1)
  assert.equal(live[0].id, 'h2')

  await service.removeWorkspace(first.workspace.id)
  assert.equal(live.length, 0, 'removing the workspace removes the project entry too')
})

test('serves the panel route and its byte endpoint over loopback', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  const registered = new Map()
  const fakeWebServer = {
    register(route) {
      registered.set(route.path, route)
      return () => registered.delete(route.path)
    },
  }
  const dispose = registerRoutes(fakeWebServer, service)
  assert.deepEqual([...registered.keys()].sort(), ['/dsh-docker-workspace/api', '/dsh-docker-workspace/api/raw'])

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const route = registered.get(path)
    if (route === undefined) {
      res.writeHead(404).end()
      return
    }
    Promise.resolve(route.handler(req, res)).catch((error) => {
      res.writeHead(500).end(String(error))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const base = `http://127.0.0.1:${port}/dsh-docker-workspace/api`

  try {
    const statusResponse = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'status', params: {} }),
    })
    const statusBody = await statusResponse.json()
    assert.equal(statusBody.ok, true)
    assert.ok(Array.isArray(statusBody.value.contexts))

    const listing = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'listDir',
        params: { context: '', container: CONTAINER, path: '/fixture' },
      }),
    })
    const listingBody = await listing.json()
    assert.equal(listingBody.ok, true)
    assert.ok(listingBody.value.entries.some((entry) => entry.name === 'hello.txt'))

    const raw = await fetch(`${base}/raw?container=${encodeURIComponent(CONTAINER)}&path=%2Ffixture%2Fhello.txt`)
    assert.equal(raw.status, 200)
    assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8')
    assert.equal(await raw.text(), 'hello world\n')

    const attachment = await fetch(`${base}/raw?container=${encodeURIComponent(CONTAINER)}&path=%2Ffixture%2Fhello.txt&download=1`)
    assert.match(attachment.headers.get('content-disposition'), /^attachment;/)

    const unknown = await fetch(base, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'nope', params: {} }),
    })
    assert.equal((await unknown.json()).error.code, 'NO_SUCH_METHOD')

    const wrongMethod = await fetch(base, { method: 'GET' })
    assert.equal(wrongMethod.status, 405)

    // A request that does not name this machine is refused before dispatch.
    // fetch() may not set Host, so this one goes through node:http.
    const foreign = await new Promise((resolve, reject) => {
      const request = httpRequest(`${base}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', host: 'evil.example' },
      }, (response) => {
        response.resume()
        resolve(response.statusCode)
      })
      request.on('error', reject)
      request.end(JSON.stringify({ method: 'status', params: {} }))
    })
    assert.equal(foreign, 403)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    dispose()
  }
})

test('tools drive the container through the same service', async (t) => {
  if (!dockerReady) return t.skip('docker is not available')
  await service.addWorkspace({ context: '', container: CONTAINER, path: '/fixture', title: 'Fixture' })
  const workspaceId = service.listWorkspaces()[0].id
  const tools = new Map(createTools(service).map((tool) => [tool.name, tool]))

  const listing = JSON.parse(await tools.get('dw_ls').execute({ workspaceId, path: '/fixture' }))
  assert.ok(listing.entries.some((entry) => entry.name === 'hello.txt'))

  const text = await tools.get('dw_read').execute({ workspaceId, path: '/fixture/hello.txt' })
  assert.equal(text, 'hello world\n')

  const written = JSON.parse(await tools.get('dw_write').execute({
    workspaceId,
    path: '/fixture/from-tool.txt',
    content: 'via tool',
  }))
  assert.equal(written.path, '/fixture/from-tool.txt')

  const executed = JSON.parse(await tools.get('dw_exec').execute({
    workspaceId,
    command: 'cat from-tool.txt',
  }))
  assert.equal(executed.code, 0)
  assert.equal(executed.stdout, 'via tool')

  const removed = JSON.parse(await tools.get('dw_workspaces').execute({ action: 'remove', workspaceId }))
  assert.equal(removed.removed, true)
})
