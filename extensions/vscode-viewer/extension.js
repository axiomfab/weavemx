const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const VIEW_TYPE = 'weavemx.viewer';
const CMD_VIEW_RAW_MARKDOWN = 'weavemx.viewRawMarkdown';
const CMD_OPEN_VIEWER = 'weavemx.openViewer';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Checks whether a value is a non-null plain object.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Lazily resolves the VS Code Extension Host API so Node.js unit tests can import
 * and exercise `WeaveCustomEditorProvider` without an active Extension Host process.
 * @returns {typeof import('vscode')}
 */
function getHostVscode() {
  return require('vscode');
}

/**
 * Resolves the `sidecars/panel` directory from either a packaged `.vsix` layout
 * (`<extensionPath>/sidecars/panel`) or the monorepo layout (`<extensionPath>/../../sidecars/panel`).
 * @param {string} extensionPath
 * @returns {string}
 */
function resolvePanelAssetsRoot(extensionPath) {
  if (typeof extensionPath !== 'string' || !extensionPath.trim()) {
    throw new TypeError('CRITICAL: extensionPath must be a non-empty string');
  }
  const bundledRoot = path.join(extensionPath, 'sidecars', 'panel');
  if (fs.existsSync(path.join(bundledRoot, 'lib', 'pipeline.mjs'))) {
    return bundledRoot;
  }
  const monorepoRoot = path.resolve(extensionPath, '..', '..', 'sidecars', 'panel');
  if (fs.existsSync(path.join(monorepoRoot, 'lib', 'pipeline.mjs'))) {
    return monorepoRoot;
  }
  throw new Error(
    `CRITICAL: Could not locate sidecars/panel assets at '${bundledRoot}' or '${monorepoRoot}'`
  );
}

/**
 * Dynamically imports the ESM core WeaveMX panel modules directly in the Extension Host.
 * @param {string} extensionPath
 * @returns {Promise<{
 *   panelRoot: string,
 *   evaluatePipelineStages: Function,
 *   getAllShowDirs: Function,
 *   getActiveShowDir: Function,
 *   resolveEffectiveWorkspace: Function,
 *   detectWorktreeInfo: Function,
 *   readAllStagesAgents: Function,
 *   isPathWithinRoot: Function,
 *   resolveSafeMediaPath: Function,
 *   inferLookupRoots: Function
 * }>}
 */
async function loadPanelCoreModules(extensionPath) {
  const panelRoot = resolvePanelAssetsRoot(extensionPath);
  const srcRoot = path.resolve(panelRoot, '..', '..', 'src');

  const [pipelineMod, statusToolMod, inputVerifierMod, pathResolverMod] = await Promise.all([
    import(pathToFileURL(path.join(panelRoot, 'lib', 'pipeline.mjs')).href),
    import(pathToFileURL(path.join(panelRoot, 'lib', 'status_tool.mjs')).href),
    import(pathToFileURL(path.join(panelRoot, 'lib', 'input_verifier.mjs')).href),
    import(pathToFileURL(path.join(srcRoot, 'path_resolver.mjs')).href)
  ]);

  return {
    panelRoot,
    evaluatePipelineStages: pipelineMod.evaluatePipelineStages,
    getAllShowDirs: pipelineMod.getAllShowDirs,
    getActiveShowDir: pipelineMod.getActiveShowDir,
    getVerifiedWorktreeRoots: pipelineMod.getVerifiedWorktreeRoots,
    resolveEffectiveWorkspace: pipelineMod.resolveEffectiveWorkspace,
    detectWorktreeInfo: pipelineMod.detectWorktreeInfo,
    readAllStagesAgents: statusToolMod.readAllStagesAgents,
    isPathWithinRoot: inputVerifierMod.isPathWithinRoot,
    resolveSafeMediaPath: inputVerifierMod.resolveSafeMediaPath,
    inferLookupRoots: pathResolverMod.inferLookupRoots
  };
}

/**
 * Infers the active run `contextDir`, canonical `workspaceRoot`, and optional stage/card focus
 * from an opened `weave.md` path (master run, stage directory, worker sandbox, or worktree).
 * @param {string} documentFsPath
 * @param {string | null | undefined} vscodeWorkspaceRoot
 * @param {(dir: string) => { agentDir: string, contextDir: string | null, workspaceRoot: string | null }} inferLookupRootsFn
 * @returns {{
 *   contextDir: string,
 *   workspaceRoot: string,
 *   focusStageNum: number | null,
 *   focusCardId: string | null
 * }}
 */
