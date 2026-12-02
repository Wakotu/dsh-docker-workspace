import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'

/**
 * Load the browser bundle without a browser.
 *
 * The bundle only touches `window.__ModuleLoader__` and `require('react')` at
 * load time, and its components run only when rendered, so a stub loader plus a
 * stub React is enough to exercise the plugin object and its slot registration —
 * which is where a typo would otherwise stay invisible until someone opens the
 * page.
 * @returns {Promise<{ plugin: any, registrations: any[], locales: any[], effects: string[] }>} the loaded plugin and what `apply` registered.
 */
async function loadBundle() {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let definition
  const fakeWindow = {
    __ModuleLoader__: {
      load(candidate) { definition = candidate },
    },
  }
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'fragment',
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useRef: (value) => ({ current: value }),
  }
  const require = (name) => {
    if (name === 'react') return react
    throw new Error(`unexpected module: ${name}`)
  }

  const globals = globalThis
  globals.window = fakeWindow
  try {
    // Evaluate as a classic script, exactly like the browser loader does.
    // eslint-disable-next-line no-new-func
    new Function(source)()
  } finally {
    delete globals.window
  }

  assert.ok(definition !== undefined, 'the bundle must call __ModuleLoader__.load')
  const registrations = []
  const locales = []
  const effects = []
  const tabTypes = []
  const openedTabs = []
  const services = {
    sidebarRightTabs: {
      register(tabDefinition) {
        tabTypes.push(tabDefinition)
        return () => {}
      },
    },
    sidebarRight: {
      openTab(kind) { openedTabs.push(kind) },
    },
  }
  const ctx = {
    effect(fn, label) {
      effects.push(label ?? '')
      return fn()
    },
    get(name) {
      return services[name]
    },
    // The right sidebar mounts asynchronously; `inject` is how the plugin waits for
    // it. The fake must expose it, or the tab registrations never run.
    inject(deps, callback) {
      const scope = { ...ctx, slots: ctx.slots, effect: ctx.effect }
      for (const dep of deps) scope[dep] = services[dep]
      callback(scope)
    },
    slots: {
      inject(owner) {
        return undefined
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
    locale: {
      register(namespace, tables) { locales.push({ namespace, tables }) },
      bind(namespace) {
        const table = locales.find((entry) => entry.namespace === namespace)?.tables ?? {}
        return (key) => table.en?.[key] ?? table.zh?.[key] ?? key
      },
    },
  }
  // `inject` must run the callback so registration happens.
  ctx.slots.inject = (_owner, callback) => callback()

  const plugin = definition.factory(require)
  const dispose = plugin.apply(ctx)
  assert.equal(typeof dispose, 'function')
  return { plugin, registrations, locales, effects, tabTypes, openedTabs, dispose }
}

test('the bundle registers the panel, one add action and the files tab', async () => {
  const { plugin, registrations, locales, tabTypes, dispose } = await loadBundle()

  assert.equal(typeof plugin.apply, 'function')
  assert.deepEqual([...plugin.inject].sort(), ['locale', 'slots'])

  const main = registrations.find((entry) => entry.options.name === 'main')
  assert.ok(main !== undefined, 'the main panel must be registered')
  assert.equal(main.options.key, 'docker')
  assert.equal(main.options.locale, 'docker-workspace')
  assert.equal(typeof main.component, 'function')

  // One sidebar entry only: the "Add Docker workspace" footer action.
  assert.equal(
    registrations.some((entry) => entry.options.name === 'sidebar.panellist'),
    false,
    'the plugin must not add a second sidebar list of workspaces',
  )
  const action = registrations.find((entry) => entry.options.name === 'sidebar.footer.action')
  assert.ok(action !== undefined, 'the add action must be registered')
  assert.equal(action.options.id, 'docker-workspace')
  assert.equal(typeof action.component, 'function')

  // The dialog lives on the frame-wide overlay, not inside the panel.
  const overlay = registrations.find((entry) => entry.options.name === 'shell.overlay')
  assert.ok(overlay !== undefined, 'the add dialog must be registered on shell.overlay')
  assert.equal(overlay.options.id, 'docker-add-workspace')

  // Clicking the sidebar action must reach the dialog even when the layout
  // service is missing (the fake ctx has none) — the bug this guards against.
  const overlayElement = overlay.component({})
  const actionElement = action.component({ wide: true })
  assert.equal(typeof overlayElement.props.addRequest.take, 'function')
  assert.equal(overlayElement.props.addRequest.take(), false, 'nothing is pending before the click')
  actionElement.props.onOpen()
  assert.equal(overlayElement.props.addRequest.take(), true, 'the click must request the dialog')

  // Two types, matching the reference implementation: an explorer tab of our own
  // (title matches the host's file browser) and a file preview on a private scheme.
  assert.equal(tabTypes.length, 2, 'explorer tab + file preview')
  const explorer = tabTypes.find((type) => type.kind === 'docker-workspace/explorer')
  assert.ok(explorer !== undefined, 'the explorer tab type must be registered')
  assert.equal(explorer.title(), 'Docker workspace files')
  const fileType = tabTypes.find((type) => type.kind === 'docker-workspace/file')
  assert.ok(fileType !== undefined, 'the file preview type must be registered')
  assert.equal(fileType.patterns?.[0], 'dsh-resource://docker-workspace/**')
  assert.equal(fileType.keepMounted, true)
  assert.equal(typeof fileType.canOpen, 'function')

  const bodies = registrations.filter((entry) => entry.options.name === 'sidebar.right.pane.tab')
  assert.deepEqual(
    bodies.map((entry) => entry.options.key).sort(),
    ['docker-workspace/explorer', 'docker-workspace/file'],
    'one body per type',
  )

  // The entry point is a guide entry on the type, not a separate header button:
  // the Start panel renders one card per guide entry and opens that type as a page,
  // which is exactly how the reference plugin puts "Workspace files" there.
  assert.equal(explorer.guide?.length, 1, 'the explorer type must contribute a guide entry')
  assert.equal(explorer.guide[0].id, 'docker-workspace/explorer')
  assert.equal(explorer.guide[0].title(), 'Docker workspace files')
  assert.equal(typeof explorer.guide[0].description, 'function')

  assert.equal(
    registrations.some((entry) => entry.options.name === 'conversation.session.header.utilities'),
    false,
    'there must be no separate header button',
  )

  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, 'docker-workspace')

  // Every key must exist in both languages, or the panel shows raw keys.
  const { en, zh } = locales[0].tables
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof value, 'string', `en.${key}`)
    assert.ok(value.length > 0, `en.${key} must not be empty`)
    assert.equal(typeof zh[key], 'string', `zh.${key}`)
    assert.ok(zh[key].length > 0, `zh.${key} must not be empty`)
    assert.equal(/[\uFFFD]/.test(value), false, `en.${key} contains a replacement character`)
    assert.equal(/[\uFFFD]/.test(zh[key]), false, `zh.${key} contains a replacement character`)
  }

  // No placeholder copy from an earlier draft may survive unreferenced.
  for (const key of ['panel', 'title', 'add', 'download', 'downloading', 'downloadStarted', 'retry', 'dirEmpty', 'binary']) {
    assert.ok(key in en, `missing locale key ${key}`)
  }

  dispose()
})

test('the bundle declares no bare imports and no document writes', async () => {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.equal(/^\s*import\s/m.test(source), false, 'the browser bundle must not use static imports')
  // No surface may be appended outside the slot system. Observing document.body is
  // allowed: the header mirror has to notice when the Workspaces region mounts, and
  // the reference implementation observes the body for the same reason.
  assert.equal(/document\.body\.(appendChild|append|prepend|insertBefore)\b/.test(source), false, 'nothing may be appended to document.body')
  assert.equal(/@deepseek-ai\//.test(source), false, 'the panel must not import harness client packages')
  assert.match(source, /--dsw-alias-/, 'the stylesheet must use theme tokens')
  assert.equal(/#[0-9a-fA-F]{3,6}\b/.test(source.replace(/#fff/g, '')), false, 'only documented fallback colours may be literal')
  // A failed listing must not re-trigger itself: the fetch guard has to stop on
  // either a settled result or a recorded failure.
  assert.match(
    source,
    /children !== null \|\| failure !== null/,
    'a directory fetch must not loop after a failure; keep the failure guard in the effect',
  )
})
