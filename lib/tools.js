/**
 * Agent tools.
 *
 * Each tool is a thin wrapper over {@link DockerWorkspaceService}, so the agent
 * and the panel perform the same operations with the same error codes. A tool
 * resolves its container from the session's workspace by default and accepts an
 * explicit `workspaceId` (or `context`/`container`) to reach another one.
 *
 * Definitions are plain objects with JSON Schema parameters: the registry requires
 * only `name`, `description`, `parameters`, `output { schema, render }` and
 * `execute`, so the plugin declares no dependency on a harness package to build
 * them.
 *
 * @module dsh-docker-workspace/tools
 */
import { DockerWorkspaceError } from './errors.js'

/** Largest file body returned to the model by one read. */
const MAX_TOOL_READ_BYTES = 128 * 1024

/**
 * Describe the `png`-style result plumbing shared by every tool.
 * @param {string} description - what the tool returns.
 * @returns {{ schema: { type: string }, render: (args: unknown, value: unknown) => Array<{ type: string, text: string }> }} output declaration.
 */
function textOutput(description) {
  return {
    schema: { type: 'string', description },
    render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  }
}

/**
 * Resolve the container target a tool call means.
 * @param {import('./service.js').DockerWorkspaceService} service - the service.
 * @param {Record<string, unknown>} args - tool arguments.
 * @param {{ agent?: { session?: { header?: { cwd?: string } } } }} [exec] - tool execution context.
 * @returns {{ context: string, container: string, path: string, id?: string, title?: string }} the target.
 */
function resolveTarget(service, args, exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return service.resolve({
    workspaceId: typeof args.workspaceId === 'string' ? args.workspaceId : undefined,
    workspacePath: typeof args.workspaceId === 'string' && args.workspaceId !== '' ? undefined : cwd,
    context: typeof args.context === 'string' ? args.context : undefined,
    container: typeof args.container === 'string' ? args.container : undefined,
    path: typeof args.path === 'string' ? args.path : undefined,
  })
}

/**
 * Wrap a failure into model-readable text instead of throwing raw CLI stderr.
 * @param {unknown} error - the thrown value.
 * @returns {never} always throws a DockerWorkspaceError with a stable message.
 */
function fail(error) {
  if (error instanceof DockerWorkspaceError || (error !== null && typeof error === 'object' && 'code' in error)) throw error
  throw new DockerWorkspaceError('TOOL_FAILED', error instanceof Error ? error.message : String(error))
}

/**
 * Build the tool definitions.
 * @param {import('./service.js').DockerWorkspaceService} service - the service.
 * @returns {Array<Record<string, unknown>>} registry-ready definitions.
 */