function inferContextAndWorkspace(documentFsPath, vscodeWorkspaceRoot, inferLookupRootsFn) {
  if (typeof documentFsPath !== 'string' || !documentFsPath.trim()) {
    throw new TypeError('CRITICAL: documentFsPath must be a non-empty string');
  }
  if (typeof inferLookupRootsFn !== 'function') {
    throw new TypeError('CRITICAL: inferLookupRootsFn must be a function');
  }

  const absDocPath = path.resolve(documentFsPath);
  const docDir = path.dirname(absDocPath);
  const { contextDir: inferredContextDir, workspaceRoot: inferredWsRoot } = inferLookupRootsFn(docDir);

  let contextDir = inferredContextDir || docDir;
  const safeInferredWs = (inferredWsRoot && path.resolve(inferredWsRoot) !== path.parse(path.resolve(inferredWsRoot)).root)
    ? path.resolve(inferredWsRoot)
    : null;
  const homeRoot = path.resolve(os.homedir());

  let containingVsWs = null;
  if (vscodeWorkspaceRoot && typeof vscodeWorkspaceRoot === 'string') {
    const resolvedVs = path.resolve(vscodeWorkspaceRoot);
    if (resolvedVs !== path.parse(resolvedVs).root && resolvedVs !== homeRoot) {
      const normVs = process.platform === 'win32' ? resolvedVs.toLowerCase() : resolvedVs;
      const normDoc = process.platform === 'win32' ? absDocPath.toLowerCase() : absDocPath;
      if (normDoc === normVs || normDoc.startsWith(normVs + path.sep)) {
        containingVsWs = resolvedVs;
      }
    }
  }

  let workspaceRoot = (safeInferredWs && safeInferredWs !== homeRoot ? safeInferredWs : null)
    || containingVsWs
    || contextDir;

  // Promote worktree roots (`.solony/worktrees/<wt>`, `.worktrees/<wt>`, `.claude/worktrees/<wt>`, or `.git` gitfile)
  // to canonical parent workspace so getAllShowDirs lists both main and worktree runs
  if (safeInferredWs) {
    let promotedRoot = null;
    const normalizedWs = safeInferredWs.replace(/\\/g, '/');
    const wtMatch = normalizedWs.match(/^(.+)\/(?:\.solony\/worktrees|\.claude\/worktrees|\.worktrees|worktrees)\/[^/]+$/);
    if (wtMatch && wtMatch[1]) {
      promotedRoot = path.resolve(wtMatch[1]);
    } else {
      const dotGit = path.join(safeInferredWs, '.git');
      try {
        if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
          const gitFileText = fs.readFileSync(dotGit, 'utf8').trim();
          const m = gitFileText.match(/^gitdir:\s*(.+)$/im);
          if (m && m[1]) {
            const resolvedGitDir = path.resolve(safeInferredWs, m[1].trim()).replace(/\\/g, '/');
            const gitWtMatch = resolvedGitDir.match(/^(.+)\/\.git\/worktrees\/[^/]+$/);
            if (gitWtMatch && gitWtMatch[1] && fs.existsSync(gitWtMatch[1])) {
              promotedRoot = path.resolve(gitWtMatch[1]);
            }
          }
        }
      } catch {
        promotedRoot = null;
      }
    }

    if (promotedRoot && promotedRoot !== path.parse(promotedRoot).root && promotedRoot !== homeRoot) {
      workspaceRoot = promotedRoot;
    } else if (containingVsWs) {
      const normVs = process.platform === 'win32' ? containingVsWs.toLowerCase() : containingVsWs;
      const normInf = process.platform === 'win32' ? safeInferredWs.toLowerCase() : safeInferredWs;
      if (normInf === normVs || normInf.startsWith(normVs + path.sep)) {
        workspaceRoot = containingVsWs;
      }
    }
  }

  let focusStageNum = null;
  let focusCardId = null;

  const relFromContext = path.relative(contextDir, docDir).replace(/\\/g, '/');
  if (relFromContext && !relFromContext.startsWith('..')) {
    const parts = relFromContext.split('/').filter(Boolean);
    if (parts.length > 0) {
      const stageMatch = parts[0].match(/^stage[_-]?0*(\d+)(?:[_-]|$)/i);
      if (stageMatch) {
        focusStageNum = parseInt(stageMatch[1], 10);
        if (parts[1] === 'agents' && parts.length >= 3) {
          const agentSlug = parts.slice(2).join('_');
          focusCardId = `card_s${focusStageNum}_${agentSlug}`;
        }
      } else if (parts[0] === 'agents' && parts.length >= 2) {
        const agentSlug = parts.slice(1).join('_');
        focusCardId = `card_${agentSlug}`;
      }
    }
  }

  return {
    contextDir: contextDir.replace(/\\/g, '/'),
    workspaceRoot: path.resolve(workspaceRoot),
    focusStageNum,
    focusCardId
  };
}

/**
 * Enriches agent deliverable media items with Webview resource URIs validated via `resolveSafeMediaPath`.
 * @param {Array<Record<string, unknown>>} stageAgents
 * @param {{
 *   workspaceRoot: string,
 *   effectiveWs: string,
 *   contextDir: string,
 *   resolveSafeMediaPath: Function,
 *   toWebviewMediaUri?: ((absPath: string) => string) | null
 * }} opts
 */
