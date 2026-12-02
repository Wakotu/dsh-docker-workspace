/**
 * DOM-level UI verification.
 *
 * The bundled client module is loaded exactly as the browser loads it
 * (`window.__ModuleLoader__.load`), but into jsdom with real React, and its
 * registered components are mounted and driven. This is what catches the class of
 * failure that unit tests missed: a control that never registers, a click that
 * does nothing, a tree that renders empty, a preview that stays inside a column.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const API = '/dsh-docker-workspace/api'
const DOCKER_SESSION = 's-docker'
const LOCAL_SESSION = 's-local'
const DOCKER_WORKSPACE = {
  id: 'server2:notes:/root/notes/fuzz',
  title: 'notes:/root/notes/fuzz',
  context: 'server2',
  container: 'notes',
  path: '/root/notes/fuzz',
  mirrorPath: 'C:\\anchors\\notes',
}

let definition
let fileVersion = 1

/**
 * Answer one plugin route call from a canned table.
 * @param {string} method - API method name.
 * @param {Record<string, unknown>} params - call parameters.
 * @returns {unknown} the method value.
 */
function respond(method, params) {
  switch (method) {
    case 'status':
      return {
        workspaces: [DOCKER_WORKSPACE],
        contexts: [{ name: 'server2', description: '', endpoint: 'ssh://host', current: true, type: 'ssh' }],
        missingProjectEntries: [],
        diagnostics: { file: 'C:\\anchors\\diagnostics.log', tail: [] },
      }
    case 'workspaceForSession':
      return params.sessionId === DOCKER_SESSION
        ? { workspace: DOCKER_WORKSPACE, cwd: 'C:\\anchors\\notes' }
        : { workspace: null, cwd: 'F:\\local' }
    case 'listDir':
      return {
        path: '/root/notes/fuzz',
        entries: [
          { name: 'docs', type: 'dir', size: 0, path: '/root/notes/fuzz/docs', mtime: 0, mode: 0o755 },
          { name: 'mkdocs.yml', type: 'file', size: 120, path: '/root/notes/fuzz/mkdocs.yml', mtime: 0, mode: 0o644 },
          { name: 'run.sh', type: 'file', size: 59, path: '/root/notes/fuzz/run.sh', mtime: 0, mode: 0o644 },
        ],
      }
    case 'stat':
      return { path: params.path, name: 'file', type: 'file', size: 15, mtime: 0, mode: 0o644 }
    case 'readText':
      return { path: params.path, text: `site_name: demo v${fileVersion}\n`, size: 18, mtime: 0, binary: false, truncated: false }
    case 'contexts':
      return { contexts: [{ name: 'server2', description: '', endpoint: 'ssh://host', current: true, type: 'ssh' }] }
    case 'containers':
      return { containers: [{ id: 'c1', name: 'notes', image: 'notes:latest', state: 'running', status: 'Up 5 months', createdAt: '' }] }
    case 'addWorkspace':
      return { created: true, workspace: { id: 'new', title: 'notes:/app' }, harness: { id: 'h9', title: 'notes:/app' } }
    default:
      throw new Error(`unexpected method ${method}`)
  }
}

/** @returns {Promise<void>} resolves after the macrotask queue drains. */
function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * Mount one registered component into a fresh container.
 * @param {Function} component - React component.
 * @param {Record<string, unknown>} props - props.
 * @returns {Promise<{ container: HTMLElement, unmount: () => Promise<void> }>} the mounted tree.
 */
async function mount(component, props = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(React.createElement(component, props))
    await tick()
  })
  await act(async () => { await tick() })
  return {
    container,
    unmount: async () => {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}

before(async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:60486/' })
  const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  define('window', dom.window)
  define('document', dom.window.document)
  define('navigator', dom.window.navigator)
  define('HTMLElement', dom.window.HTMLElement)
  define('Node', dom.window.Node)
  define('IS_REACT_ACT_ENVIRONMENT', true)

  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/raw')) {
      return { ok: true, status: 200, blob: async () => new Blob(['x']), text: async () => 'x' }
    }
    const body = JSON.parse(init?.body ?? '{}')
    try {
      const value = respond(body.method, body.params ?? {})
      return { ok: true, status: 200, json: async () => ({ ok: true, value }) }
    } catch (error) {
      return { ok: true, status: 200, json: async () => ({ ok: false, error: { code: 'BAD', message: error.message } }) }
    }
  }

  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  window.__ModuleLoader__ = { load(candidate) { definition = candidate } }
  new Function(source)()
})

