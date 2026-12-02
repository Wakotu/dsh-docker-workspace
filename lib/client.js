window.__ModuleLoader__.load({
  id: 'dsh-docker-workspace',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState } = React
    const h = React.createElement

    /** Main-panel key: shared by the sidebar launcher and the panel occupant. */
    const PANEL_ID = 'docker'
    /** Locale namespace for every visible string in this plugin. */
    const NS = 'docker-workspace'
    /** The host route registered by lib/route.js. */
    const API = '/dsh-docker-workspace/api'
    /** Right-sidebar tab type id: the key its body and title register under. */
    const FILES_TAB_ID = 'docker-workspace/explorer'
    /** Tab type that renders one container file in its own tab. */
    const FILE_TAB_ID = 'docker-workspace/file'
    const FILE_TAB_KIND = 'docker-workspace/file'
    /**
     * Private resource scheme for container files.
     *
     * The reference implementation does the same (`dsh-resource://dsh-remote/…`):
     * the `file` protocol has exactly one provider and the host's own preview owns
     * it, so a container file gets its own scheme and a tab type that claims it.
     */
    const FILE_SCHEME = 'dsh-resource://docker-workspace/'
    /** Sidebar footer action id (the single "Add Docker workspace" entry). */
    const ADD_ACTION_ID = 'docker-workspace'

    /**
     * One-shot request channel for "open the panel and start adding a workspace".
     *
     * The footer action lives outside the panel, so it cannot set the panel's
     * state directly. A request is taken once: opening the panel later must not
     * re-open the dialog, and a request made before the panel mounts is not lost.
     * @returns {{ request: () => void, take: () => boolean, subscribe: (fn: () => void) => () => void }} the channel.
     */
    function createAddRequest() {
      let pending = false
      const listeners = new Set()
      const notify = () => { for (const listener of listeners) listener() }
      return {
        request() {
          pending = true
          notify()
        },
        take() {
          if (!pending) return false
          pending = false
          return true
        },
        /** Tell subscribers something changed without opening the dialog again. */
        notify,
        subscribe(listener) {
          listeners.add(listener)
          return () => { listeners.delete(listener) }
        },
      }
    }

    const zh = {
      'panel': 'Docker 工作区',
      'workspaceFiles': 'Docker 工作区文件',
      'workspaceFilesHint': '浏览本会话工作区中的容器文件',
      'tabNoWorkspace': '当前会话不在 Docker 工作区中。',
      'tabNoWorkspaceHint': '先在 Docker 工作区里添加容器内文件夹，再在该工作区中打开会话。',
      'title': 'Docker 工作区',
      'subtitle': '把容器内的文件夹添加为工作区',
      'add': '添加工作区',
      'addSubtitle': '选择 Docker context、容器和容器内的文件夹',
      'refresh': '刷新',
      'refreshFile': '重新读取该文件',
      'back': '返回',
      'cancel': '取消',
      'create': '添加',
      'creating': '添加中…',
      'remove': '移除',
      'removeConfirm': '移除此工作区？记录会被删除，容器内的文件不受影响。',
      'empty': '还没有 Docker 工作区。',
      'emptyHint': '点击「添加 Docker 工作区」，选择 Docker context、容器和容器内的文件夹。',
      'loading': '加载中…',
      'context': 'Docker context',
      'container': '容器',
      'containerPath': '容器内路径',
      'folder': '文件夹',
      'titleField': '显示名称',
      'showStopped': '包含已停止的容器',
      'noContainers': '该 context 上没有容器。',
      'noContexts': '没有找到任何 Docker context，请确认 docker CLI 可用。',
      'up': '上级目录',
      'noSelection': '在左侧选择文件以预览。',
      'download': '下载',
      'downloading': '下载中…',
      'downloadStarted': '已开始下载',
      'dirEmpty': '这个目录是空的。',
      'binary': '该文件不是文本，无法预览。',
      'readFailed': '读取失败',
      'addFailed': '添加失败',
      'loadFailed': '加载失败',
      'tree': '文件',
      'downloadFailed': '下载失败',
      'retry': '重试',
      'errDaemon': '无法连接 Docker，请确认 docker CLI 与守护进程可用。',
      'errNoContext': '没有可用的 Docker context。',
      'errNoContainer': '找不到该容器，可能已停止或被删除。',
      'errNoShell': '该容器内没有可用的 sh，无法浏览目录。',
      'errPermission': '容器内没有访问该路径的权限。',
      'errEnoent': '路径不存在。',
      'errIsDir': '这是一个目录，不能作为文件读取。',
      'errTooLarge': '文件过大，无法预览。',
      'errNoWorkspace': '当前会话没有绑定 Docker 工作区。',
      'errInvalidPath': '路径不合法，不能跳出容器根目录。',
      'errTimeout': 'Docker 没有在超时时间内返回。远程 context 可能较慢，可在插件配置里调大 timeoutMs。',
      'slowHint': '远程 context 首次连接较慢，仍在等待…',
      'addEntry': '添加 Docker 工作区…',
      'manage': '管理工作区',
      'added': '已添加工作区',
      'alreadyAdded': '工作区已存在，已重新登记项目条目',
      'noHarnessEntry': '（项目列表尚未登记）',
      'missingEntries': '{count} 个工作区没有登记到左侧项目列表（点击查看诊断）',
      'notAContainerFile': '这个文件不属于 Docker 工作区，请用宿主自带的预览。',
    }

    const en = {
      'panel': 'Docker workspaces',
      'workspaceFiles': 'Docker workspace files',
      'workspaceFilesHint': 'Browse the container files in this session workspace',
      'tabNoWorkspace': 'This session is not in a Docker workspace.',
      'tabNoWorkspaceHint': 'Add a container folder in the Docker workspaces panel, then start a session in it.',
      'title': 'Docker workspaces',
      'subtitle': 'Attach a folder inside a container',
      'add': 'Add workspace',
      'addSubtitle': 'Choose a Docker context, a container and a folder inside it',
      'refresh': 'Refresh',
      'refreshFile': 'Re-read this file',
      'back': 'Back',
      'cancel': 'Cancel',
      'create': 'Add',
      'creating': 'Adding…',
      'remove': 'Remove',
      'removeConfirm': 'Remove this workspace? The record is deleted; files in the container are untouched.',
      'empty': 'No Docker workspaces yet.',
      'emptyHint': 'Choose "Add workspace", then pick a Docker context, a container and a folder inside it.',
      'loading': 'Loading…',
      'context': 'Docker context',
      'container': 'Container',
      'containerPath': 'Path in container',
      'folder': 'Folder',
      'titleField': 'Display name',
      'showStopped': 'Include stopped containers',
      'noContainers': 'No containers on this context.',
      'noContexts': 'No Docker context found. Check that the docker CLI is available.',
      'up': 'Parent folder',
      'noSelection': 'Select a file on the left to preview it.',
      'download': 'Download',
      'downloading': 'Downloading…',
      'downloadStarted': 'Download started',
      'dirEmpty': 'This folder is empty.',
      'binary': 'This file is not text, so it has no preview.',
      'readFailed': 'Could not read the file',
      'addFailed': 'Could not add the workspace',
      'loadFailed': 'Could not load',
      'tree': 'Files',
      'downloadFailed': 'Download failed',
      'retry': 'Retry',
      'errDaemon': 'Cannot reach Docker. Check that the docker CLI and the daemon are available.',
      'errNoContext': 'No Docker context is available.',
      'errNoContainer': 'That container is gone, stopped, or was never running.',
      'errNoShell': 'This container has no usable sh, so its directories cannot be listed.',
      'errPermission': 'Permission denied inside the container.',
      'errEnoent': 'That path does not exist.',
      'errIsDir': 'That is a directory, not a file.',
      'errTooLarge': 'The file is too large to preview.',
      'errNoWorkspace': 'This session is not bound to a Docker workspace.',
      'errInvalidPath': 'Invalid path: it cannot escape the container root.',
      'errTimeout': 'Docker did not answer within the timeout. A remote context can be slow; raise timeoutMs in the plugin config.',
      'slowHint': 'A remote context can take a while on first contact. Still waiting…',
      'addEntry': 'Add Docker workspace…',
      'manage': 'Manage workspaces',
      'added': 'Workspace added',
      'alreadyAdded': 'Workspace already existed — its project entry was re-registered',
      'noHarnessEntry': '(not registered in the project list)',
      'missingEntries': '{count} workspace(s) have no entry in the project list (click for diagnostics)',
      'notAContainerFile': 'This file is not in a Docker workspace; the host preview owns it.',
    }

    /** Map a host error code onto the copy that explains it. */
    const ERROR_KEYS = {
      DAEMON_UNREACHABLE: 'errDaemon',
      DOCKER_MISSING: 'errDaemon',
      DOCKER_FAILED: 'errDaemon',
      NO_CONTEXT: 'errNoContext',
      NO_SUCH_CONTEXT: 'errNoContext',
      NO_SUCH_CONTAINER: 'errNoContainer',
      NO_CONTAINER: 'errNoContainer',
      NO_SHELL: 'errNoShell',
      PERMISSION_DENIED: 'errPermission',
      ENOENT: 'errEnoent',
      IS_A_DIRECTORY: 'errIsDir',
      TOO_LARGE: 'errTooLarge',
      NO_WORKSPACE: 'errNoWorkspace',
      NO_SUCH_WORKSPACE: 'errNoWorkspace',
      INVALID_PATH: 'errInvalidPath',
      TIMEOUT: 'errTimeout',
    }

    /**
     * Turn a host failure into a localized line plus the raw detail.
     * @param {(key: string) => string} t - bound translator.
     * @param {unknown} error - the thrown value from `call`.
     * @param {string} fallbackKey - copy used when the code has no mapping.
     * @returns {{ text: string, detail: string }} display text and hover detail.
     */
    function errorCopy(t, error, fallbackKey) {
      const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
      const detail = error !== null && typeof error === 'object' && typeof error.message === 'string'
        ? error.message
        : String(error)
      const key = ERROR_KEYS[code]
      return { text: key === undefined ? t(fallbackKey) : t(key), detail }
    }

    /** Panel styles: theme tokens only, so light and dark both follow the host. */
    const CSS = `
.dw-root{display:flex;flex-direction:column;height:100%;min-height:0;position:relative;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:inherit}
.dw-head{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:0.5px solid var(--dsw-alias-border-l3);flex:0 0 auto}
.dw-head h1{font-size:15px;font-weight:600;margin:0}
.dw-head p{margin:1px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dw-spacer{flex:1}
.dw-btn{appearance:none;border:0.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;padding:5px 10px;border-radius:7px;cursor:pointer;display:inline-flex;align-items:center;gap:5px}
.dw-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.dw-btn:disabled{opacity:.5;cursor:default}
.dw-btn.dw-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-state-business-primary));border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.dw-btn.dw-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover,var(--dsw-alias-state-business-primary))}
.dw-btn.dw-quiet{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}
.dw-body{display:flex;flex:1;min-height:0;min-width:0;overflow:hidden}
.dw-left{width:264px;min-width:180px;flex:0 0 auto;border-right:0.5px solid var(--dsw-alias-border-l3);display:flex;flex-direction:column;min-height:0}
.dw-left-scroll{overflow:auto;flex:1;padding:8px}
.dw-right{flex:1;display:flex;min-height:0;min-width:0}
.dw-tree{width:290px;min-width:160px;flex:0 0 auto;overflow:auto;border-right:0.5px solid var(--dsw-alias-border-l3);padding:6px 4px}
.dw-preview{flex:1;display:flex;flex-direction:column;min-height:0;min-width:0}
.dw-ws{padding:9px 10px;border-radius:8px;cursor:pointer;display:flex;flex-direction:column;gap:2px;border:0.5px solid transparent}
.dw-ws:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dw-ws.dw-active{background:var(--dsw-alias-interactive-bg-active);border-color:var(--dsw-alias-border-l3)}
.dw-ws-name{font-size:13px;font-weight:500;display:flex;align-items:center;gap:6px}
.dw-ws-path{font-size:11px;color:var(--dsw-alias-label-tertiary);word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.dw-ws-remove{opacity:.5;border:none;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer;font:inherit;font-size:13px;line-height:1;padding:3px 6px;border-radius:5px;margin-left:auto}
.dw-ws:hover .dw-ws-remove,.dw-ws:focus-within .dw-ws-remove,.dw-ws.dw-active .dw-ws-remove{opacity:1}
.dw-ws-remove:hover{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground,#fff)}
.dw-confirm{display:flex;flex-direction:column;gap:6px;margin-top:6px;padding-top:6px;border-top:0.5px solid var(--dsw-alias-border-l3);font-size:11px;color:var(--dsw-alias-label-secondary);line-height:1.45}
.dw-empty{padding:28px 18px;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:1.6;text-align:center}
.dw-error{padding:10px 12px;margin:8px;border-radius:8px;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-state-error-primary)}
.dw-field{display:flex;flex-direction:column;gap:5px;padding:0 0 12px}
.dw-field label{font-size:11px;color:var(--dsw-alias-label-tertiary);text-transform:uppercase;letter-spacing:.04em}
.dw-field select,.dw-field input{width:100%;box-sizing:border-box;font:inherit;font-size:12px;padding:6px 8px;border-radius:7px;border:0.5px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.dw-check{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);padding-bottom:10px}
.dw-actions{display:flex;gap:8px;padding-top:2px}
.dw-node{display:flex;align-items:center;gap:5px;min-height:26px;padding:3px 6px;border-radius:6px;cursor:pointer;font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:none}
.dw-node:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dw-node.dw-selected{background:var(--dsw-alias-interactive-bg-active)}
.dw-node-note{display:flex;align-items:center;gap:6px;min-height:26px;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.dw-node-error{display:flex;align-items:center;gap:6px;min-height:26px;font-size:11.5px;color:var(--dsw-alias-state-error-primary)}
.dw-node-name{overflow:hidden;text-overflow:ellipsis;flex:1}
.dw-node-meta{color:var(--dsw-alias-label-caption);font-size:10.5px;flex:0 0 auto}
.dw-caret{width:12px;flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-size:9px;text-align:center}
.dw-glyph{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-size:11px}
.dw-crumb{display:flex;align-items:center;gap:4px;padding:6px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l3);font-size:11.5px;color:var(--dsw-alias-label-secondary);flex:0 0 auto;overflow:hidden;white-space:nowrap}
.dw-crumb span{overflow:hidden;text-overflow:ellipsis}
.dw-crumb button{border:none;background:transparent;color:inherit;font:inherit;cursor:pointer;padding:1px 3px;border-radius:4px;white-space:nowrap}
.dw-crumb button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dw-crumb-sep{color:var(--dsw-alias-label-caption)}
.dw-pv-head{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:0.5px solid var(--dsw-alias-border-l3);font-size:12px;flex:0 0 auto;min-height:20px}
.dw-pv-name{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dw-pv-body{flex:1;overflow:auto;min-height:0;position:relative}
.dw-pre{margin:0;padding:12px 14px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.55;white-space:pre;tab-size:2;color:var(--dsw-alias-label-primary)}
.dw-img{display:block;max-width:100%;max-height:100%;margin:auto;padding:12px;box-sizing:border-box}
.dw-note{padding:26px 18px;font-size:12px;color:var(--dsw-alias-label-tertiary);text-align:center;line-height:1.6}
.dw-toast{position:sticky;bottom:0;padding:8px 12px;font-size:11.5px;color:var(--dsw-alias-label-secondary);border-top:0.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1)}
.dw-floating-note{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:61;display:flex;gap:8px;align-items:center;padding:8px 14px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l3);box-shadow:0 8px 24px rgba(0,0,0,.18);font-size:12px;color:var(--dsw-alias-label-primary);pointer-events:none;max-width:80vw}
.dw-floating-warn{color:var(--dsw-alias-state-error-primary)}
.dw-warn{margin:8px;padding:8px 12px;border-radius:8px;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l3)}
.dw-warn summary{cursor:pointer;color:var(--dsw-alias-state-error-primary)}
.dw-warn-body{display:flex;flex-direction:column;gap:4px;padding-top:6px}
.dw-warn-path{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--dsw-alias-label-tertiary);word-break:break-all}
.dw-warn-line{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:10.5px;color:var(--dsw-alias-label-tertiary);white-space:pre-wrap;word-break:break-all}
.dw-overlay{position:fixed;inset:0;background:rgba(0,0,0,.28);display:flex;align-items:center;justify-content:center;padding:24px;z-index:60;pointer-events:auto}
.dw-dialog{width:min(560px,100%);max-height:min(88%,720px);display:flex;flex-direction:column;border-radius:12px;background:var(--dsw-alias-bg-base);border:0.5px solid var(--dsw-alias-border-l3);box-shadow:0 18px 48px rgba(0,0,0,.28);overflow:hidden}
.dw-dialog-head{display:flex;align-items:flex-start;gap:10px;padding:14px 16px 10px;border-bottom:0.5px solid var(--dsw-alias-border-l3);flex:0 0 auto}
.dw-dialog-title{font-size:14px;font-weight:600}
.dw-dialog-sub{font-size:11.5px;color:var(--dsw-alias-label-tertiary);margin-top:2px}
.dw-dialog-body{overflow:auto;padding:14px 16px 4px;min-height:0}
.dw-dialog-body .dw-left-scroll{padding:0;overflow:visible}
.dw-dialog-body .dw-actions{position:sticky;bottom:0;background:var(--dsw-alias-bg-base);padding:10px 0 4px;border-top:0.5px solid var(--dsw-alias-border-l3);justify-content:flex-end}
.dw-dialog-err{padding:0 16px 12px}
.dw-tab{display:flex;flex-direction:column;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit}
.dw-tab-body{display:flex;flex:1;min-height:0;min-width:0}
.dw-footer-action{white-space:nowrap;font-size:11.5px;padding:4px 8px;max-width:100%}
@media (max-width: 760px){
.dw-body{flex-direction:column;overflow:auto}
.dw-left{width:100%;min-width:0;border-right:none;border-bottom:0.5px solid var(--dsw-alias-border-l3);max-height:42%}
.dw-right{flex-direction:column}
.dw-tree{width:100%;min-width:0;border-right:none;border-bottom:0.5px solid var(--dsw-alias-border-l3);max-height:38%}
}
.dw-badge{font-size:10.5px;color:var(--dsw-alias-label-tertiary);border:0.5px solid var(--dsw-alias-border-l3);border-radius:999px;padding:1px 7px}
.dw-scroll::-webkit-scrollbar{width:10px;height:10px}
.dw-scroll::-webkit-scrollbar-thumb{background:var(--dsh-scrollbar-thumb,var(--dsw-alias-border-l3));border-radius:8px}
`

    /**
     * Call the host route.
     * @param {string} method - API method name.
     * @param {Record<string, unknown>} [params] - method parameters.
     * @returns {Promise<any>} the method value.
     */
    async function call(method, params = {}, signal) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, params }),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      if (body?.ok !== true) {
        const failure = new Error(body?.error?.message ?? 'request failed')
        failure.code = body?.error?.code ?? ''
        throw failure
      }
      return body.value
    }

    /**
     * Report a client-side event into the host's diagnostics log.
     *
     * Errors that surface only in the browser console are invisible on a packaged
     * host, which is why a failed registration could not be diagnosed. This is
     * fire-and-forget: reporting must never break the feature it reports on.
     * @param {string} level - `info`, `warn` or `error`.
     * @param {string} message - what happened.
     * @param {unknown} [detail] - optional JSON-serializable context.
     * @returns {void}
     */
    function report(level, message, detail) {
      try {
        const payload = { method: 'log', params: { level, message, ...(detail === undefined ? {} : { detail }) } }
        void fetch(API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }).catch(() => {})
      } catch {
        // Best effort only.
      }
    }

    /**
     * Build the byte URL for one file.
     * @param {{ workspaceId?: string, context?: string, container?: string, path: string }} ref - file reference.
     * @param {boolean} [download] - ask for an attachment disposition.
     * @returns {string} absolute-from-root path with query.
     */
    function rawUrl(ref, download = false) {
      const query = new URLSearchParams()
      if (ref.workspaceId) query.set('workspaceId', ref.workspaceId)
      if (ref.context) query.set('context', ref.context)
      if (ref.container) query.set('container', ref.container)
      query.set('path', ref.path)
      if (download) query.set('download', '1')
      return `${API}/raw?${query.toString()}`
    }

    /** Image extensions the panel renders inline. */
    const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'])
    /** Extensions the panel asks the host to read as text. */
    const TEXT_EXT = new Set([
      'c', 'cc', 'cfg', 'conf', 'cpp', 'cs', 'css', 'csv', 'dockerfile', 'env', 'go', 'h', 'hpp',
      'html', 'ini', 'java', 'js', 'json', 'jsx', 'kt', 'less', 'log', 'lua', 'md', 'mjs', 'php',
      'pl', 'properties', 'py', 'rb', 'rs', 'scss', 'sh', 'sql', 'toml', 'ts', 'tsx', 'txt',
      'vue', 'xml', 'yaml', 'yml', 'zsh',
    ])

    /**
     * @param {string} path - container path.
     * @returns {string} lowercase extension.
     */
    function extOf(path) {
      const name = path.slice(path.lastIndexOf('/') + 1)
      const dot = name.lastIndexOf('.')
      return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
    }

    /**
     * @param {number} bytes - byte count.
     * @returns {string} a short human-readable size.
     */
    function humanSize(bytes) {
      if (!Number.isFinite(bytes) || bytes < 0) return ''
      if (bytes < 1024) return `${bytes} B`
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`
    }

    /**
     * Push one download through the browser, without touching the document.
     * @param {string} url - byte URL.
     * @param {string} name - suggested file name.
     * @returns {Promise<void>} resolves once the click was dispatched.
     */
    async function downloadFile(url, name) {
      const response = await fetch(url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const blob = await response.blob()
      const objectUrl = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = objectUrl
      anchor.download = name
      anchor.rel = 'noopener'
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000)
    }

    /**
     * The sidebar launcher icon.
     * @param {{ size?: number }} props - requested square edge.
     * @returns {import('react').ReactElement} the mark.
     */
    function DockerPanelIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': true, focusable: 'false',
      },
      h('rect', { x: 1.5, y: 5, width: 4, height: 3.6, rx: 0.8, fill: 'currentColor' }),
      h('rect', { x: 6, y: 5, width: 4, height: 3.6, rx: 0.8, fill: 'currentColor' }),
      h('rect', { x: 10.5, y: 5, width: 4, height: 3.6, rx: 0.8, fill: 'currentColor' }),
      h('rect', { x: 6, y: 1.2, width: 4, height: 3.4, rx: 0.8, fill: 'currentColor', opacity: 0.65 }),
      h('path', { d: 'M2 11h12v1.6A1.4 1.4 0 0 1 12.6 14H3.4A1.4 1.4 0 0 1 2 12.6z', fill: 'currentColor', opacity: 0.35 }))
    }

    /**
     * One lazily loaded directory node.
     * @param {object} props - node props.
     * @returns {import('react').ReactElement} the node and, when open, its children.
     */
    function TreeNode({ entry, depth, source, t, selectedPath, onOpen, refreshToken }) {
      const [open, setOpen] = useState(depth === 0)
      const [children, setChildren] = useState(null)
      const [loading, setLoading] = useState(false)
      const [failure, setFailure] = useState(null)
      const [attempt, setAttempt] = useState(0)

      // A refresh asks every open directory to re-read, without collapsing the
      // folder the user expanded.
      useEffect(() => {
        setChildren(null)
        setFailure(null)
      }, [refreshToken])

      useEffect(() => {
        // One request per open directory: children (success) or failure (error)
        // ends the attempt until a refresh or an explicit retry clears them.
        if (!open || entry.type !== 'dir' || children !== null || failure !== null) return undefined
        let live = true
        setLoading(true)
        source.list(entry.path)
          .then((listing) => { if (live) setChildren(listing.entries) })
          .catch((error) => { if (live) setFailure(errorCopy(t, error, 'loadFailed')) })
          .finally(() => { if (live) setLoading(false) })
        return () => { live = false }
      }, [open, entry.path, entry.type, source, children, failure, attempt, refreshToken, t])

      const isDir = entry.type === 'dir'
      const caret = isDir ? (open ? '▾' : '▸') : ''
      const glyph = isDir ? '▣' : entry.type === 'symlink' ? '↗' : '·'

      const toggle = () => {
        if (!isDir) {
          onOpen(entry)
          return
        }
        setOpen(!open)
      }

      const row = h('div', {
        className: `dw-node${selectedPath === entry.path ? ' dw-selected' : ''}`,
        style: { paddingLeft: `${6 + depth * 13}px` },
        role: 'treeitem',
        tabIndex: 0,
        'aria-level': depth + 1,
        'aria-expanded': isDir ? open : undefined,
        'aria-selected': isDir ? undefined : selectedPath === entry.path,
        onClick: toggle,
        onKeyDown: (event) => {
          const forward = event.key === 'Enter' || event.key === ' '
          const expand = event.key === 'ArrowRight' && isDir && !open
          const collapse = event.key === 'ArrowLeft' && isDir && open
          if (!forward && !expand && !collapse) return
          event.preventDefault()
          if (expand) setOpen(true)
          else if (collapse) setOpen(false)
          else toggle()
        },
      },
      h('span', { className: 'dw-caret' }, caret),
      h('span', { className: 'dw-glyph' }, glyph),
      h('span', { className: 'dw-node-name', title: entry.path }, entry.name),
      entry.type === 'file' && entry.size > 0 ? h('span', { className: 'dw-node-meta' }, humanSize(entry.size)) : null)

      if (!isDir || !open) return row

      const indent = { paddingLeft: `${19 + depth * 13}px` }
      let body
      if (loading) {
        body = h('div', { className: 'dw-node-note', style: indent }, t('loading'))
      } else if (failure !== null) {
        body = h('div', { className: 'dw-node-error', style: indent, title: failure.detail },
          h('span', null, failure.text),
          h('button', {
            className: 'dw-btn dw-quiet',
            type: 'button',
            onClick: (event) => {
              event.stopPropagation()
              setChildren(null)
              setFailure(null)
              setAttempt(attempt + 1)
            },
          }, t('retry')))
      } else if ((children ?? []).length === 0) {
        body = h('div', { className: 'dw-node-note', style: indent }, t('dirEmpty'))
      } else {
        body = h('div', { role: 'group' }, (children ?? []).map((child) => h(TreeNode, {
          key: child.path,
          entry: child,
          depth: depth + 1,
          source,
          t,
          selectedPath,
          onOpen,
          refreshToken,
        })))
      }

      return h(React.Fragment, null, row, body)
    }

    /**
     * The preview pane for one selected file.
     * @param {object} props - preview props.
     * @returns {import('react').ReactElement} the pane.
     */
    function Preview({ workspaceId, rootPath, entry, t, refreshToken }) {
      const [state, setState] = useState({ status: 'loading' })
      const [saving, setSaving] = useState(false)
      const [saveError, setSaveError] = useState(null)
      const [saved, setSaved] = useState(false)
      const [imageFailed, setImageFailed] = useState(false)

      useEffect(() => {
        if (!entry) return undefined
        let live = true
        setState({ status: 'loading' })
        setImageFailed(false)
        setSaved(false)
        const extension = extOf(entry.path)

        if (IMAGE_EXT.has(extension)) {
          setState({ status: 'image', url: rawUrl({ workspaceId, path: entry.path }) })
          return () => { live = false }
        }
        if (extension !== '' && !TEXT_EXT.has(extension)) {
          setState({ status: 'binary' })
          return () => { live = false }
        }
        call('readText', { workspaceId, path: entry.path, maxBytes: 1024 * 1024 })
          .then((value) => {
            if (!live) return
            if (value.binary) setState({ status: 'binary' })
            else setState({ status: 'text', text: value.text })
          })
          .catch((error) => { if (live) setState({ status: 'error', error: errorCopy(t, error, 'readFailed') }) })
        return () => { live = false }
      }, [workspaceId, entry, t, refreshToken])

      const save = useCallback(async () => {
        if (!entry) return
        setSaving(true)
        setSaveError(null)
        setSaved(false)
        try {
          await downloadFile(rawUrl({ workspaceId, path: entry.path }, true), entry.name)
          setSaved(true)
        } catch (error) {
          setSaveError(errorCopy(t, error, 'downloadFailed'))
        } finally {
          setSaving(false)
        }
      }, [workspaceId, entry, t])

      if (!entry) return h('div', { className: 'dw-note' }, t('noSelection'))

      const directory = entry.path.slice(0, entry.path.lastIndexOf('/')) || '/'

      let body
      if (state.status === 'loading') body = h('div', { className: 'dw-note' }, t('loading'))
      else if (state.status === 'text') body = h('pre', { className: 'dw-pre' }, state.text)
      else if (state.status === 'image') {
        body = imageFailed
          ? h('div', { className: 'dw-note' }, t('binary'))
          : h('div', { className: 'dw-pv-body' }, h('img', {
            className: 'dw-img',
            src: state.url,
            alt: entry.name,
            onError: () => setImageFailed(true),
          }))
      } else if (state.status === 'binary') body = h('div', { className: 'dw-note' }, t('binary'))
      else body = h('div', { className: 'dw-error', title: state.error.detail }, state.error.text)

      return h(React.Fragment, null,
        h('div', { className: 'dw-crumb', title: `${rootPath ?? ''}${entry.path}` },
          h('span', null, entry.path)),
        h('div', { className: 'dw-pv-head' },
          h('span', { className: 'dw-pv-name', title: directory }, entry.name),
          entry.size > 0 ? h('span', { className: 'dw-badge' }, humanSize(entry.size)) : null,
          h('span', { className: 'dw-spacer' }),
          h('button', {
            className: 'dw-btn',
            type: 'button',
            disabled: saving,
            onClick: save,
            title: entry.path,
          }, saving ? t('downloading') : t('download'))),
        saveError === null ? null : h('div', { className: 'dw-error', title: saveError.detail }, saveError.text),
        saved ? h('div', { className: 'dw-toast', role: 'status' }, t('downloadStarted')) : null,
        h('div', { className: 'dw-pv-body dw-scroll' }, body))
    }

    /**
     * The add-workspace form: context, container, folder, title.
     * @param {object} props - form props.
     * @returns {import('react').ReactElement} the form.
     */
    function AddWorkspaceForm({ contexts, t, onCancel, onCreated }) {
      const [context, setContext] = useState(contexts[0]?.name ?? '')
      const [all, setAll] = useState(false)
      const [containers, setContainers] = useState([])
      const [container, setContainer] = useState('')
      const [path, setPath] = useState('/')
      const [entries, setEntries] = useState([])
      const [title, setTitle] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const [loadingContainers, setLoadingContainers] = useState(false)
      const [slow, setSlow] = useState(false)

      useEffect(() => {
        if (context === '') return undefined
        let live = true
        setLoadingContainers(true)
        setSlow(false)
        setError(null)
        // Clear the previous context's list first: a failure must never leave
        // another context's containers selectable.
        setContainers([])
        setContainer('')
        setEntries([])
        const slowTimer = setTimeout(() => { if (live) setSlow(true) }, 4000)
        call('containers', { context, all })
          .then((value) => {
            if (!live) return
            setContainers(value.containers)
            setContainer((current) => (value.containers.some((item) => item.name === current) ? current : value.containers[0]?.name ?? ''))
          })
          .catch((problem) => { if (live) setError(errorCopy(t, problem, 'loadFailed')) })
          .finally(() => {
            clearTimeout(slowTimer)
            if (!live) return
            setLoadingContainers(false)
            setSlow(false)
          })
        return () => {
          live = false
          clearTimeout(slowTimer)
        }
      }, [context, all])

      // Typing a path is one request per pause, not one per keystroke: over a
      // remote context every listing is an `ssh` round trip.
      useEffect(() => {
        if (context === '' || container === '') return undefined
        let live = true
        const controller = new AbortController()
        const timer = setTimeout(() => {
          call('listDir', { context, container, path }, controller.signal)
            .then((value) => { if (live) { setEntries(value.entries); setError(null) } })
            .catch((problem) => {
              if (!live || problem?.name === 'AbortError') return
              setEntries([])
              setError(errorCopy(t, problem, 'loadFailed'))
            })
        }, 300)
        return () => {
          live = false
          clearTimeout(timer)
          controller.abort()
        }
      }, [context, container, path, t])

      const submit = useCallback(async () => {
        setBusy(true)
        setError(null)
        try {
          const created = await call('addWorkspace', { context, container, path, title })
          onCreated(created)
        } catch (problem) {
          setError(errorCopy(t, problem, 'addFailed'))
        } finally {
          setBusy(false)
        }
      }, [context, container, path, title, onCreated, t])

      const parentOf = (value) => {
        if (value === '/' || value === '') return '/'
        const cut = value.slice(0, value.lastIndexOf('/'))
        return cut === '' ? '/' : cut
      }

      const dirs = entries.filter((entry) => entry.type === 'dir')

      return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 } },
        h('div', { className: 'dw-left-scroll dw-scroll', style: { padding: '12px' } },
          h('div', { className: 'dw-field' },
            h('label', { htmlFor: 'dw-ctx' }, t('context')),
            h('select', {
              id: 'dw-ctx',
              value: context,
              onChange: (event) => { setContext(event.target.value); setPath('/'); setTitle('') },
            }, contexts.length === 0
              ? h('option', { value: '' }, t('noContexts'))
              : contexts.map((item) => h('option', { key: item.name, value: item.name }, `${item.name}${item.current ? ' ★' : ''}`)))),
          h('label', { className: 'dw-check' },
            h('input', { type: 'checkbox', checked: all, onChange: (event) => setAll(event.target.checked) }),
            t('showStopped')),
          h('div', { className: 'dw-field' },
            h('label', { htmlFor: 'dw-ctr' }, t('container')),
            h('select', {
              id: 'dw-ctr',
              value: container,
              onChange: (event) => { setContainer(event.target.value); setPath('/') },
              disabled: loadingContainers || containers.length === 0,
            }, containers.length === 0
              ? h('option', { value: '' }, loadingContainers ? t('loading') : t('noContainers'))
              : containers.map((item) => h('option', { key: item.id, value: item.name }, `${item.name} — ${item.image}`)))),
          loadingContainers && slow
            ? h('div', { className: 'dw-node-note', style: { paddingBottom: '10px' }, role: 'status' }, t('slowHint'))
            : null,
          h('div', { className: 'dw-field' },
            h('label', { htmlFor: 'dw-path' }, t('containerPath')),
            h('input', {
              id: 'dw-path',
              value: path,
              spellCheck: false,
              onChange: (event) => setPath(event.target.value),
              onKeyDown: (event) => { if (event.key === 'Enter') event.currentTarget.blur() },
            })),
          h('div', { className: 'dw-actions', style: { paddingBottom: '10px' } },
            h('button', { className: 'dw-btn dw-quiet', type: 'button', onClick: () => setPath(parentOf(path)) }, t('up'))),
          dirs.length === 0
            ? null
            : h('div', { className: 'dw-field' },
              h('label', null, t('folder')),
              h('div', {
                className: 'dw-scroll',
                style: {
                  maxHeight: '190px', overflow: 'auto', border: '0.5px solid var(--dsw-alias-border-l4)',
                  borderRadius: '7px', padding: '4px',
                },
              }, dirs.map((entry) => h('div', {
                key: entry.path,
                className: 'dw-node',
                role: 'button',
                tabIndex: 0,
                onClick: () => setPath(entry.path),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  setPath(entry.path)
                },
              }, h('span', { className: 'dw-glyph' }, '▣'), h('span', { className: 'dw-node-name' }, entry.name))))),
          h('div', { className: 'dw-field' },
            h('label', { htmlFor: 'dw-title' }, t('titleField')),
            h('input', {
              id: 'dw-title',
              value: title,
              placeholder: `${container}:${path}`,
              onChange: (event) => setTitle(event.target.value),
            })),
          h('div', { className: 'dw-actions' },
            h('button', { className: 'dw-btn dw-primary', type: 'button', disabled: busy || container === '', onClick: submit },
              busy ? t('creating') : t('create')),
            h('button', { className: 'dw-btn', type: 'button', onClick: onCancel }, t('cancel')))),
        error === null ? null : h('div', { className: 'dw-error', title: error.detail, role: 'alert' }, error.text))
    }

    /**
     * The add-workspace dialog: a centered overlay around the add form, so the
     * picker gets the width its context/container/folder fields need instead of
     * being squeezed into the workspace column.
     * @param {object} props - dialog props.
     * @returns {import('react').ReactElement} the dialog.
     */
    function AddWorkspaceDialog({ contexts, t, onCancel, onCreated, onManage }) {
      return h('div', {
        className: 'dw-overlay',
        tabIndex: -1,
        onMouseDown: (event) => { if (event.target === event.currentTarget) onCancel() },
        onKeyDown: (event) => { if (event.key === 'Escape') onCancel() },
      },
      h('div', {
        className: 'dw-dialog',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'dw-add-title',
        onMouseDown: (event) => event.stopPropagation(),
      },
      h('div', { className: 'dw-dialog-head' },
        h('div', null,
          h('div', { className: 'dw-dialog-title', id: 'dw-add-title' }, t('add')),
          h('div', { className: 'dw-dialog-sub' }, t('addSubtitle'))),
        h('span', { className: 'dw-spacer' }),
        onManage === undefined ? null : h('button', {
          className: 'dw-btn dw-quiet',
          type: 'button',
          onClick: onManage,
        }, t('manage')),
        h('button', {
          className: 'dw-btn dw-quiet',
          type: 'button',
          onClick: onCancel,
          'aria-label': t('cancel'),
        }, '×')),
      h('div', { className: 'dw-dialog-body dw-scroll' },
        h(AddWorkspaceForm, { contexts, t, onCancel, onCreated }))))
    }

    /**
     * The frame-wide add surface.
     *
     * It lives on the host's `shell.overlay` seat rather than inside the panel, so
     * a click always shows something: the dialog does not depend on the main panel
     * being open, on the layout service resolving, or on the panel's own state.
     * The same element carries the stylesheet, so the sidebar action is styled
     * even while the panel is closed.
     * @param {object} props - overlay props.
     * @returns {import('react').ReactElement} the overlay entry.
     */
    function DockerAddOverlay({ t, addRequest, openPanel }) {
      const [open, setOpen] = useState(false)
      const [contexts, setContexts] = useState(null)
      const [error, setError] = useState(null)
      const [notice, setNotice] = useState(null)

      useEffect(() => {
        if (notice === null) return undefined
        const timer = setTimeout(() => setNotice(null), 6000)
        return () => clearTimeout(timer)
      }, [notice])

      useEffect(() => {
        const consume = () => {
          if (!addRequest.take()) return
          setContexts(null)
          setError(null)
          setOpen(true)
        }
        consume()
        return addRequest.subscribe(consume)
      }, [addRequest])

      useEffect(() => {
        if (!open || contexts !== null) return undefined
        let live = true
        call('contexts')
          .then((value) => { if (live) setContexts(value.contexts ?? []) })
          .catch((problem) => {
            if (!live) return
            setContexts([])
            setError(errorCopy(t, problem, 'loadFailed'))
          })
        return () => { live = false }
      }, [open, contexts, t])

      return h(React.Fragment, null,
        h('style', null, CSS),
        open
          ? (contexts === null
            ? h('div', { className: 'dw-overlay' },
              h('div', { className: 'dw-dialog', role: 'dialog', 'aria-modal': 'true' },
                h('div', { className: 'dw-dialog-head' },
                  h('div', { className: 'dw-dialog-title' }, t('add')),
                  h('span', { className: 'dw-spacer' }),
                  h('button', {
                    className: 'dw-btn dw-quiet',
                    type: 'button',
                    'aria-label': t('cancel'),
                    onClick: () => setOpen(false),
                  }, '×')),
                h('div', { className: 'dw-note' }, t('loading'))))
            : h(AddWorkspaceDialog, {
              contexts,
              t,
              onCancel: () => setOpen(false),
              onCreated: (result) => {
                setOpen(false)
                const title = result?.workspace?.title ?? ''
                setNotice({
                  text: result?.created === false ? t('alreadyAdded') : t('added'),
                  title,
                  missing: result?.harness === undefined,
                })
                addRequest.notify()
              },
              onManage: openPanel,
            }))
          : null,
        notice === null
          ? null
          : h('div', { className: 'dw-floating-note', role: 'status' },
            h('span', null, `${notice.text}${notice.title === '' ? '' : `: ${notice.title}`}`),
            notice.missing ? h('span', { className: 'dw-floating-warn' }, t('noHarnessEntry')) : null),
        error === null ? null : h('div', { className: 'dw-error' }, error.text))
    }

    /**
     * One workspace row, with its inline remove confirmation.
     * @param {object} props - row props.
     * @returns {import('react').ReactElement} the row.
     */
    function WorkspaceRow({ workspace, active, confirming, t, onSelect, onAskRemove, onCancelRemove, onRemove }) {
      return h('div', {
        className: `dw-ws${active ? ' dw-active' : ''}`,
        // A group rather than a button: the row also contains a real remove
        // button, and nested interactive content inside role="button" is
        // pruned from the accessibility tree.
        role: 'group',
        tabIndex: 0,
        'aria-label': workspace.title,
        onClick: onSelect,
        onKeyDown: (event) => {
          if (event.target !== event.currentTarget) return
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          onSelect()
        },
      },
      h('div', { className: 'dw-ws-name' },
        h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, workspace.title),
        h('button', {
          className: 'dw-ws-remove',
          type: 'button',
          'aria-label': `${t('remove')}: ${workspace.title}`,
          title: t('remove'),
          onClick: (event) => { event.stopPropagation(); onAskRemove() },
          onKeyDown: (event) => { event.stopPropagation() },
        }, '×')),
      h('div', { className: 'dw-ws-path' }, `${workspace.container}:${workspace.path}`),
      confirming
        ? h('div', { className: 'dw-confirm' },
          h('span', null, t('removeConfirm')),
          h('div', { className: 'dw-actions' },
            h('button', {
              className: 'dw-btn',
              type: 'button',
              onClick: (event) => { event.stopPropagation(); onRemove() },
            }, t('remove')),
            h('button', {
              className: 'dw-btn dw-quiet',
              type: 'button',
              onClick: (event) => { event.stopPropagation(); onCancelRemove() },
            }, t('cancel'))))
        : null)
    }

    /** Session → Docker workspace, remembered for the synchronous address claim. */
    const sessionWorkspaces = new Map()

    /**
     * Build a container-file address: `dsh-resource://docker-workspace/<sid>/<path>`.
     *
     * The path is encoded as one segment, exactly as the reference implementation
     * encodes its own scheme, so a container path containing `/` round-trips
     * without ambiguity.
     * @param {string} sessionId - owning session.
     * @param {string} path - absolute container path.
     * @returns {string} the address.
     */
    function addressOf(sessionId, path) {
      return `${FILE_SCHEME}${encodeURIComponent(sessionId)}/${encodeURIComponent(String(path))}`
    }

    /**
     * Read a container-file address back into its session and path.
     * @param {string} address - candidate address.
     * @returns {{ sessionId: string, path: string } | undefined} the parts.
     */
    function parseAddress(address) {
      if (typeof address !== 'string' || !address.startsWith(FILE_SCHEME)) return undefined
      const bare = address.slice(FILE_SCHEME.length).split('?')[0].split('#')[0]
      const slash = bare.indexOf('/')
      if (slash <= 0) return undefined
      try {
        const sessionId = decodeURIComponent(bare.slice(0, slash))
        const path = decodeURIComponent(bare.slice(slash + 1))
        if (sessionId === '' || path === '') return undefined
        return { sessionId, path: path.startsWith('/') ? path : `/${path}` }
      } catch {
        return undefined
      }
    }

    /**
     * Whether this plugin should open the given address. A private scheme needs no
     * veto in principle; keeping one means a malformed or unknown-session address
     * never opens an empty tab.
     * @param {string} address - candidate address.
     * @returns {boolean} true when this plugin owns the file.
     */
    function claimsAddress(address) {
      const parsed = parseAddress(address)
      if (parsed === undefined) return false
      return (sessionWorkspaces.get(parsed.sessionId) ?? null) !== null
    }

    /**
     * Tree data source over one Docker workspace.
     * @param {string} workspaceId - plugin workspace id.
     * @returns {{ list: (path: string) => Promise<{ entries: Array<Record<string, unknown>>, truncated: boolean }> }} the source.
     */
    function makeDockerSource(workspaceId) {
      return {
        async list(path) {
          return call('listDir', { workspaceId, path })
        },
      }
    }

    /**
     * The file tree of a Docker-workspace session.
     *
     * This is the reference implementation's shape: a tab type of the plugin's own
     * (`docker-workspace/explorer`) whose title matches the host's file browser, so
     * it reads as the same control without hijacking the built-in `files` kind.
     * @param {object} props - session-scoped slot props.
     * @returns {import('react').ReactElement} the tab body.
     */
    function FilesBody({ sessionId, t, openResource }) {
      const [state, setState] = useState({ status: 'loading' })
      const [refreshToken, setRefreshToken] = useState(0)

      useEffect(() => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setState({ status: 'no-session' })
          return undefined
        }
        let live = true
        setState({ status: 'loading' })
        call('workspaceForSession', { sessionId })
          .then((value) => {
            if (!live) return
            const workspace = value?.workspace ?? null
            // Remembered for the (synchronous) address claim of the preview tab.
            sessionWorkspaces.set(sessionId, workspace)
            report('info', 'files body resolved the session', {
              sessionId,
              docker: workspace !== null,
              container: workspace?.container,
              path: workspace?.path,
              cwd: value?.cwd,
            })
            setState(workspace === null ? { status: 'local' } : { status: 'docker', workspace })
          })
          .catch((problem) => {
            if (!live) return
            report('error', 'files body could not resolve the session', {
              sessionId,
              message: problem instanceof Error ? problem.message : String(problem),
            })
            setState({ status: 'error', error: errorCopy(t, problem, 'loadFailed') })
          })
        return () => { live = false }
      }, [sessionId, t])

      if (state.status === 'loading') return h('div', { className: 'dw-note' }, t('loading'))
      if (state.status === 'error') return h('div', { className: 'dw-error', title: state.error.detail }, state.error.text)
      if (state.status === 'no-session') return h('div', { className: 'dw-empty' }, h('div', null, t('tabNoWorkspace')))

      const docker = state.status === 'docker'
      const workspace = docker ? state.workspace : null

      if (!docker) {
        return h('div', { className: 'dw-empty' },
          h('div', null, t('tabNoWorkspace')),
          h('div', { style: { marginTop: '6px' } }, t('tabNoWorkspaceHint')))
      }

      const source = makeDockerSource(workspace.id)
      const rootPath = workspace.path
      const label = `${workspace.container}:${workspace.path}`

      return h('div', { className: 'dw-tab' },
        h('div', { className: 'dw-crumb', title: label },
          h('span', { className: 'dw-ws-path', style: { color: 'inherit' } }, label),
          h('span', { className: 'dw-spacer' }),
          h('button', {
            className: 'dw-btn dw-quiet',
            type: 'button',
            onClick: () => setRefreshToken((value) => value + 1),
          }, t('refresh'))),
        h('div', { className: 'dw-tab-body' },
          h('div', {
            className: 'dw-tree dw-scroll',
            style: { width: '100%', borderRight: 'none' },
            role: 'tree',
            'aria-label': t('tree'),
          },
            h(TreeNode, {
              key: `${sessionId}:${workspace.id}:${refreshToken}`,
              entry: { name: label, path: rootPath, type: 'dir', size: 0 },
              depth: 0,
              source,
              t,
              selectedPath: null,
              onOpen: (entry) => openResource(addressOf(sessionId, entry.path)),
              refreshToken,
            }))))
    }

    /**
     * The file-preview tab: one file, full width, opened as its own right-sidebar
     * tab (the host's preview tab reads `ctx.fs`, so container files need their own
     * body in the same place).
     * @param {object} props - session-scoped slot props.
     * @returns {import('react').ReactElement} the tab body.
     */
    function FileTabBody({ t, useTabInfo }) {
      const [state, setState] = useState({ status: 'loading' })
      // Bumped by the Refresh control: the container may have changed since the tab
      // opened (the agent writes files), so re-read instead of showing stale bytes.
      const [refreshToken, setRefreshToken] = useState(0)
      const tab = typeof useTabInfo === 'function' ? useTabInfo().tab : undefined
      const address = tab?.contentId ?? tab?.address
      const parsed = parseAddress(address)

      useEffect(() => {
        if (parsed === undefined) {
          setState({ status: 'unsupported' })
          return undefined
        }
        let live = true
        setState({ status: 'loading' })
        call('workspaceForSession', { sessionId: parsed.sessionId })
          .then(async (value) => {
            const workspace = value?.workspace ?? null
            if (workspace === null) {
              if (live) setState({ status: 'unsupported' })
              return
            }
            const info = await call('stat', { workspaceId: workspace.id, path: parsed.path })
            if (!live) return
            if (info.type === 'dir') {
              setState({ status: 'unsupported' })
              return
            }
            if (/\.(png|jpe?g|gif|webp|bmp|ico|svg)$/i.test(parsed.path)) {
              setState({ status: 'image', workspaceId: workspace.id, path: parsed.path })
              return
            }
            const file = await call('readText', { workspaceId: workspace.id, path: parsed.path, maxBytes: 2 * 1024 * 1024 })
            if (!live) return
            setState(file.binary
              ? { status: 'binary', workspaceId: workspace.id, path: parsed.path }
              : { status: 'text', text: file.text, workspaceId: workspace.id, path: parsed.path })
          })
          .catch((problem) => {
            if (!live) return
            setState({ status: 'error', error: errorCopy(t, problem, 'readFailed') })
          })
        return () => { live = false }
      }, [address, t, refreshToken])

      if (parsed === undefined) return h('div', { className: 'dw-note' }, t('notAContainerFile'))
      const name = parsed.path.slice(parsed.path.lastIndexOf('/') + 1)

      let body
      if (state.status === 'loading') body = h('div', { className: 'dw-note' }, t('loading'))
      else if (state.status === 'unsupported') body = h('div', { className: 'dw-note' }, t('notAContainerFile'))
      else if (state.status === 'error') body = h('div', { className: 'dw-error', title: state.error.detail }, state.error.text)
      else if (state.status === 'binary') body = h('div', { className: 'dw-note' }, t('binary'))
      else if (state.status === 'image') {
        body = h('img', {
          className: 'dw-img',
          src: rawUrl({ workspaceId: state.workspaceId, path: state.path }),
          alt: name,
        })
      } else body = h('pre', { className: 'dw-pre' }, state.text)

      const canDownload = state.workspaceId !== undefined
      return h('div', { className: 'dw-tab' },
        h('div', { className: 'dw-pv-head' },
          h('span', { className: 'dw-pv-name', title: parsed.path }, name),
          h('span', { className: 'dw-spacer' }),
          h('button', {
            className: 'dw-btn dw-quiet',
            type: 'button',
            title: t('refreshFile'),
            'aria-label': t('refreshFile'),
            disabled: state.status === 'loading',
            onClick: () => setRefreshToken((value) => value + 1),
          }, t('refresh')),
          canDownload
            ? h('button', {
              className: 'dw-btn',
              type: 'button',
              onClick: () => {
                void downloadFile(rawUrl({ workspaceId: state.workspaceId, path: state.path }, true), name)
                  .catch(() => {})
              },
            }, t('download'))
            : null),
        h('div', { className: 'dw-pv-body dw-scroll' }, body))
    }

    /**
     * Mirror the add entry into the Workspaces section header.
     *
     * The shell exposes exactly one seat to a third-party client plugin
     * (`sidebar.footer.action`): the "add workspace" control in the Workspaces
     * section header is host-private markup, so a plugin cannot register there.
     * The reference plugin solves this by mounting a plain DOM node beside the
     * shipped control — copying its `className` so size, radius and hover are the
     * shipped ones — and keeping it in place with observers, falling back to the
     * footer action whenever the seat is absent. This is the same mechanism.
     *
     * Deviations from the reference: the reference draws the button through the
     * host Tooltip primitive (it ships a bundled React tree for that); this module
     * is a classic script and cannot import the primitive, so the button carries a
     * native `title` instead and draws a letter glyph.
     * @param {{ label: () => string, open: () => void, onSeat: (present: boolean) => void }} options - entry facts and seat notification.
     * @returns {{ attach: (node: HTMLElement | null) => void, dispose: () => void }} the controller.
     */
    function createHeaderAddEntry(options) {
      // Nothing here may touch `document` before a node arrives: the module also
      // loads where there is no DOM (the contract test), and the reference guards
      // the same way.
      let slot = null
      let home = null
      let observer = null
      let bodyObserver = null
      let observed = null
      let present = false
      let queued = false

      const seat = (value) => {
        if (present === value) return
        present = value
        options.onSeat(value)
      }

      /**
       * The header's action strip and its last button (the shipped add control),
       * found by walking up from the element this plugin owns.
       * @returns {{ actions: Element, add: HTMLButtonElement } | null} the seat.
       */
      const find = () => {
        let node = home?.parentElement ?? null
        while (node !== null && node !== document.body) {
          const header = node.querySelector('[class*="_sectionHeader"]')
          if (header !== null) {
            const actions = header.querySelector('[class*="_headerActions"]')
            if (actions === null) return null
            const buttons = [...actions.querySelectorAll('button')].filter((button) => !button.classList.contains('dw-header-entry'))
            const add = buttons[buttons.length - 1]
            return add === undefined ? null : { actions, add }
          }
          node = node.parentElement
        }
        return null
      }

      const draw = (className, label) => {
        const button = slot.firstElementChild
        if (button !== null) {
          button.className = `${className} dw-header-entry`
          button.title = label
          button.setAttribute('aria-label', label)
          return
        }
        const node = document.createElement('button')
        node.type = 'button'
        node.className = `${className} dw-header-entry`
        node.title = label
        node.setAttribute('aria-label', label)
        const glyph = document.createElement('span')
        glyph.textContent = 'D'
        glyph.style.cssText = 'font-size:12px;font-weight:600;line-height:1'
        node.appendChild(glyph)
        node.addEventListener('click', (event) => {
          event.preventDefault()
          event.stopPropagation()
          options.open()
        })
        slot.appendChild(node)
      }

      const ensure = () => {
        const found = find()
        if (found === null) {
          if (slot.parentElement !== null) slot.remove()
          seat(false)
          if (observer !== null) {
            observer.disconnect()
            observer = null
            observed = null
          }
          return
        }
        if (slot.parentElement !== found.actions) found.actions.appendChild(slot)
        draw(found.add.className, options.label())
        if (observed !== found.actions && observer !== null) {
          // React re-renders the strip whenever the search state or the list
          // changes, and that drops unknown children with it.
          observer.disconnect()
          observed = found.actions
          observer.observe(observed, { childList: true })
        }
        seat(true)
      }

      const schedule = () => {
        if (queued) return
        queued = true
        queueMicrotask(() => {
          queued = false
          ensure()
        })
      }

      return {
        attach(node) {
          home = node
          const Observer = typeof window === 'undefined' ? undefined : window.MutationObserver
          if (Observer === undefined || node === null) return
          if (slot === null) {
            slot = document.createElement('span')
            slot.className = 'dw-header-slot'
          }
          if (observer === null) {
            observer = new Observer(() => ensure())
            if (observed !== null) observer.observe(observed, { childList: true })
          }
          if (bodyObserver === null) {
            // The seat can appear late (the region renders after the footer slot)
            // and can come back later, which no observer on a missing strip sees.
            bodyObserver = new Observer(schedule)
            bodyObserver.observe(document.body, { childList: true, subtree: true })
          }
          ensure()
        },
        dispose() {
          if (bodyObserver !== null) bodyObserver.disconnect()
          if (observer !== null) observer.disconnect()
          bodyObserver = null
          observer = null
          observed = null
          if (slot !== null) slot.remove()
          slot = null
          home = null
        },
      }
    }

    /**
     * The sidebar entry point: an add action that joins the Workspaces section
     * header.
     *
     * The shell offers a plugin exactly one seat (`sidebar.footer.action`), so the
     * header entry is mirrored: the component owns a DOM node appended beside the
     * shipped add control and keeps it there with observers. When that seat is not
     * found (rail sidebar, a release that renames the markup, no observer) the
     * footer button stays visible and is the entry.
     * @param {{ t: (key: string) => string, onOpen: () => void }} props - action props.
     * @returns {import('react').ReactElement | null} the footer action, hidden once mirrored.
     */
    function AddWorkspaceAction({ t, wide, onOpen }) {
      const [seated, setSeated] = useState(false)
      const homeRef = useRef(null)
      const controllerRef = useRef(null)
      const openRef = useRef(onOpen)
      openRef.current = onOpen

      useEffect(() => {
        const controller = createHeaderAddEntry({
          label: () => t('addEntry'),
          open: () => openRef.current(),
          onSeat: (value) => {
            setSeated(value)
            report(value ? 'info' : 'warn', 'the Workspaces header entry is now mounted', { seated: value })
          },
        })
        controllerRef.current = controller
        if (homeRef.current !== null) controller.attach(homeRef.current)
        return () => {
          controller.dispose()
          controllerRef.current = null
        }
      }, [t])

      const anchor = useCallback((node) => {
        homeRef.current = node
        if (node !== null) controllerRef.current?.attach(node)
      }, [])

      return h('button', {
        ref: anchor,
        className: 'dw-btn dw-quiet dw-footer-action',
        type: 'button',
        title: t('addEntry'),
        'aria-label': t('addEntry'),
        // Hidden while the header carries the entry, but kept in the DOM: it is the
        // node the mirror walks up from to find the section header.
        'aria-hidden': seated ? 'true' : undefined,
        style: seated ? { display: 'none' } : undefined,
        onClick: onOpen,
      },
      h(DockerPanelIcon, { size: 14 }),
      wide === false ? null : h('span', null, t('addEntry')))
    }

    /**
     * The panel body: workspace list, file tree and preview.
     * @param {object} props - panel props.
     * @returns {import('react').ReactElement} the page.
     */
    function DockerPage({ t, addRequest }) {
      const [phase, setPhase] = useState('loading')
      const [workspaces, setWorkspaces] = useState([])
      const [missing, setMissing] = useState([])
      const [diagnostics, setDiagnostics] = useState(null)
      const [selectedId, setSelectedId] = useState(null)
      const [selectedFile, setSelectedFile] = useState(null)
      const [error, setError] = useState(null)
      const [treeKey, setTreeKey] = useState(0)
      const [confirmId, setConfirmId] = useState(null)
      const firstSelection = useRef(true)

      const selected = useMemo(
        () => workspaces.find((item) => item.id === selectedId) ?? null,
        [workspaces, selectedId],
      )

      const loadStatus = useCallback(async (force = false) => {
        try {
          const value = await call('status', force ? { force: true } : {})
          setWorkspaces(value.workspaces ?? [])
          setMissing(value.missingProjectEntries ?? [])
          setDiagnostics(value.diagnostics ?? null)
          setError(value.contextsError ? { text: t('loadFailed'), detail: value.contextsError } : null)
          setPhase('ready')
          setSelectedId((current) => {
            if (current !== null && value.workspaces.some((item) => item.id === current)) return current
            return value.workspaces[0]?.id ?? null
          })
        } catch (problem) {
          setError(errorCopy(t, problem, 'loadFailed'))
          setPhase('ready')
        }
      }, [t])

      useEffect(() => {
        loadStatus()
      }, [loadStatus])

      // Adding is the frame-wide overlay's job; this panel only browses and
      // manages. The button asks the same overlay the sidebar action does.
      useEffect(() => {
        if (addRequest === undefined) return undefined
        return addRequest.subscribe(() => { void loadStatus(true) })
      }, [addRequest, loadStatus])

      useEffect(() => {
        if (firstSelection.current) {
          firstSelection.current = false
          return
        }
        setSelectedFile(null)
        setTreeKey((value) => value + 1)
      }, [selectedId])

      const remove = useCallback(async (id) => {
        try {
          await call('removeWorkspace', { workspaceId: id })
          setConfirmId(null)
          await loadStatus()
        } catch (problem) {
          setError(problem.message)
        }
      }, [loadStatus])

      const head = h('div', { className: 'dw-head' },
        h('div', null,
          h('h1', null, t('title')),
          h('p', null, t('subtitle'))),
        h('span', { className: 'dw-spacer' }),
        h('button', {
          className: 'dw-btn',
          type: 'button',
          onClick: () => { if (addRequest !== undefined) addRequest.request() },
        }, t('add')),
        h('button', {
          className: 'dw-btn dw-quiet',
          type: 'button',
          onClick: () => { setTreeKey((value) => value + 1); loadStatus(true) },
        }, t('refresh')))

      const list = workspaces.length === 0
        ? h('div', { className: 'dw-empty' },
          h('div', null, t('empty')),
          h('div', { style: { marginTop: '6px' } }, t('emptyHint')))
        : workspaces.map((workspace) => h(WorkspaceRow, {
          key: workspace.id,
          workspace,
          active: workspace.id === selectedId,
          confirming: confirmId === workspace.id,
          t,
          onSelect: () => { setSelectedId(workspace.id); setConfirmId(null) },
          onAskRemove: () => setConfirmId(workspace.id),
          onCancelRemove: () => setConfirmId(null),
          onRemove: () => remove(workspace.id),
        }))

      const detail = selected === null
        ? h('div', { className: 'dw-note', style: { flex: 1 } }, t('noSelection'))
        : h(React.Fragment, null,
          h('div', { className: 'dw-tree dw-scroll', role: 'tree', 'aria-label': t('tree'), 'aria-multiselectable': false },
            h(TreeNode, {
              key: selected.id,
              entry: { name: selected.title, path: selected.path, type: 'dir', size: 0 },
              depth: 0,
              source: makeDockerSource(selected.id),
              t,
              selectedPath: selectedFile?.path,
              onOpen: setSelectedFile,
              refreshToken: treeKey,
            })),
          h('div', { className: 'dw-preview' },
            h(Preview, {
              workspaceId: selected.id,
              rootPath: selected.path,
              entry: selectedFile,
              t,
              refreshToken: treeKey,
            })))

      const body = h('div', { className: 'dw-body' },
        h('div', { className: 'dw-left' },
          h('div', { className: 'dw-left-scroll dw-scroll' }, list)),
        h('div', { className: 'dw-right' }, detail))

      // A missing project entry is invisible in the sidebar, so say it here and
      // point at the log that explains why.
      const projectWarning = missing.length === 0
        ? null
        : h('details', { className: 'dw-warn' },
          h('summary', null, t('missingEntries').replace('{count}', String(missing.length))),
          h('div', { className: 'dw-warn-body' },
            h('div', null, missing.map((entry) => entry.title).join(' · ')),
            diagnostics?.file === undefined ? null : h('div', { className: 'dw-warn-path' }, diagnostics.file),
            (diagnostics?.tail ?? []).slice(-6).map((line, index) => h('div', {
              key: `${index}-${line.slice(0, 24)}`,
              className: 'dw-warn-line',
            }, line))))

      return h('div', { className: 'dw-root' },
        h('style', null, CSS),
        head,
        projectWarning,
        error === null ? null : h('div', { className: 'dw-error', title: error.detail }, error.text),
        phase === 'loading' ? h('div', { className: 'dw-note' }, t('loading')) : body)
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'docker-workspace: locale')
        const t = ctx.locale.bind(NS)

        const layout = ctx.get('layout')
        const addRequest = createAddRequest()

        // Opening the browsing panel is a convenience, never a precondition: the
        // add dialog lives on the frame-wide overlay, so a missing layout service
        // or an unregistered panel key cannot swallow the click.
        const openPanel = () => {
          try {
            if (layout !== undefined && typeof layout.selectPanel === 'function') {
              layout.selectPanel(PANEL_ID)
              return true
            }
          } catch (error) {
            console.warn('dsh-docker-workspace: cannot open the panel:', error)
          }
          return false
        }

        const unregisterMain = ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, () => h(DockerPage, { t, addRequest })))

        // The dialog itself: a frame-wide layer, always mounted, so one click
        // always shows the picker.
        const unregisterOverlay = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'docker-add-workspace',
          order: 40,
          locale: NS,
        }, () => h(DockerAddOverlay, { t, addRequest, openPanel })))

        // The add dialog: the entry action opens it. The action mirrors itself into
        // the Workspaces section header (see AddWorkspaceAction) and falls back to
        // the sidebar foot.
        const openAdd = () => {
          // Request first: opening the panel is best-effort and must not be able
          // to prevent the dialog.
          addRequest.request()
          openPanel()
        }

        const unregisterAction = ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: ADD_ACTION_ID,
          order: 40,
          locale: NS,
        }, (props) => h(AddWorkspaceAction, {
          t,
          wide: props?.wide !== false,
          onOpen: openAdd,
        })))

        const disposers = [unregisterMain, unregisterOverlay, unregisterAction]

        // The right sidebar is mounted asynchronously, so its services may not
        // exist yet when this plugin activates — reading them once with `get()`
        // silently registered nothing (the reported symptom: no tab, no header
        // button). `inject` waits for them and disposes these registrations when
        // they go away.
        const registerRightSidebar = (scope) => {
          const tabRegistry = scope.sidebarRightTabs
          const sidebarRight = scope.sidebarRight
          const openResource = (address) => {
            try {
              sidebarRight.openResource(address)
            } catch (error) {
              report('error', 'could not open the file tab', { address, message: error instanceof Error ? error.message : String(error) })
            }
          }
          const guard = (label, register) => {
            try {
              const dispose = register()
              if (typeof dispose === 'function') scope.effect(() => dispose, `dsh-docker-workspace: ${label}`)
              return true
            } catch (error) {
              report('error', `${label} was not registered`, { message: error instanceof Error ? error.message : String(error) })
              return false
            }
          }

          // The explorer tab: a type of our own whose title matches the host's file
          // browser, exactly like the reference implementation — no takeover of the
          // built-in `files` kind. Its `guide` entry is the entry point: the Start
          // panel renders one card per guide entry and opens that type as a page,
          // which is how the reference plugin puts "Workspace files" there too.
          const explorerType = guard('explorer tab type', () => tabRegistry.register({
            id: FILES_TAB_ID,
            kind: FILES_TAB_ID,
            priority: 'extension',
            title: () => t('workspaceFiles'),
            guide: [{
              id: FILES_TAB_ID,
              order: 55,
              title: () => t('workspaceFiles'),
              description: () => t('workspaceFilesHint'),
            }],
          }))
          guard('explorer body', () => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab',
            key: FILES_TAB_ID,
            locale: NS,
          }, (props) => h(FilesBody, {
            sessionId: props?.sessionId,
            t,
            openResource,
          }))))

          // One file, full width, in its own tab. The address scheme is private
          // (`dsh-resource://docker-workspace/…`), because the host's `file`
          // protocol has exactly one provider and its preview reads ctx.fs — the
          // same reason the reference plugin uses `dsh-resource://dsh-remote/…`.
          const fileType = guard('file tab type', () => tabRegistry.register({
            id: FILE_TAB_ID,
            kind: FILE_TAB_KIND,
            keepMounted: true,
            patterns: [`${FILE_SCHEME}**`],
            priority: 'extension',
            canOpen: claimsAddress,
            title: (address) => {
              const parsed = parseAddress(address)
              if (parsed === undefined) return t('workspaceFiles')
              return parsed.path.slice(parsed.path.lastIndexOf('/') + 1) || t('workspaceFiles')
            },
          }))
          guard('file tab body', () => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
            name: 'sidebar.right.pane.tab',
            key: FILE_TAB_ID,
            locale: NS,
          }, (props) => h(FileTabBody, { t, useTabInfo: props?.useTabInfo }))))

          report('info', 'right sidebar registrations', {
            explorerType,
            fileType,
            explorerId: FILES_TAB_ID,
            fileId: FILE_TAB_ID,
            scheme: FILE_SCHEME,
            guideEntry: `${FILES_TAB_ID}@55`,
          })
        }

        if (typeof ctx.inject === 'function') {
          ctx.inject(['sidebarRightTabs', 'sidebarRight'], registerRightSidebar)
        } else {
          // Older client runtimes: register only if the services already exist.
          registerRightSidebar(ctx)
        }

        return () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch {
              // A failed teardown must not stop the remaining disposers.
            }
          }
        }
      },
    }
  },
})