function attachWebviewMediaUris(stageAgents, opts) {
  const { workspaceRoot, effectiveWs, contextDir, resolveSafeMediaPath, toWebviewMediaUri } = opts;
  if (!Array.isArray(stageAgents) || typeof toWebviewMediaUri !== 'function') return;

  function visitNode(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.outputItems)) {
      for (const item of node.outputItems) {
        if (!item || !item.exists || !item.mediaType || !item.filePath) continue;
        let safePath = null;
        for (const rootCandidate of [effectiveWs, workspaceRoot]) {
          if (!rootCandidate) continue;
          try {
            safePath = resolveSafeMediaPath(item.filePath, rootCandidate, contextDir);
            if (safePath) break;
          } catch {
            safePath = null;
          }
        }
        if (safePath) {
          item.webviewUri = toWebviewMediaUri(safePath);
        }
      }
    }
    if (Array.isArray(node.children)) {
      node.children.forEach(visitNode);
    }
  }

  for (const stageEntry of stageAgents) {
    if (stageEntry && Array.isArray(stageEntry.nodes)) {
      stageEntry.nodes.forEach(visitNode);
    }
  }
}

/**
 * Computes the complete WeaveMX UI payload directly in the Extension Host using `sidecars/panel/lib/*`.
 * @param {Awaited<ReturnType<typeof loadPanelCoreModules>>} mods
 * @param {{
 *   workspaceRoot: string,
 *   contextDir?: string | null,
 *   focusStageNum?: number | null,
 *   focusCardId?: string | null,
 *   toWebviewMediaUri?: ((absPath: string) => string) | null
 * }} params
 * @returns {Record<string, unknown>}
 */
function buildPipelinePayload(mods, params) {
  if (!isPlainObject(mods)) {
    throw new TypeError('CRITICAL: buildPipelinePayload requires loaded panel modules');
  }
  if (!isPlainObject(params) || typeof params.workspaceRoot !== 'string' || !params.workspaceRoot.trim()) {
    throw new TypeError('CRITICAL: buildPipelinePayload requires a non-empty workspaceRoot');
  }

  const workspaceRoot = path.resolve(params.workspaceRoot);
  const availableShows = fs.existsSync(workspaceRoot) ? mods.getAllShowDirs(workspaceRoot) : [];

  let activeContextDir = null;
  if (typeof params.contextDir === 'string' && params.contextDir.trim()) {
    const candidate = path.resolve(params.contextDir);
    if (fs.existsSync(candidate)) {
      activeContextDir = candidate.replace(/\\/g, '/');
    }
  }
  if (!activeContextDir && availableShows.length > 0) {
    activeContextDir = availableShows[0].path;
  }

  if (!activeContextDir || !fs.existsSync(activeContextDir)) {
    return {
      error: 'No pipeline directories found under runs/ (or output/)',
      showTitle: 'WeaveMX Pipeline',
      contextTitle: 'WeaveMX Pipeline',
      availableShows: [],
      availableContexts: [],
      activeStageNum: 1,
      stages: {},
      stageList: [],
      stageAgents: []
    };
  }

  const normActive = activeContextDir.replace(/\\/g, '/').toLowerCase();
  const hasEntry = availableShows.some((s) => (s.path || '').replace(/\\/g, '/').toLowerCase() === normActive);
  if (!hasEntry) {
    const base = path.basename(activeContextDir);
    let mtime = 0;
    try {
      mtime = fs.statSync(activeContextDir).mtimeMs;
    } catch {
      mtime = 0;
    }
    const wtInfo = mods.detectWorktreeInfo(path.dirname(activeContextDir), null);
    availableShows.unshift({
      id: base,
      name: base,
      path: activeContextDir,
      title: base,
      displayPath: base,
      mtime,
      isWorktree: wtInfo.isWorktree,
      worktree: wtInfo.worktreeName
    });
  }

  const effectiveWs = mods.resolveEffectiveWorkspace(workspaceRoot, activeContextDir);
  const result = mods.evaluatePipelineStages(activeContextDir);
  const stageAgents = mods.readAllStagesAgents(activeContextDir, effectiveWs);

  attachWebviewMediaUris(stageAgents, {
    workspaceRoot,
    effectiveWs,
    contextDir: activeContextDir,
    resolveSafeMediaPath: mods.resolveSafeMediaPath,
    toWebviewMediaUri: params.toWebviewMediaUri || null
  });

  return {
    ...result,
    selectedContextDir: activeContextDir,
    focusStageNum: typeof params.focusStageNum === 'number' ? params.focusStageNum : null,
    focusCardId: typeof params.focusCardId === 'string' ? params.focusCardId : null,
    stageAgents,
    availableShows,
    availableContexts: availableShows
  };
}

/**
 * Generates a cryptographic nonce for Webview Content-Security-Policy script authorization.
 * @returns {string}
 */
function createNonce() {
  return crypto.randomBytes(16).toString('hex');
}

/**
 * Safely serializes JSON for inline `<script>` embedding without `</script>` breakout.
 * @param {unknown} data
 * @returns {string}
 */