after(() => {
  delete globalThis.window
  delete globalThis.document
})

/**
 * Load the plugin with a fake client context.
 * @returns {Promise<Record<string, any>>} the harness handle.
 */
async function boot() {
  const disposers = []
  const disposables = []
  const openTabs = []
  const openedTabsIn = []
  const openedResources = []
  const panels = []
  const tabTypes = []
  const local = {
    '': [{ name: 'local.txt', type: 'file', size: 5 }],
    '/docs': [{ name: 'guide.md', type: 'file', size: 9 }],
  }

  const services = {
    layout: {
      selectPanel(id) { panels.push(id) },
      panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
    },
    sidebarRight: {
      openTab(kind) { openTabs.push(kind) },
      openTabIn(sessionId, kind) { openedTabsIn.push([sessionId, kind]) },
      openResource(address) { openedResources.push(address) },
    },
    sidebarRightTabs: {
      register(tabDefinition) {
        tabTypes.push(tabDefinition)
        return () => {}
      },
    },
    remote: {
      workspaceFiles: {
        async list(sessionId, path) {
          if (sessionId !== LOCAL_SESSION) return { ok: false, error: { message: 'not a local session' } }
          const key = path === '/' || path === '' ? '' : path
          return { ok: true, value: { path: key.replace(/^\//, ''), entries: local[key] ?? [], truncated: false } }
        },
      },
    },
  }

  const localeTables = {}
  const t = (key) => localeTables['docker-workspace']?.en?.[key] ?? key
  const components = new Map()
  const slotKey = (options) => `${options.name}#${options.key ?? options.id ?? ''}`
  const slots = {
    inject: (_owner, callback) => callback(),
    register: (options, component) => {
      components.set(slotKey(options), component)
      disposables.push(component)
      return () => {}
    },
  }
  const ctx = {
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    // The right-sidebar services mount asynchronously in the real host, so a
    // one-shot `get()` finds nothing. Reproduce that here: only `inject` sees them.
    get: (name) => (name === 'sidebarRightTabs' || name === 'sidebarRight' ? undefined : services[name]),
    inject: (deps, callback) => {
      const scope = { ...ctx, slots, effect: ctx.effect }
      for (const dep of deps) scope[dep] = services[dep]
      callback(scope)
    },
    slots,
    locale: {
      register: (namespace, tables) => { localeTables[namespace] = tables },
      bind: () => t,
    },
  }

  const plugin = definition.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module ${name}`)
  })
  plugin.apply(ctx)
  return { components, tabTypes, openTabs, openedTabsIn, openedResources, panels, t, services, disposables }
}

test('the sidebar action renders and opens the dialog on click', async () => {
  const harness = await boot()
  const action = harness.components.get('sidebar.footer.action#docker-workspace')
  const overlay = harness.components.get('shell.overlay#docker-add-workspace')
  assert.ok(action !== undefined && overlay !== undefined)

  const overlayView = await mount(overlay)
  const actionView = await mount(action, { wide: true })
  const button = actionView.container.querySelector('button')
  assert.match(button.textContent, /Add Docker workspace/)
  assert.equal(overlayView.container.querySelector('[role="dialog"]'), null)

  await act(async () => {
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  const dialog = overlayView.container.querySelector('[role="dialog"]')
  assert.ok(dialog !== null, 'clicking the action must open the dialog')
  assert.match(dialog.textContent, /Add workspace/)

  await actionView.unmount()
  await overlayView.unmount()
})

test('the add dialog lists containers and submits', async () => {
  const harness = await boot()
  const overlayView = await mount(harness.components.get('shell.overlay#docker-add-workspace'))
  const actionView = await mount(harness.components.get('sidebar.footer.action#docker-workspace'), { wide: true })
  await act(async () => {
    actionView.container.querySelector('button').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  await act(async () => { await tick() })

  const dialog = overlayView.container.querySelector('[role="dialog"]')
  assert.ok(dialog !== null)
  assert.match(dialog.querySelector('#dw-ctr').textContent, /notes/)

  const addButton = [...dialog.querySelectorAll('button')].find((node) => /^Add$/.test(node.textContent.trim()))
  assert.ok(addButton !== undefined, 'the Add button must render')
  await act(async () => {
    addButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  assert.match(overlayView.container.textContent, /Workspace added/i)

  await actionView.unmount()
  await overlayView.unmount()
})

test('the explorer tab renders the container tree and carries the host label', async () => {
  const harness = await boot()
  const explorer = harness.tabTypes.find((type) => type.kind === 'docker-workspace/explorer')
  assert.ok(explorer !== undefined, 'the explorer type must be registered')
  assert.equal(explorer.title(), 'Docker workspace files', 'the chip names the plugin, not the host browser')

  const body = harness.components.get('sidebar.right.pane.tab#docker-workspace/explorer')
  assert.ok(body !== undefined, 'the explorer body must be registered under its own id')
  const view = await mount(body, { sessionId: DOCKER_SESSION })
  assert.match(view.container.textContent, /notes:\/root\/notes\/fuzz/, 'the container path must be shown')
  assert.match(view.container.textContent, /mkdocs\.yml/)
  assert.match(view.container.textContent, /docs/)
  await view.unmount()
})

test('a session outside a Docker workspace gets an explanation, not a tree', async () => {
  const harness = await boot()
  const body = harness.components.get('sidebar.right.pane.tab#docker-workspace/explorer')
  const view = await mount(body, { sessionId: LOCAL_SESSION })
  assert.match(view.container.textContent, /not in a Docker workspace/i)
  await view.unmount()
})

test('clicking a file opens it in its own tab, not inside the tree column', async () => {
  const harness = await boot()
  const body = harness.components.get('sidebar.right.pane.tab#docker-workspace/explorer')
  const view = await mount(body, { sessionId: DOCKER_SESSION })

  const row = [...view.container.querySelectorAll('.dw-node')].find((node) => node.textContent.includes('mkdocs.yml'))
  assert.ok(row !== undefined)
  await act(async () => {
    row.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  assert.equal(harness.openedResources.length, 1, 'the file must open as a resource tab')
  // Private scheme, one encoded path segment — the reference plugin's shape.
  assert.equal(
    harness.openedResources[0],
    `dsh-resource://docker-workspace/${DOCKER_SESSION}/${encodeURIComponent('/root/notes/fuzz/mkdocs.yml')}`,
  )
  await view.unmount()
})

test('the file tab claims only container addresses and renders the file', async () => {
  const harness = await boot()
  const fileType = harness.tabTypes.find((type) => type.kind === 'docker-workspace/file')
  assert.ok(fileType !== undefined)
  const address = `dsh-resource://docker-workspace/${DOCKER_SESSION}/${encodeURIComponent('/root/notes/fuzz/mkdocs.yml')}`

  // Before the explorer body resolved the session, the claim declines.
  assert.equal(fileType.canOpen(address), false)

  const explorerView = await mount(harness.components.get('sidebar.right.pane.tab#docker-workspace/explorer'), { sessionId: DOCKER_SESSION })
  assert.equal(fileType.canOpen(address), true, 'a docker address is claimed')
  assert.equal(fileType.canOpen(`dsh-resource://docker-workspace/${LOCAL_SESSION}/x.txt`), false, 'a local session is not claimed')

  const viewer = harness.components.get('sidebar.right.pane.tab#docker-workspace/file')
  assert.ok(viewer !== undefined, 'the file tab body must be registered')
  const view = await mount(viewer, { useTabInfo: () => ({ tab: { contentId: address } }) })
  assert.match(view.container.textContent, /mkdocs\.yml/)
  assert.match(view.container.textContent, /site_name: demo/, 'the file content must render full width in its tab')

  await view.unmount()
  await explorerView.unmount()
})

test('the preview tab re-reads the file from its Refresh control', async () => {
  const harness = await boot()
  const address = `dsh-resource://docker-workspace/${DOCKER_SESSION}/${encodeURIComponent('/root/notes/fuzz/mkdocs.yml')}`
  const viewer = harness.components.get('sidebar.right.pane.tab#docker-workspace/file')
  const view = await mount(viewer, { useTabInfo: () => ({ tab: { contentId: address } }) })
  assert.match(view.container.textContent, /site_name: demo v1/)

  // The agent rewrites the file; the open tab must be able to pick it up.
  fileVersion = 2
  const refresh = [...view.container.querySelectorAll('button')].find((node) => node.textContent.trim() === 'Refresh')
  assert.ok(refresh !== undefined, 'the preview header must offer Refresh')
  await act(async () => {
    refresh.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  assert.match(view.container.textContent, /site_name: demo v2/, 'Refresh must re-read the container file')
  await view.unmount()
  fileVersion = 1
})

test('the add entry is mirrored into the Workspaces header beside the shipped control', async () => {
  const harness = await boot()
  const action = harness.components.get('sidebar.footer.action#docker-workspace')
  const overlay = harness.components.get('shell.overlay#docker-add-workspace')
  assert.ok(action !== undefined && overlay !== undefined)
  // The dialog lives on the frame-wide overlay, so mounting it makes the click's
  // effect observable end to end.
  const overlayView = await mount(overlay)

  // The host's own sidebar markup: a Workspaces section header whose action strip
  // holds the shipped "add workspace" button. The plugin has no slot there.
  const sidebar = document.createElement('div')
  sidebar.innerHTML = `
    <div class="_sectionHeader_abc">
      <span>Workspaces</span>
      <div class="_headerActions_def">
        <button class="_iconButton_ghi" aria-label="Add workspace"></button>
      </div>
    </div>
    <div class="_browser_xyz"></div>
    <div class="_footArea_jkl"></div>`
  document.body.appendChild(sidebar)
  const strip = sidebar.querySelector('._headerActions_def')

  // The component mounts where the host would put it: the footer area, which is
  // also the node the discovery walk starts from.
  const view = await mount(action, {})
  sidebar.querySelector('._footArea_jkl').appendChild(view.container)

  await act(async () => { await tick(); await tick() })
  const injected = strip.querySelector('.dw-header-entry')
  assert.ok(injected !== null, 'the entry must be mounted into the header strip')
  assert.match(injected.className, /_iconButton_ghi/, 'the shipped class list must be copied')
  assert.equal(injected.getAttribute('aria-label'), 'Add Docker workspace…')

  // Exactly one entry is on screen: the footer copy hides itself.
  const footerButton = view.container.querySelector('.dw-footer-action')
  assert.equal(footerButton.style.display, 'none', 'the footer copy must hide once mirrored')

  await act(async () => {
    injected.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  assert.ok(overlayView.container.querySelector('[role="dialog"]') !== null, 'the mirrored entry opens the add dialog')

  // React re-renders the strip and drops unknown children; the observer restores it.
  strip.innerHTML = '<button class="_iconButton_ghi" aria-label="Add workspace"></button>'
  await act(async () => { await tick(); await tick() })
  assert.ok(strip.querySelector('.dw-header-entry') !== null, 'the entry must survive a host re-render')

  await view.unmount()
  assert.equal(strip.querySelector('.dw-header-entry'), null, 'unmount must remove the injected node')
  await overlayView.unmount()
  sidebar.remove()
})

test('with no header seat the footer action stays visible', async () => {
  const harness = await boot()
  const action = harness.components.get('sidebar.footer.action#docker-workspace')
  // No host markup at all: the seat is absent, so the footer copy is the entry.
  const view = await mount(action, { onOpen: () => {} })
  await act(async () => { await tick() })
  const footerButton = view.container.querySelector('.dw-footer-action')
  assert.notEqual(footerButton.style.display, 'none', 'the footer action must remain the entry')
  await view.unmount()
})

test('the Start panel entry is the guide card, not a floating button', async () => {
  const harness = await boot()
  const explorer = harness.tabTypes.find((type) => type.kind === 'docker-workspace/explorer')
  assert.ok(explorer !== undefined)
  assert.equal(explorer.guide?.length, 1, 'one guide card opens the explorer tab')
  assert.equal(explorer.guide[0].title(), 'Docker workspace files')
  assert.equal(explorer.guide[0].description(), 'Browse the container files in this session workspace')

  // No header utility entry exists any more: the only entry points are the card
  // and the tab itself.
  assert.equal(
    harness.components.has('conversation.session.header.utilities#docker-files'),
    false,
    'no floating header button may be registered',
  )
})

test('the panel lists workspaces and previews a selected file', async () => {
  const harness = await boot()
  const view = await mount(harness.components.get('main#docker'))
  assert.match(view.container.textContent, /notes:\/root\/notes\/fuzz/)

  const target = [...view.container.querySelectorAll('.dw-node')].find((node) => node.textContent.includes('mkdocs.yml'))
  assert.ok(target !== undefined)
  await act(async () => {
    target.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await tick()
  })
  assert.match(view.container.textContent, /site_name: demo/)
  await view.unmount()
})