export function createTools(service) {
  const workspaceParam = {
    type: 'string',
    description: 'Docker workspace id. Omit to use the workspace this session runs in.',
  }
  const contextParam = { type: 'string', description: 'Docker context name, for example "desktop-linux" or a remote context.' }
  const containerParam = { type: 'string', description: 'Container name or id.' }

  const definitions = [
    {
      name: 'dw_contexts',
      description: 'List Docker CLI contexts. Use this before dw_containers to find the context name of a remote Docker host.',
      parameters: {
        type: 'object',
        properties: {
          probe: { type: 'boolean', description: 'Also check that each context answers, which connects to remote hosts.' },
        },
        additionalProperties: false,
      },
      output: textOutput('JSON list of contexts with name, endpoint, current flag and optional reachability.'),
      async execute(args) {
        try {
          const contexts = await service.listContexts()
          if (args.probe !== true) return JSON.stringify(contexts, null, 2)
          const probed = []
          for (const context of contexts) probed.push({ ...context, ...(await service.probeContext(context.name)) })
          return JSON.stringify(probed, null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_containers',
      description: 'List containers on a Docker context. Use dw_workspaces to attach a folder inside one as a workspace.',
      parameters: {
        type: 'object',
        properties: {
          context: contextParam,
          all: { type: 'boolean', description: 'Include stopped containers.' },
        },
        additionalProperties: false,
      },
      output: textOutput('JSON list of containers with id, name, image, state and status.'),
      async execute(args) {
        try {
          const containers = await service.listContainers({
            context: typeof args.context === 'string' ? args.context : '',
            all: args.all === true,
          })
          return JSON.stringify(containers, null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_workspaces',
      description: 'List, add or remove Docker workspaces. Adding one binds a container folder and registers the workspace with the harness so a session can run in it.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'add', 'remove'], description: 'Operation to perform.' },
          context: contextParam,
          container: containerParam,
          path: { type: 'string', description: 'Absolute folder path inside the container, for example "/workspace".' },
          title: { type: 'string', description: 'Display title for the new workspace.' },
          workspaceId: { type: 'string', description: 'Workspace id, required by remove.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: textOutput('JSON result: the workspace list, the created workspace, or whether a removal happened.'),
      async execute(args) {
        try {
          if (args.action === 'add') {
            const added = await service.addWorkspace({
              context: args.context,
              container: args.container,
              path: args.path,
              title: args.title,
            })
            return JSON.stringify(added, null, 2)
          }
          if (args.action === 'remove') {
            if (typeof args.workspaceId !== 'string' || args.workspaceId === '') {
              throw new DockerWorkspaceError('NO_SUCH_WORKSPACE', 'workspaceId is required to remove a workspace')
            }
            return JSON.stringify(await service.removeWorkspace(args.workspaceId), null, 2)
          }
          return JSON.stringify(service.listWorkspaces(), null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_ls',
      description: 'List one directory inside the container of the current Docker workspace.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: workspaceParam,
          path: { type: 'string', description: 'Absolute container path. Defaults to the workspace folder.' },
        },
        additionalProperties: false,
      },
      output: textOutput('JSON listing of entries with name, type, size, mtime and path.'),
      async execute(args, exec) {
        try {
          const target = resolveTarget(service, args, exec)
          const listing = await service.listDir(target, args.path ?? target.path, exec?.signal)
          return JSON.stringify(listing, null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_read',
      description: 'Read a text file inside the container of the current Docker workspace.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: workspaceParam,
          path: { type: 'string', description: 'Absolute container file path.' },
          maxBytes: { type: 'number', description: 'Read limit in bytes, capped at 131072.' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      output: textOutput('The file text, or a clear failure when it is a directory or above the read limit.'),
      async execute(args, exec) {
        try {
          const target = resolveTarget(service, args, exec)
          const requested = Number.isFinite(args.maxBytes) ? Number(args.maxBytes) : MAX_TOOL_READ_BYTES
          const limit = Math.min(Math.max(requested, 1), MAX_TOOL_READ_BYTES)
          const file = await service.readFile(target, args.path, { maxBytes: limit, signal: exec?.signal })
          return file.data.toString('utf8')
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_write',
      description: 'Write a text file inside the container of the current Docker workspace, creating parent folders as needed.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: workspaceParam,
          path: { type: 'string', description: 'Absolute container file path.' },
          content: { type: 'string', description: 'Full replacement content.' },
        },
        required: ['path', 'content'],
        additionalProperties: false,
      },
      output: textOutput('JSON with the written path and byte size.'),
      async execute(args, exec) {
        try {
          const target = resolveTarget(service, args, exec)
          const result = await service.writeFile(target, args.path, String(args.content ?? ''), { signal: exec?.signal })
          return JSON.stringify(result, null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
    {
      name: 'dw_exec',
      description: 'Run a shell command inside the container of the current Docker workspace. The working directory defaults to the workspace folder.',
      parameters: {
        type: 'object',
        properties: {
          workspaceId: workspaceParam,
          command: { type: 'string', description: 'Command line passed to `sh -c` inside the container.' },
          workdir: { type: 'string', description: 'Absolute container working directory.' },
          timeoutMs: { type: 'number', description: 'Deadline in milliseconds, capped at 600000.' },
        },
        required: ['command'],
        additionalProperties: false,
      },
      output: textOutput('JSON with stdout, stderr and the exit code.'),
      async execute(args, exec) {
        try {
          const target = resolveTarget(service, args, exec)
          const result = await service.exec(target, String(args.command ?? ''), {
            workdir: typeof args.workdir === 'string' ? args.workdir : target.path,
            timeoutMs: Number.isFinite(args.timeoutMs) ? Number(args.timeoutMs) : undefined,
            signal: exec?.signal,
          })
          return JSON.stringify(result, null, 2)
        } catch (error) {
          return fail(error)
        }
      },
    },
  ]

  return definitions
}