function serializeForInlineScript(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

/**
 * Builds the strict CSP-protected Webview HTML reusing `sidecars/panel/styles.css`, `trackers/*`, and `app.js`.
 * @param {{
 *   webview: import('vscode').Webview,
 *   vscodeApi: typeof import('vscode'),
 *   extensionPath: string,
 *   panelRoot: string,
 *   initialPayload: Record<string, unknown>,
 *   initialContextDir: string | null,
 *   initialTheme?: 'light' | 'dark',
 *   nonce?: string
 * }} opts
 * @returns {string}
 */
function renderWebviewHtml(opts) {
  if (!isPlainObject(opts) || !opts.webview || typeof opts.webview.asWebviewUri !== 'function') {
    throw new TypeError('CRITICAL: renderWebviewHtml requires a valid webview with asWebviewUri');
  }
  const { webview, vscodeApi, extensionPath, panelRoot, initialPayload, initialContextDir } = opts;
  const initialTheme = opts.initialTheme === 'light' ? 'light' : 'dark';
  const nonce = (typeof opts.nonce === 'string' && opts.nonce.trim()) ? opts.nonce.trim() : createNonce();
  const cspSource = webview.cspSource || 'vscode-webview-resource:';

  const toUri = (absFilePath) => webview.asWebviewUri(vscodeApi.Uri.file(absFilePath)).toString();

  const tailwindCssUri = toUri(path.join(extensionPath, 'webview_tailwind.css'));
  const panelStylesUri = toUri(path.join(panelRoot, 'styles.css'));
  const bridgeJsUri = toUri(path.join(extensionPath, 'webview_bridge.js'));
  const headerBarJsUri = toUri(path.join(panelRoot, 'trackers', 'header_bar.js'));
  const runtimeTrackerJsUri = toUri(path.join(panelRoot, 'trackers', 'runtime_tracker.js'));
  const agentPanelJsUri = toUri(path.join(panelRoot, 'trackers', 'agent_panel.js'));
  const appJsUri = toUri(path.join(panelRoot, 'app.js'));

  const bootJson = serializeForInlineScript({
    initialPayload,
    initialContextDir,
    initialTheme
  });

  return `<!DOCTYPE html>
<html lang="en" data-theme="${initialTheme}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; object-src 'none'; img-src ${cspSource} data: blob:; media-src ${cspSource} data: blob:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <title>WeaveMX</title>
  <link rel="stylesheet" href="${tailwindCssUri}">
  <link rel="stylesheet" href="${panelStylesUri}">
</head>
<body class="min-h-screen select-none">
  <header id="header-root"></header>

  <div class="max-w-4xl mx-auto p-3 space-y-4">
    <div id="error-banner-root" style="display: none;"></div>

    <section id="stepper-root" class="weave-stepper-scroll custom-scrollbar py-2.5 px-1 overflow-x-auto">
      <div id="stepper-track" class="weave-stepper-track relative my-2">
        <div id="stepper-line" class="stepper-line" style="display: none;"></div>
        <div id="stages-stepper-row" class="relative z-10 flex justify-between items-start"></div>
      </div>
    </section>

    <main id="agents-root"></main>
  </div>

  <script nonce="${nonce}">window.__WEAVEMX_BOOT__ = ${bootJson};</script>
  <script nonce="${nonce}" src="${bridgeJsUri}"></script>
  <script nonce="${nonce}" src="${headerBarJsUri}"></script>
  <script nonce="${nonce}" src="${runtimeTrackerJsUri}"></script>
  <script nonce="${nonce}" src="${agentPanelJsUri}"></script>
  <script nonce="${nonce}" src="${appJsUri}"></script>
</body>
</html>`;
}

/**
 * Custom text editor provider for `weave.md` manifests, rendering the WeaveMX UI natively
 * in VS Code, Antigravity IDE, Cursor, and Windsurf with live `FileSystemWatcher` push updates.
 */
class WeaveCustomEditorProvider {
  /**
   * @param {{ extensionPath: string }} context
   * @param {{
   *   vscodeApi?: typeof import('vscode'),
   *   moduleLoader?: typeof loadPanelCoreModules,
   *   watcherDebounceMs?: number
   * }} [options={}]
   */
  constructor(context, options = {}) {
    if (!isPlainObject(context) || typeof context.extensionPath !== 'string' || !context.extensionPath.trim()) {
      throw new TypeError('CRITICAL: WeaveCustomEditorProvider requires a context with a non-empty extensionPath');
    }
    if (!isPlainObject(options)) {
      throw new TypeError('CRITICAL: WeaveCustomEditorProvider options must be a plain object');
    }
    for (const key of Object.keys(options)) {
      if (key !== 'vscodeApi' && key !== 'moduleLoader' && key !== 'watcherDebounceMs') {
        throw new TypeError(`CRITICAL: Unknown option '${key}' in WeaveCustomEditorProvider`);
      }
    }
    if (options.vscodeApi !== undefined && !isPlainObject(options.vscodeApi)) {
      throw new TypeError('CRITICAL: options.vscodeApi must be an object when provided');
    }
    if (options.moduleLoader !== undefined && typeof options.moduleLoader !== 'function') {
      throw new TypeError('CRITICAL: options.moduleLoader must be a function when provided');
    }
    if (
      options.watcherDebounceMs !== undefined &&
      (typeof options.watcherDebounceMs !== 'number' || !Number.isFinite(options.watcherDebounceMs) || options.watcherDebounceMs < 0)
    ) {
      throw new TypeError('CRITICAL: options.watcherDebounceMs must be a non-negative finite number');
    }

    this.context = context;
    this.vscode = options.vscodeApi ?? getHostVscode();
    this.moduleLoader = options.moduleLoader ?? loadPanelCoreModules;
    this.watcherDebounceMs = options.watcherDebounceMs ?? 50;
    this._modsPromise = null;
    this._activeTargetUri = null;
    /** @type {Map<object, { docKey: string, getTargetUri: () => import('vscode').Uri, isActive: () => boolean, orderSeq: number }>} */
    this._panelSessions = new Map();
    this._sessionOrderCounter = 0;
  }

  /**
   * Lazily loads and caches the ESM panel core modules.
   * @returns {Promise<Awaited<ReturnType<typeof loadPanelCoreModules>>>}
   */
  _getModules() {
    if (!this._modsPromise) {
      this._modsPromise = this.moduleLoader(this.context.extensionPath);
    }
    return this._modsPromise;
  }

  /**
   * Normalizes a filesystem path for case-appropriate session lookup.
   * @param {string} fsPath
   * @returns {string}
   */
  _normalizeSessionPathKey(fsPath) {
    const resolved = path.resolve(fsPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  /**
   * Recomputes `_activeTargetUri` from currently live `webviewPanel` sessions, clearing it when all panels close.
   * @returns {void}
   */
  _syncActiveTargetUri() {
    if (this._panelSessions.size === 0) {
      this._activeTargetUri = null;
      return;
    }
    let bestSession = null;
    for (const session of this._panelSessions.values()) {
      if (!bestSession) {
        bestSession = session;
        continue;
      }
      const curActive = session.isActive();
      const bestActive = bestSession.isActive();
      if (curActive !== bestActive) {
        if (curActive) bestSession = session;
      } else if (session.orderSeq >= bestSession.orderSeq) {
        bestSession = session;
      }
    }
    this._activeTargetUri = bestSession ? bestSession.getTargetUri() : null;
  }

  /**
   * Returns the most recently active `weave.md` URI across open WeaveMX Custom Editor panels.
   * @returns {import('vscode').Uri | null}
   */
  getActiveTargetUri() {
    this._syncActiveTargetUri();
    return this._activeTargetUri;
  }

  /**
   * Resolves the current `weave.md` target URI for `"View Raw Markdown"` (`weavemx.viewRawMarkdown`).
   * When invoked from the editor-title toolbar, VS Code passes the tab's original `document.uri`;
   * matching that URI against live panel sessions ensures run switches via `#show-select` open the
   * selected run's `weave.md` rather than the initial tab's `document.uri`.
   * @param {import('vscode').Uri | null | undefined} [uri]
   * @returns {import('vscode').Uri | null}
   */
  resolveRawMarkdownTarget(uri) {
    if (uri && typeof uri.fsPath === 'string' && uri.fsPath.trim()) {
      const targetKey = this._normalizeSessionPathKey(uri.fsPath);
      let matched = null;
      for (const session of this._panelSessions.values()) {
        if (session.docKey !== targetKey) continue;
        if (!matched) {
          matched = session;
          continue;
        }
        const curActive = session.isActive();
        const bestActive = matched.isActive();
        if (curActive !== bestActive) {
          if (curActive) matched = session;
        } else if (session.orderSeq >= matched.orderSeq) {
          matched = session;
        }
      }
      if (matched) {
        return matched.getTargetUri();
      }
      return uri;
    }
    return this.getActiveTargetUri();
  }

  /**
   * Resolves a custom editor session for an opened `weave.md` document.
   * @param {import('vscode').TextDocument} document
   * @param {import('vscode').WebviewPanel} webviewPanel
   * @returns {Promise<void>}
   */
  async resolveCustomTextEditor(document, webviewPanel) {
    if (!document || !document.uri || typeof document.uri.fsPath !== 'string' || !document.uri.fsPath.trim()) {
      throw new TypeError('CRITICAL: resolveCustomTextEditor requires a valid TextDocument with uri.fsPath');
    }
    if (
      !webviewPanel ||
      !webviewPanel.webview ||
      typeof webviewPanel.webview.postMessage !== 'function' ||
      typeof webviewPanel.webview.onDidReceiveMessage !== 'function'
    ) {
      throw new TypeError('CRITICAL: resolveCustomTextEditor requires a valid WebviewPanel');
    }

    const vscode = this.vscode;
    const mods = await this._getModules();

    const wsFolder = (vscode.workspace && typeof vscode.workspace.getWorkspaceFolder === 'function')
      ? vscode.workspace.getWorkspaceFolder(document.uri)
      : null;
    const matchedFolder = !wsFolder && Array.isArray(vscode.workspace?.workspaceFolders)
      ? vscode.workspace.workspaceFolders.find((f) => f?.uri?.fsPath && mods.isPathWithinRoot(document.uri.fsPath, f.uri.fsPath, false))
      : null;
    const vscodeWsRoot = wsFolder?.uri?.fsPath || matchedFolder?.uri?.fsPath || null;

    const inferred = inferContextAndWorkspace(document.uri.fsPath, vscodeWsRoot, mods.inferLookupRoots);
    const workspaceRoot = inferred.workspaceRoot;
    let currentContextDir = inferred.contextDir;
    const initialContextDir = currentContextDir;
    const initialFocusStageNum = inferred.focusStageNum;
    const initialFocusCardId = inferred.focusCardId;

    const isExistingDir = (dirPath) => {
      try {
        return fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory();
      } catch {
        return false;
      }
    };

    const normalizeRootKey = (p) => this._normalizeSessionPathKey(p);

    const isSameContextPath = (a, b) => {
      if (typeof a !== 'string' || typeof b !== 'string') return false;
      const normA = a.replace(/\\/g, '/');
      const normB = b.replace(/\\/g, '/');
      return process.platform === 'win32'
        ? normA.toLowerCase() === normB.toLowerCase()
        : normA === normB;
    };

    const effectiveInitialWs = mods.resolveEffectiveWorkspace(workspaceRoot, currentContextDir);
    const collectExternalAllowedRoots = () => {
      const seen = new Set([normalizeRootKey(workspaceRoot)]);
      const externalRoots = [];
      const tryAddRoot = (candidateRoot) => {
        if (!candidateRoot || !isExistingDir(candidateRoot)) return;
        const resolved = path.resolve(candidateRoot);
        const key = normalizeRootKey(resolved);
        if (seen.has(key)) return;
        if (mods.isPathWithinRoot(resolved, workspaceRoot, true)) return;
        seen.add(key);
        externalRoots.push(resolved);
      };

      tryAddRoot(effectiveInitialWs);
      if (typeof mods.getVerifiedWorktreeRoots === 'function' && isExistingDir(workspaceRoot)) {
        for (const wtRoot of mods.getVerifiedWorktreeRoots(workspaceRoot)) {
          tryAddRoot(wtRoot);
        }
      }
      if (typeof mods.getAllShowDirs === 'function' && isExistingDir(workspaceRoot)) {
        for (const item of mods.getAllShowDirs(workspaceRoot)) {
          if (item && typeof item.path === 'string') {
            tryAddRoot(mods.resolveEffectiveWorkspace(workspaceRoot, item.path));
          }
        }
      }
      return externalRoots;
    };

    const initialExternalRoots = collectExternalAllowedRoots();
    const localRoots = [
      vscode.Uri.file(this.context.extensionPath),
      vscode.Uri.file(mods.panelRoot),
      vscode.Uri.file(workspaceRoot),
      ...initialExternalRoots.map((extRoot) => vscode.Uri.file(extRoot))
    ];

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: localRoots
    };

    const toWebviewMediaUri = (absFilePath) =>
      webviewPanel.webview.asWebviewUri(vscode.Uri.file(absFilePath)).toString();

    const computePayload = (includeInitialFocus = false) =>
      buildPipelinePayload(mods, {
        workspaceRoot,
        contextDir: currentContextDir,
        focusStageNum: includeInitialFocus ? initialFocusStageNum : null,
        focusCardId: includeInitialFocus ? initialFocusCardId : null,
        toWebviewMediaUri
      });

    const isAllowedContextCandidate = (candidateDir, allowEqualRoot) => {
      if (!isExistingDir(candidateDir)) return false;
      if (mods.isPathWithinRoot(candidateDir, workspaceRoot, allowEqualRoot)) return true;
      for (const extRoot of collectExternalAllowedRoots()) {
        if (mods.isPathWithinRoot(candidateDir, extRoot, allowEqualRoot)) return true;
      }
      if (typeof mods.getAllShowDirs === 'function' && isExistingDir(workspaceRoot)) {
        return mods.getAllShowDirs(workspaceRoot).some(
          (item) => item && typeof item.path === 'string' && path.resolve(item.path) === candidateDir
        );
      }
      return false;
    };

    const resolveTargetWeaveUri = (requestedContextDir) => {
      if (typeof requestedContextDir === 'string' && requestedContextDir.trim()) {
        const candidateDir = path.resolve(requestedContextDir.trim());
        if (isAllowedContextCandidate(candidateDir, true)) {
          const weaveCandidate = path.join(candidateDir, 'weave.md');
          if (fs.existsSync(weaveCandidate) && fs.statSync(weaveCandidate).isFile()) {
            return vscode.Uri.file(weaveCandidate);
          }
        }
      }
      return document.uri;
    };

    const panelSession = {
      docKey: normalizeRootKey(document.uri.fsPath),
      getTargetUri: () => resolveTargetWeaveUri(currentContextDir),
      isActive: () => webviewPanel.active !== false,
      orderSeq: ++this._sessionOrderCounter
    };
    this._panelSessions.set(webviewPanel, panelSession);
    this._syncActiveTargetUri();

    const touchPanelSession = () => {
      panelSession.orderSeq = ++this._sessionOrderCounter;
      this._syncActiveTargetUri();
    };

    const resolveVscodeThemeMode = (colorTheme) => {
      const kind = colorTheme?.kind;
      const lightKind = vscode.ColorThemeKind?.Light ?? 1;
      const highContrastLightKind = vscode.ColorThemeKind?.HighContrastLight ?? 4;
      return (kind === lightKind || kind === highContrastLightKind) ? 'light' : 'dark';
    };
    const initialTheme = resolveVscodeThemeMode(vscode.window?.activeColorTheme);

    const initialPayload = computePayload(true);
    let initialPayloadFresh = true;
    webviewPanel.webview.html = renderWebviewHtml({
      webview: webviewPanel.webview,
      vscodeApi: vscode,
      extensionPath: this.context.extensionPath,
      panelRoot: mods.panelRoot,
      initialPayload,
      initialContextDir: currentContextDir,
      initialTheme
    });

    let disposed = false;
    let pendingHiddenUpdate = false;
    /** @type {ReturnType<typeof setTimeout> | null} */
    let debounceTimer = null;

    const pushUpdateNow = async (includeInitialFocus = false) => {
      if (disposed) return;
      initialPayloadFresh = false;
      try {
        const payload = computePayload(includeInitialFocus);
        await webviewPanel.webview.postMessage({ type: 'pipelineUpdate', payload });
      } catch (err) {
        console.error('[weavemx-viewer] failed pushing pipeline update:', err);
      }
    };

    const schedulePushUpdate = () => {
      if (disposed) return;
      initialPayloadFresh = false;
      if (webviewPanel.visible === false) {
        pendingHiddenUpdate = true;
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        return;
      }
      if (this.watcherDebounceMs === 0) {
        void pushUpdateNow(false);
        return;
      }
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (webviewPanel.visible === false) {
          pendingHiddenUpdate = true;
          return;
        }
        void pushUpdateNow(false);
      }, this.watcherDebounceMs);
    };

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      if (disposed || !isPlainObject(msg) || typeof msg.type !== 'string') return;

      if (msg.type === 'ready' || msg.type === 'requestPipeline') {
        if (typeof msg.contextDir === 'string' && msg.contextDir.trim()) {
          const candidate = path.resolve(msg.contextDir.trim());
          if (isAllowedContextCandidate(candidate, true)) {
            const nextContextDir = candidate.replace(/\\/g, '/');
            if (!isSameContextPath(nextContextDir, currentContextDir)) {
              currentContextDir = nextContextDir;
              initialPayloadFresh = false;
            }
            touchPanelSession();
          }
        }
        if (msg.type === 'ready' && initialPayloadFresh && isSameContextPath(currentContextDir, initialContextDir)) {
          initialPayloadFresh = false;
          if (!disposed) {
            await webviewPanel.webview.postMessage({ type: 'pipelineUpdate', payload: initialPayload });
          }
          return;
        }
        await pushUpdateNow(msg.type === 'ready');
        return;
      }

      if (msg.type === 'selectContext') {
        if (typeof msg.contextDir !== 'string' || !msg.contextDir.trim()) return;
        const candidate = path.resolve(msg.contextDir.trim());
        if (!isAllowedContextCandidate(candidate, false)) {
          return;
        }
        currentContextDir = candidate.replace(/\\/g, '/');
        initialPayloadFresh = false;
        touchPanelSession();
        await pushUpdateNow(false);
        return;
      }

      if (msg.type === 'viewRawMarkdown') {
        const targetUri = resolveTargetWeaveUri(
          typeof msg.contextDir === 'string' && msg.contextDir.trim() ? msg.contextDir : currentContextDir
        );
        await vscode.commands.executeCommand('vscode.openWith', targetUri, 'default');
        return;
      }

      if (msg.type === 'openConversation') {
        if (typeof msg.conversationId === 'string' && UUID_REGEX.test(msg.conversationId.trim())) {
          if (vscode.env && typeof vscode.env.openExternal === 'function' && typeof vscode.Uri?.parse === 'function') {
            await vscode.env.openExternal(vscode.Uri.parse(`conversation://${msg.conversationId.trim()}`));
          }
        }
      }
    });

    const disposables = [msgSub];

    if (vscode.window && typeof vscode.window.onDidChangeActiveColorTheme === 'function') {
      const themeSub = vscode.window.onDidChangeActiveColorTheme((nextColorTheme) => {
        if (disposed) return;
        const nextTheme = resolveVscodeThemeMode(nextColorTheme);
        void webviewPanel.webview.postMessage({ type: 'theme-change', theme: nextTheme });
      });
      if (themeSub && typeof themeSub.dispose === 'function') {
        disposables.push(themeSub);
      }
    }

    if (typeof webviewPanel.onDidChangeViewState === 'function') {
      const viewStateSub = webviewPanel.onDidChangeViewState(() => {
        if (disposed) return;
        if (webviewPanel.active) {
          touchPanelSession();
        } else {
          this._syncActiveTargetUri();
        }
        if (webviewPanel.visible !== false && pendingHiddenUpdate) {
          pendingHiddenUpdate = false;
          schedulePushUpdate();
        }
      });
      if (viewStateSub && typeof viewStateSub.dispose === 'function') {
        disposables.push(viewStateSub);
      }
    }

    if (vscode.workspace && typeof vscode.workspace.createFileSystemWatcher === 'function') {
      const registerWatcher = (baseRoot, glob) => {
        const pattern = typeof vscode.RelativePattern === 'function'
          ? new vscode.RelativePattern(baseRoot, glob)
          : glob;
        const watcher = vscode.workspace.createFileSystemWatcher(pattern);
        if (typeof watcher.onDidCreate === 'function') disposables.push(watcher.onDidCreate(schedulePushUpdate));
        if (typeof watcher.onDidChange === 'function') disposables.push(watcher.onDidChange(schedulePushUpdate));
        if (typeof watcher.onDidDelete === 'function') disposables.push(watcher.onDidDelete(schedulePushUpdate));
        disposables.push(watcher);
      };

      registerWatcher(workspaceRoot, '**/weave.md');
      registerWatcher(workspaceRoot, '{runs,output}/**');
      for (const extRoot of initialExternalRoots) {
        registerWatcher(extRoot, '**/weave.md');
        registerWatcher(extRoot, '{runs,output}/**');
      }
    }

    if (vscode.workspace && typeof vscode.workspace.onDidSaveTextDocument === 'function') {
      const docSub = vscode.workspace.onDidSaveTextDocument((evtOrDoc) => {
        const savedDoc = evtOrDoc?.uri ? evtOrDoc : evtOrDoc?.document;
        if (disposed || !savedDoc || !savedDoc.uri) return;
        const savedPath = savedDoc.uri.fsPath || '';
        if (
          path.basename(savedPath).toLowerCase() === 'weave.md' ||
          /[\\/](runs|output)[\\/]/i.test(savedPath)
        ) {
          schedulePushUpdate();
        }
      });
      if (docSub && typeof docSub.dispose === 'function') {
        disposables.push(docSub);
      }
    }

    webviewPanel.onDidDispose(() => {
      disposed = true;
      pendingHiddenUpdate = false;
      this._panelSessions.delete(webviewPanel);
      this._syncActiveTargetUri();
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      for (const d of disposables) {
        if (d && typeof d.dispose === 'function') {
          d.dispose();
        }
      }
    });
  }
}

