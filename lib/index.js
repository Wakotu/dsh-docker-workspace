/**
 * dsh-docker-workspace — host half.
 *
 * Mounts one Docker workspace service and exposes it through the three surfaces a
 * plugin in this harness can own:
 *
 * - the panel's loopback HTTP route (`lib/route.js`),
 * - the agent tools (`lib/tools.js`),
 * - a best-effort bridge into `workspaceRegistry`, so a container folder also
 *   appears in the harness project list and a session can start in it.
 *
 * Every surface calls the same service methods, so a UI action and a tool call
 * cannot drift apart.
 *
 * @module dsh-docker-workspace
 */
import { DockerWorkspaceService } from './service.js'
import { WorkspaceStore, resolveRootDir } from './store.js'
import { registerRoutes } from './route.js'
import { createTools } from './tools.js'
import { createDiagnosticsLog } from './diagnostics.js'
import { join } from 'node:path'

/** Host plugin name, used in effect labels and diagnostics. */
export const name = 'dsh-docker-workspace'

/**
 * The panel route needs the webserver; the other services are used when the
 * composition provides them, so the plugin still mounts on a host without tools
 * or a workspace registry.
 */
export const inject = ['webServer']

/**
 * Mount the host half.
 * @param {import('@deepseek-ai/cordis').Context} ctx - host plugin context.
 * @param {{ route?: string, rootDir?: string, dockerPath?: string, timeoutMs?: number }} [config] - row configuration.
 * @returns {void}
 */
export function apply(ctx, config = {}) {
  const rootDir = resolveRootDir(config?.rootDir)
  // Diagnostics go to a file next to the records: the packaged host keeps no
  // plugin console output, so a registration failure would otherwise be invisible.
  const diagnostics = createDiagnosticsLog(join(rootDir, 'diagnostics.log'))
  const log = (message) => diagnostics.write(message)
  const store = new WorkspaceStore(rootDir)
  const service = new DockerWorkspaceService({ config: config ?? {}, store, log, diagnostics })

  // The registry is optional and may not be active yet: resolve it lazily so a
  // slow mount cannot leave project registration disabled for the whole process.
  service.useWorkspaceRegistry(() => ctx.get('workspaceRegistry'))

  // The right-sidebar tab asks which workspace its session runs in, so the host
  // resolves the session's recorded cwd instead of trusting the browser.
  // The session lookup is resolved per call: the service may mount after this
  // plugin, and capturing its absence once would disable the sidebar tab.
  service.useSessionLookup(
    (sessionId) => ctx.get('sessions')?.get?.(sessionId)?.header?.cwd,
  )

  ctx.effect(() => {
    store.load()
      .then(async () => {
        log(`ready: ${store.list().length} workspace record(s), diagnostics at ${diagnostics.file}`)
        const repaired = await service.repairMissingHarnessWorkspaces()
        if (repaired > 0) log(`restored ${repaired} missing project entr${repaired === 1 ? 'y' : 'ies'}`)
      })
      .catch((error) => { log(`cannot read workspace records: ${error.message}`) })
  }, 'dsh-docker-workspace: load records')

  const webServer = ctx.get('webServer')
  if (webServer !== undefined && typeof webServer.register === 'function') {
    ctx.effect(
      () => registerRoutes(webServer, service, { route: config?.route, log }),
      'dsh-docker-workspace: panel routes',
    )
  }

  // Tools mount after this plugin in some compositions; `inject` waits for the
  // registry instead of skipping it silently.
  const registerTools = (scope) => {
    const tools = scope.tools
    scope.effect(() => {
      const disposers = []
      for (const definition of createTools(service)) {
        try {
          disposers.push(tools.register(definition))
        } catch (error) {
          // A single rejected definition must not cost the other tools.
          log(`tool "${definition.name}" was not registered: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return () => { for (const dispose of disposers) dispose() }
    }, 'dsh-docker-workspace: agent tools')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools'], registerTools)
  } else {
    const tools = ctx.get('tools')
    if (tools !== undefined) registerTools({ tools, effect: ctx.effect.bind(ctx) })
  }
}