/**
 * Checks whether a candidate VS Code URI targets a `weave.md` manifest file.
 * @param {unknown} candidateUri
 * @returns {candidateUri is import('vscode').Uri}
 */
function isWeaveManifestUri(candidateUri) {
  return Boolean(
    candidateUri &&
    typeof candidateUri === 'object' &&
    typeof candidateUri.fsPath === 'string' &&
    path.basename(candidateUri.fsPath).toLowerCase() === 'weave.md'
  );
}

/**
 * Activates the WeaveMX Viewer extension, registering `weavemx.viewer` for `weave.md` files
 * and the two-way `"View Raw Markdown"` / `"Open WeaveMX"` editor title commands.
 * @param {import('vscode').ExtensionContext} context
 * @param {typeof import('vscode')} [vscodeOverride]
 * @returns {WeaveCustomEditorProvider}
 */
function activate(context, vscodeOverride) {
  if (!isPlainObject(context) || !Array.isArray(context.subscriptions)) {
    throw new TypeError('CRITICAL: activate requires a valid VS Code ExtensionContext');
  }
  const vscode = vscodeOverride ?? getHostVscode();
  const provider = new WeaveCustomEditorProvider(context, { vscodeApi: vscode });

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(CMD_VIEW_RAW_MARKDOWN, async (uri) => {
      const target = provider.resolveRawMarkdownTarget(uri) || vscode.window?.activeTextEditor?.document?.uri;
      if (target) {
        await vscode.commands.executeCommand('vscode.openWith', target, 'default');
      }
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(CMD_OPEN_VIEWER, async (uri) => {
      let target = null;
      if (uri !== undefined && uri !== null) {
        target = isWeaveManifestUri(uri) ? uri : null;
      } else if (vscode.window?.activeTextEditor?.document?.uri) {
        const activeUri = vscode.window.activeTextEditor.document.uri;
        target = isWeaveManifestUri(activeUri) ? activeUri : null;
      } else {
        const lastWeaveUri = provider.getActiveTargetUri();
        target = isWeaveManifestUri(lastWeaveUri) ? lastWeaveUri : null;
      }

      if (!target && vscode.window && typeof vscode.window.showOpenDialog === 'function') {
        const defaultUri = vscode.workspace?.workspaceFolders?.[0]?.uri;
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          canSelectFiles: true,
          canSelectFolders: false,
          openLabel: 'Open weave.md in WeaveMX',
          ...(defaultUri ? { defaultUri } : {}),
          filters: { 'WeaveMX Manifest': ['md'] }
        });
        if (Array.isArray(picked) && isWeaveManifestUri(picked[0])) {
          target = picked[0];
        }
      }

      if (isWeaveManifestUri(target)) {
        await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
        return;
      }

      if (vscode.window && typeof vscode.window.showWarningMessage === 'function') {
        await vscode.window.showWarningMessage('WeaveMX Viewer can only open weave.md pipeline manifests.');
      }
    })
  );

  return provider;
}

/**
 * Deactivates the WeaveMX Viewer extension.
 * @returns {void}
 */
function deactivate() {}

module.exports = {
  VIEW_TYPE,
  CMD_VIEW_RAW_MARKDOWN,
  CMD_OPEN_VIEWER,
  isWeaveManifestUri,
  activate,
  deactivate,
  resolvePanelAssetsRoot,
  loadPanelCoreModules,
  inferContextAndWorkspace,
  buildPipelinePayload,
  renderWebviewHtml,
  serializeForInlineScript,
  WeaveCustomEditorProvider
};
