import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  buildContentTypesXml,
  buildVsixManifestXml,
  buildVsixPackage,
  createZipArchive,
  readZipEntries,
  crc32
} from '../scripts/build_vsix.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const EXT_DIR = path.join(REPO_ROOT, 'extensions', 'vscode-viewer');
const require = createRequire(import.meta.url);

const viewerExt = require(path.join(EXT_DIR, 'extension.js'));
const { createWeaveHostBridge } = require(path.join(EXT_DIR, 'webview_bridge.js'));

/**
 * Creates an in-memory mock `vscode` API capturing custom editor registrations, commands,
 * FileSystemWatcher callbacks, `openWith` calls, and `openExternal` calls.
 */
function createMockVscode(workspaceRoot) {
  const registeredEditors = new Map();
  const registeredCommands = new Map();
  const executedCommands = [];
  const externalUris = [];
  const watchers = [];
  const textDocListeners = new Set();
  const saveDocListeners = new Set();

  class RelativePattern {
    constructor(base, pattern) {
      this.base = base;
      this.pattern = pattern;
    }
  }

  const Uri = {
    file(fsPath) {
      const resolved = path.resolve(fsPath);
      return {
        scheme: 'file',
        fsPath: resolved,
        toString() {
          return `file://${resolved.replace(/\\/g, '/')}`;
        }
      };
    },
    parse(raw) {
      return {
        raw,
        toString() {
          return raw;
        }
      };
    }
  };

  const vscodeApi = {
    Uri,
    RelativePattern,
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      activeColorTheme: { kind: 2 },
      activeTextEditor: null,
      registerCustomEditorProvider(viewType, provider, options) {
        registeredEditors.set(viewType, { provider, options });
        return { dispose() { registeredEditors.delete(viewType); } };
      }
    },
    commands: {
      registerCommand(id, handler) {
        registeredCommands.set(id, handler);
        return { dispose() { registeredCommands.delete(id); } };
      },
      async executeCommand(id, ...args) {
        executedCommands.push({ id, args });
        if (registeredCommands.has(id)) {
          return await registeredCommands.get(id)(...args);
        }
        return undefined;
      }
    },
    workspace: {
      workspaceFolders: workspaceRoot ? [{ uri: Uri.file(workspaceRoot) }] : [],
      getWorkspaceFolder(uri) {
        if (!workspaceRoot || !uri?.fsPath) return undefined;
        return { uri: Uri.file(workspaceRoot) };
      },
      createFileSystemWatcher(pattern) {
        const createCbs = new Set();
        const changeCbs = new Set();
        const deleteCbs = new Set();
        let isDisposed = false;
        const watcher = {
          pattern,
          get disposed() { return isDisposed; },
          onDidCreate(cb) {
            createCbs.add(cb);
            return { dispose() { createCbs.delete(cb); } };
          },
          onDidChange(cb) {
            changeCbs.add(cb);
            return { dispose() { changeCbs.delete(cb); } };
          },
          onDidDelete(cb) {
            deleteCbs.add(cb);
            return { dispose() { deleteCbs.delete(cb); } };
          },
          fireCreate(uri) { createCbs.forEach((cb) => cb(uri)); },
          fireChange(uri) { changeCbs.forEach((cb) => cb(uri)); },
          fireDelete(uri) { deleteCbs.forEach((cb) => cb(uri)); },
          dispose() {
            isDisposed = true;
            createCbs.clear();
            changeCbs.clear();
            deleteCbs.clear();
          }
        };
        watchers.push(watcher);
        return watcher;
      },
      onDidChangeTextDocument(cb) {
        textDocListeners.add(cb);
        return { dispose() { textDocListeners.delete(cb); } };
      },
      onDidSaveTextDocument(cb) {
        saveDocListeners.add(cb);
        return { dispose() { saveDocListeners.delete(cb); } };
      }
    },
    env: {
      async openExternal(uri) {
        externalUris.push(uri.toString());
        return true;
      }
    }
  };

  return {
    vscodeApi,
    registeredEditors,
    registeredCommands,
    executedCommands,
    externalUris,
    watchers,
    fireTextDocChange(fsPath) {
      const evt = { document: { uri: Uri.file(fsPath) } };
      textDocListeners.forEach((cb) => cb(evt));
    },
    fireTextDocSave(fsPath) {
      const doc = { uri: Uri.file(fsPath) };
      saveDocListeners.forEach((cb) => cb(doc));
    }
  };
}

/**
 * Creates a mock VS Code WebviewPanel capturing `html`, `options`, `postMessage` payloads,
 * incoming Webview message simulation, and `dispose()`.
 */
function createMockWebviewPanel() {
  const postedMessages = [];
  const msgListeners = new Set();
  const disposeListeners = new Set();
  const viewStateListeners = new Set();

  const webview = {
    cspSource: 'https://file+.vscode-resource.vscode-cdn.net',
    options: {},
    html: '',
    asWebviewUri(uri) {
      const clean = (uri.fsPath || String(uri)).replace(/\\/g, '/');
      return {
        toString() {
          return `https://file+.vscode-resource.vscode-cdn.net/${clean.replace(/^\/+/, '')}`;
        }
      };
    },
    async postMessage(msg) {
      postedMessages.push(msg);
      return true;
    },
    onDidReceiveMessage(cb) {
      msgListeners.add(cb);
      return { dispose() { msgListeners.delete(cb); } };
    }
  };

  const panel = {
    active: true,
    visible: true,
    webview,
    onDidChangeViewState(cb) {
      viewStateListeners.add(cb);
      return { dispose() { viewStateListeners.delete(cb); } };
    },
    onDidDispose(cb) {
      disposeListeners.add(cb);
      return { dispose() { disposeListeners.delete(cb); } };
    }
  };

  return {
    panel,
    postedMessages,
    async sendFromWebview(msg) {
      for (const cb of [...msgListeners]) {
        await cb(msg);
      }
    },
    fireViewStateChange() {
      for (const cb of [...viewStateListeners]) {
        cb({ webviewPanel: panel });
      }
    },
    disposePanel() {
      panel.active = false;
      panel.visible = false;
      for (const cb of [...disposeListeners]) {
        cb();
      }
    }
  };
}

test('Extension Manifest & Orchestrator Skills (#23) - registers **/weave.md custom editor, 1-click raw toggle, and clickable [weave.md](file://...) links', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const extPkg = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));

  assert.equal(extPkg.name, 'weavemx-viewer');
  assert.equal(extPkg.publisher, 'axiomfab');
  assert.equal(extPkg.version, rootPkg.version);
  assert.deepEqual(extPkg.activationEvents, ['onCustomEditor:weavemx.viewer']);
  assert.deepEqual(extPkg.extensionKind, ['workspace']);
  assert.deepEqual(extPkg.capabilities, {
    untrustedWorkspaces: { supported: false },
    virtualWorkspaces: { supported: false }
  });

  const customEditors = extPkg.contributes?.customEditors || [];
  assert.equal(customEditors.length, 1);
  assert.equal(customEditors[0].viewType, 'weavemx.viewer');
  assert.equal(customEditors[0].displayName, 'WeaveMX');
  assert.equal(customEditors[0].priority, 'default');
  assert.deepEqual(customEditors[0].selector, [{ filenamePattern: '**/weave.md' }]);

  const cmdIds = (extPkg.contributes?.commands || []).map((c) => c.command);
  assert.ok(cmdIds.includes('weavemx.viewRawMarkdown'));
  assert.ok(cmdIds.includes('weavemx.openViewer'));
  const openViewerCmd = (extPkg.contributes?.commands || []).find((c) => c.command === 'weavemx.openViewer');
  assert.equal(openViewerCmd?.title, 'Open WeaveMX');

  const sidecarManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'sidecar.json'), 'utf8'));
  assert.equal(sidecarManifest.display_name, 'WeaveMX');
  assert.equal(sidecarManifest.ui_config?.display_name, 'WeaveMX');
  assert.equal(sidecarManifest.ui_config?.views?.[0]?.title, 'WeaveMX');

  const sidecarHtml = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'index.html'), 'utf8');
  assert.match(sidecarHtml, /<title>WeaveMX<\/title>/);

  const titleMenus = extPkg.contributes?.menus?.['editor/title'] || [];
  assert.ok(titleMenus.some((m) => m.command === 'weavemx.viewRawMarkdown' && m.when.includes('weavemx.viewer')));
  assert.ok(titleMenus.some((m) => m.command === 'weavemx.openViewer' && m.when.includes('weave.md')));

  const orchSkill = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'weave-orchestrator', 'SKILL.md'), 'utf8');
  const matches = orchSkill.match(/\[weave\.md\]\(file:\/\/<workspace_root>\/runs\/<context_slug>\/weave\.md\)/g) || [];
  assert.ok(matches.length >= 3, 'weave-orchestrator/SKILL.md must emit [weave.md](file://...) at Step 0, Review Gate, and Stage Advance');
  assert.match(orchSkill, /\[WeaveMX\]\(sidecar:\/\/weavemx\/panel\/\)/);
  assert.doesNotMatch(orchSkill, /WeaveMX UI/);

  const execSkill = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'orchestrator-agent-execution', 'SKILL.md'), 'utf8');
  assert.match(execSkill, /\[weave\.md\]\(file:\/\/<workspace_root>\/runs\/<context_slug>\/weave\.md\)/);
  assert.match(execSkill, /\[WeaveMX\]\(sidecar:\/\/weavemx\/panel\/\)/);
  assert.doesNotMatch(execSkill, /WeaveMX UI/);
});

test('Shared Panel Hooks (#23) - HeaderBar onViewRawMarkdown toggle and AgentPanel webviewUri / WeaveHostBridge hooks', () => {
  const headerCode = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'header_bar.js'), 'utf8');
  const headerCtx = { window: {}, module: { exports: {} }, console };
  vm.createContext(headerCtx);
  vm.runInContext(headerCode, headerCtx);
  const HeaderBar = headerCtx.window.HeaderBar;

  let rawClicks = 0;
  let rawHandler = null;
  const mockRawBtn = {
    addEventListener(ev, fn) {
      if (ev === 'click') rawHandler = fn;
    }
  };
  const containerWithRaw = {
    innerHTML: '',
    querySelector(sel) {
      if (sel === 'header') return this.innerHTML.includes('<header') ? {} : null;
      if (sel === '#raw-markdown-btn') return mockRawBtn;
      return null;
    }
  };

  HeaderBar.render(containerWithRaw, {
    shows: [{ path: 'c:/ws/runs/demo', displayPath: 'runs\\demo' }],
    activePath: 'c:/ws/runs/demo',
    onViewRawMarkdown: () => { rawClicks += 1; }
  });
  assert.match(containerWithRaw.innerHTML, /id="raw-markdown-btn"/);
  assert.match(containerWithRaw.innerHTML, /View Raw Markdown/);
  assert.equal(typeof rawHandler, 'function');
  rawHandler();
  assert.equal(rawClicks, 1);

  // Guard paths: omitted onViewRawMarkdown hides button; non-function throws TypeError
  const containerWithoutRaw = { innerHTML: '', querySelector: () => null };
  HeaderBar.render(containerWithoutRaw, { shows: [] });
  assert.doesNotMatch(containerWithoutRaw.innerHTML, /id="raw-markdown-btn"/);

  assert.throws(
    () => HeaderBar.render({ innerHTML: '', querySelector: () => null }, { shows: [], onViewRawMarkdown: 'invalid' }),
    /CRITICAL: onViewRawMarkdown must be a function/
  );
  assert.throws(
    () => HeaderBar.render({ innerHTML: '', querySelector: () => null }, { shows: [], onViewRawMarkdown: 123 }),
    /CRITICAL: onViewRawMarkdown must be a function/
  );

  // AgentPanel webviewUri & WeaveHostBridge.openConversation
  const rtCode = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'runtime_tracker.js'), 'utf8');
  const agentCode = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'agent_panel.js'), 'utf8');
  let openedConvId = null;
  const agentCtx = {
    window: {
      WeaveHostBridge: {
        openConversation(id) { openedConvId = id; }
      }
    },
    console
  };
  vm.createContext(agentCtx);
  vm.runInContext(rtCode, agentCtx);
  vm.runInContext(agentCode, agentCtx);
  const AgentPanel = agentCtx.window.AgentPanel;

  const directImg = AgentPanel.renderMediaPreviewHtml(
    '02_illustration.png',
    'image',
    'C:/ws/runs/demo/02_illustration.png',
    'https://file+.vscode-resource.vscode-cdn.net/C:/ws/runs/demo/02_illustration.png'
  );
  assert.match(directImg, /src="https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\/C:\/ws\/runs\/demo\/02_illustration\.png"/);
  assert.doesNotMatch(directImg, /\/api\/media/);

  // Whitespace webviewUri falls back cleanly to /api/media
  const fallbackImg = AgentPanel.renderMediaPreviewHtml('02_illustration.png', 'image', 'C:/ws/runs/demo/02_illustration.png', '   ');
  assert.match(fallbackImg, /\/api\/media\?path=/);

  let convClickHandler = null;
  const fakeConvBtn = {
    getAttribute(attr) { return attr === 'data-conv-id' ? '3f8a9c12-4b7e-4d1a-9e2b-8c7d6e5f4a3b' : null; },
    addEventListener(ev, fn) { if (ev === 'click') convClickHandler = fn; }
  };
  const cardContainer = {
    innerHTML: '',
    querySelectorAll(sel) {
      if (sel === '[data-conv-id]') return [fakeConvBtn];
      return [];
    }
  };
  AgentPanel.expandedCards.add('card_s1_writer');
  AgentPanel.render(cardContainer, {
    stages: [{
      num: 1,
      name: 'Editorial',
      nodes: [{
        type: 'agent',
        id: 'writer',
        name: 'writer',
        frontmatter: { status: 'completed', conversation_id: '3f8a9c12-4b7e-4d1a-9e2b-8c7d6e5f4a3b' },
        body: ''
      }]
    }]
  });
  assert.equal(typeof convClickHandler, 'function');
  convClickHandler({ stopPropagation() {} });
  assert.equal(openedConvId, '3f8a9c12-4b7e-4d1a-9e2b-8c7d6e5f4a3b');
  AgentPanel.expandedCards.clear();
});

test('Webview Bridge & Frontend Controller (#23) - boots with zero polling, renders push updates, and dispatches user actions', () => {
  const sentMessages = [];
  let savedState = {};
  let winMessageHandler = null;

  const elementsById = {
    'header-root': {
      innerHTML: '',
      querySelector() { return null; }
    },
    'stepper-root': { style: {} },
    'stepper-line': { style: {} },
    'stages-stepper-row': { innerHTML: '' },
    'agents-root': {
      innerHTML: '',
      querySelectorAll() { return []; }
    }
  };

  const docRoot = {
    style: {},
    attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k] ?? null; }
  };

  const vmWindow = {
    __WEAVEMX_BOOT__: {
      initialContextDir: 'C:/workspace/runs/kidswiki_rocket_age4',
      initialTheme: 'light',
      initialPayload: {
        contextDir: 'C:/workspace/runs/kidswiki_rocket_age4',
        selectedContextDir: 'C:/workspace/runs/kidswiki_rocket_age4',
        availableContexts: [{ path: 'C:/workspace/runs/kidswiki_rocket_age4', displayPath: 'runs\\kidswiki_rocket_age4' }],
        stages: {
          1: { num: 1, name: 'Editorial', status: 'in_progress', isCompleted: false, tag: 'STAGE 1: IN PROGRESS' }
        },
        stageList: [
          { num: 1, name: 'Editorial', status: 'in_progress', isCompleted: false, tag: 'STAGE 1: IN PROGRESS' }
        ],
        stageAgents: [{
          num: 1,
          name: 'Editorial',
          nodes: [{ type: 'agent', id: 'writer', name: 'writer', frontmatter: { status: 'in_progress/02_draft' }, body: '' }]
        }]
      }
    },
    addEventListener(ev, fn) {
      if (ev === 'message') winMessageHandler = fn;
    }
  };

  const vmContext = {
    window: vmWindow,
    document: {
      readyState: 'complete',
      documentElement: docRoot,
      getElementById(id) { return elementsById[id] || null; },
      querySelectorAll() { return []; },
      addEventListener() {}
    },
    acquireVsCodeApi() {
      return {
        postMessage(msg) { sentMessages.push(msg); },
        getState() { return savedState; },
        setState(next) { savedState = next; }
      };
    },
    setInterval() {
      // RuntimeTracker registers a local 200ms DOM timer, while app.js must NOT register 4000ms network polling
      return 1;
    },
    clearInterval() {},
    console
  };
  vmWindow.document = vmContext.document;

  vm.createContext(vmContext);
  for (const rel of [
    'extensions/vscode-viewer/webview_bridge.js',
    'sidecars/panel/trackers/header_bar.js',
    'sidecars/panel/trackers/runtime_tracker.js',
    'sidecars/panel/trackers/agent_panel.js',
    'sidecars/panel/trackers/stage_panel.js',
    'sidecars/panel/app.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8'), vmContext);
  }

  // Zero HTTP polling in VS Code Webview mode
  assert.equal(vmWindow.App.isPollingActive(), false);
  assert.equal(docRoot.getAttribute('data-theme'), 'light');
  assert.deepEqual(JSON.parse(JSON.stringify(sentMessages)), [
    { type: 'ready', contextDir: 'C:/workspace/runs/kidswiki_rocket_age4' }
  ]);
  assert.match(elementsById['stages-stepper-row'].innerHTML, /Stage 1/);
  assert.match(elementsById['agents-root'].innerHTML, /Writer/);

  // Push live update via postMessage -> re-renders completed stage and second agent
  assert.equal(typeof winMessageHandler, 'function');
  winMessageHandler({
    data: {
      type: 'pipelineUpdate',
      payload: {
        contextDir: 'C:/workspace/runs/kidswiki_rocket_age4',
        selectedContextDir: 'C:/workspace/runs/kidswiki_rocket_age4',
        availableContexts: [{ path: 'C:/workspace/runs/kidswiki_rocket_age4', displayPath: 'runs\\kidswiki_rocket_age4' }],
        stages: {
          1: { num: 1, name: 'Editorial', status: 'completed', isCompleted: true, tag: 'STAGE 1: COMPLETED' }
        },
        stageList: [
          { num: 1, name: 'Editorial', status: 'completed', isCompleted: true, tag: 'STAGE 1: COMPLETED' }
        ],
        stageAgents: [{
          num: 1,
          name: 'Editorial',
          nodes: [
            { type: 'agent', id: 'writer', name: 'writer', frontmatter: { status: 'completed' }, body: '' },
            { type: 'agent', id: 'fact_checker', name: 'fact_checker', frontmatter: { status: 'completed' }, body: '' }
          ]
        }]
      }
    }
  });
  assert.match(elementsById['stages-stepper-row'].innerHTML, /stage-dot-completed/);
  assert.match(elementsById['agents-root'].innerHTML, /Fact Checker/);

  // Bridge actions & persistence
  vmWindow.WeaveHostBridge.selectContext('C:/workspace/runs/other_run');
  vmWindow.WeaveHostBridge.requestPipeline('C:/workspace/runs/other_run');
  vmWindow.WeaveHostBridge.viewRawMarkdown('C:/workspace/runs/other_run');
  vmWindow.WeaveHostBridge.storage.setItem('weavemx-ui-theme', 'dark');
  assert.equal(vmWindow.WeaveHostBridge.storage.getItem('weavemx-ui-theme'), 'dark');
  assert.equal(sentMessages.some((m) => m.type === 'selectContext' && m.contextDir === 'C:/workspace/runs/other_run'), true);
  assert.equal(sentMessages.some((m) => m.type === 'requestPipeline'), true);
  assert.equal(sentMessages.some((m) => m.type === 'viewRawMarkdown'), true);

  // Failure / Guard paths on createWeaveHostBridge
  assert.throws(() => createWeaveHostBridge('invalid'), /CRITICAL: createWeaveHostBridge options must be a plain object/);
  assert.throws(() => createWeaveHostBridge({ vscodeApi: null }), /CRITICAL: VS Code Webview API/);
  const bridge = createWeaveHostBridge({ vscodeApi: { postMessage() {} } });
  assert.throws(() => bridge.onPipelineUpdate('not-fn'), /CRITICAL: onPipelineUpdate requires a function listener/);
  assert.throws(() => bridge.selectContext('   '), /CRITICAL: selectContext requires a non-empty contextDir/);
  assert.doesNotThrow(() => bridge._handleHostMessage({ data: null }));
});

test('WeaveCustomEditorProvider (#23) - end-to-end FileSystemWatcher live updates, run switching, 1-click raw toggle, and security guards', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-ws-'));
  const run1 = path.join(tmpWs, 'runs', 'kidswiki_rocket_age4');
  const run2 = path.join(tmpWs, 'runs', 'kidswiki_moon_age6');
  const wtRun = path.join(tmpWs, '.solony', 'worktrees', 'feat-ui', 'runs', 'kidswiki_mars_age5');

  try {
    fs.mkdirSync(path.join(run1, 'stage01_editorial', 'agents', 'writer'), { recursive: true });
    fs.mkdirSync(path.join(run1, 'stage02_publishing', 'agents', 'illustrator'), { recursive: true });
    fs.mkdirSync(path.join(run2, 'stage01_editorial'), { recursive: true });
    fs.mkdirSync(path.join(wtRun, 'stage01_editorial', 'agents', 'writer'), { recursive: true });

    const rootWeave1 = path.join(run1, 'weave.md');
    fs.writeFileSync(rootWeave1, '---\ntype: "orchestrator"\nstatus: "stage01_editorial/in_progress"\n---\n', 'utf8');
    fs.writeFileSync(
      path.join(run1, 'stage01_editorial', 'agents', 'writer', 'weave.md'),
      '---\ntype: "agent"\nstatus: "in_progress/02_draft"\noutputs:\n  - "draft.md"\n---\n- 2026-11-25T10:00:00.000Z: `in_progress/02_draft` - Writing\n',
      'utf8'
    );
    fs.writeFileSync(path.join(run1, 'stage01_editorial', 'agents', 'writer', 'draft.md'), '# Rocket\nBlast off!\n', 'utf8');
    fs.writeFileSync(
      path.join(run1, 'stage02_publishing', 'agents', 'illustrator', 'weave.md'),
      '---\ntype: "agent"\nstatus: "completed"\noutputs:\n  - "illustration.png"\n---\n',
      'utf8'
    );
    fs.writeFileSync(path.join(run1, 'stage02_publishing', 'agents', 'illustrator', 'illustration.png'), 'PNG_DATA', 'utf8');
    fs.writeFileSync(path.join(run2, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "stage01_editorial/awaiting_review"\n---\n', 'utf8');
    fs.writeFileSync(path.join(wtRun, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "stage01_editorial/completed"\n---\n', 'utf8');

    const mockHost = createMockVscode(tmpWs);
    const subscriptions = [];
    viewerExt.activate({ extensionPath: EXT_DIR, subscriptions }, mockHost.vscodeApi);

    assert.equal(mockHost.registeredEditors.has('weavemx.viewer'), true);
    assert.equal(mockHost.registeredCommands.has('weavemx.viewRawMarkdown'), true);
    assert.equal(mockHost.registeredCommands.has('weavemx.openViewer'), true);

    const provider = new viewerExt.WeaveCustomEditorProvider(
      { extensionPath: EXT_DIR },
      { vscodeApi: mockHost.vscodeApi, watcherDebounceMs: 0 }
    );

    const { panel, postedMessages, sendFromWebview, disposePanel } = createMockWebviewPanel();
    const doc = { uri: mockHost.vscodeApi.Uri.file(rootWeave1) };
    await provider.resolveCustomTextEditor(doc, panel);

    // Verify CSP, offline styles (no remote CDN / preload.js), and embedded initial state
    assert.match(panel.webview.html, /Content-Security-Policy/);
    assert.match(panel.webview.html, /webview_tailwind\.css/);
    assert.doesNotMatch(panel.webview.html, /gstatic\.com/);
    assert.doesNotMatch(panel.webview.html, /\/preload\.js/);
    assert.equal(mockHost.watchers.length, 2);
    assert.equal(mockHost.watchers[0].pattern.pattern, '**/weave.md');
    assert.equal(mockHost.watchers[1].pattern.pattern, '{runs,output}/**');

    // Webview 'ready' receives full pipeline payload including main + worktree runs & media webviewUri
    await sendFromWebview({ type: 'ready', contextDir: null });
    assert.equal(postedMessages.length, 1);
    const readyPayload = postedMessages[0].payload;
    assert.equal(readyPayload.stages[1].status, 'in_progress');
    assert.equal(readyPayload.availableContexts.length, 3);
    const illusStage = readyPayload.stageAgents.find((s) => s.num === 2);
    assert.ok(illusStage);
    const illusItem = illusStage.nodes[0].outputItems[0];
    assert.match(illusItem.webviewUri, /^https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\//);
    assert.ok(typeof illusItem.mtimeMs === 'number' && illusItem.mtimeMs > 0);

    // Live FileSystemWatcher change on **/weave.md and {runs,output}/** pushes updated state automatically
    fs.writeFileSync(rootWeave1, '---\ntype: "orchestrator"\nstatus: "stage01_editorial/awaiting_review"\n---\n', 'utf8');
    mockHost.watchers[0].fireChange(doc.uri);
    await new Promise((r) => setTimeout(r, 15));
    const afterWatchPayload = postedMessages[postedMessages.length - 1].payload;
    assert.equal(afterWatchPayload.stages[1].status, 'awaiting_review');

    const countBeforeDelivEdit = postedMessages.length;
    mockHost.watchers[1].fireChange(mockHost.vscodeApi.Uri.file(path.join(run1, '01_draft.md')));
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(postedMessages.length > countBeforeDelivEdit, 'Deliverable watcher must push updated pipeline payload');

    // Switching run via selectContext updates payload to run2
    await sendFromWebview({ type: 'selectContext', contextDir: run2 });
    const switchedPayload = postedMessages[postedMessages.length - 1].payload;
    assert.equal(switchedPayload.selectedContextDir, run2.replace(/\\/g, '/'));
    assert.equal(switchedPayload.stages[1].status, 'awaiting_review');

    // Guard path: path traversal in selectContext is ignored and does not switch outside workspaceRoot
    const countBeforeTraversal = postedMessages.length;
    await sendFromWebview({ type: 'selectContext', contextDir: path.join(tmpWs, '..', 'outside_dir') });
    assert.equal(postedMessages.length, countBeforeTraversal);

    // 1-click "View Raw Markdown" from Webview opens weave.md in default text editor
    await sendFromWebview({ type: 'viewRawMarkdown', contextDir: run2 });
    const openRawCall = mockHost.executedCommands.find((c) => c.id === 'vscode.openWith' && c.args[1] === 'default');
    assert.ok(openRawCall, 'viewRawMarkdown must execute vscode.openWith with "default"');
    assert.equal(path.resolve(openRawCall.args[0].fsPath), path.resolve(path.join(run2, 'weave.md')));

    // Reverse 1-click "Open WeaveMX" command reopens weave.md in weavemx.viewer
    await mockHost.vscodeApi.commands.executeCommand('weavemx.openViewer', doc.uri);
    const openViewerCall = mockHost.executedCommands.find((c) => c.id === 'vscode.openWith' && c.args[1] === 'weavemx.viewer');
    assert.ok(openViewerCall, 'weavemx.openViewer must execute vscode.openWith with "weavemx.viewer"');

    // Guard path: openConversation accepts valid UUID and rejects malformed URIs
    await sendFromWebview({ type: 'openConversation', conversationId: 'not-a-uuid;evil' });
    assert.equal(mockHost.externalUris.length, 0);
    await sendFromWebview({ type: 'openConversation', conversationId: '3f8a9c12-4b7e-4d1a-9e2b-8c7d6e5f4a3b' });
    assert.deepEqual(mockHost.externalUris, ['conversation://3f8a9c12-4b7e-4d1a-9e2b-8c7d6e5f4a3b']);

    // Opening nested worker weave.md focuses its stage and agent card automatically
    const nestedPanel = createMockWebviewPanel();
    const nestedDoc = {
      uri: mockHost.vscodeApi.Uri.file(path.join(run1, 'stage02_publishing', 'agents', 'illustrator', 'weave.md'))
    };
    await provider.resolveCustomTextEditor(nestedDoc, nestedPanel.panel);
    await nestedPanel.sendFromWebview({ type: 'ready' });
    const nestedPayload = nestedPanel.postedMessages[0].payload;
    assert.equal(nestedPayload.selectedContextDir, run1.replace(/\\/g, '/'));
    assert.equal(nestedPayload.focusStageNum, 2);
    assert.equal(nestedPayload.focusCardId, 'card_s2_illustrator');

    // Disposing panel cleans up FileSystemWatcher and stops pushing updates
    disposePanel();
    assert.equal(mockHost.watchers[0].disposed, true);
    const countAfterDispose = postedMessages.length;
    mockHost.watchers[0].fireChange(doc.uri);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(postedMessages.length, countAfterDispose);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('WeaveCustomEditorProvider Guard Paths (#23) - validates constructor, activate, resolveCustomTextEditor, and inline JSON escaping', async () => {
  assert.throws(() => new viewerExt.WeaveCustomEditorProvider(null), /CRITICAL: WeaveCustomEditorProvider requires a context/);
  assert.throws(() => new viewerExt.WeaveCustomEditorProvider({ extensionPath: '' }), /CRITICAL: WeaveCustomEditorProvider requires a context/);
  assert.throws(() => new viewerExt.WeaveCustomEditorProvider({ extensionPath: EXT_DIR }, 'bad'), /CRITICAL: WeaveCustomEditorProvider options must be a plain object/);
  assert.throws(() => new viewerExt.WeaveCustomEditorProvider({ extensionPath: EXT_DIR }, { unknownOpt: 1 }), /CRITICAL: Unknown option 'unknownOpt'/);
  assert.throws(() => new viewerExt.WeaveCustomEditorProvider({ extensionPath: EXT_DIR }, { watcherDebounceMs: -5 }), /CRITICAL: options\.watcherDebounceMs/);
  assert.throws(() => viewerExt.activate(null), /CRITICAL: activate requires a valid VS Code ExtensionContext/);
  assert.throws(() => viewerExt.resolvePanelAssetsRoot(''), /CRITICAL: extensionPath must be a non-empty string/);
  assert.throws(() => viewerExt.resolvePanelAssetsRoot(os.tmpdir()), /CRITICAL: Could not locate sidecars\/panel assets/);

  const mockHost = createMockVscode(null);
  const provider = new viewerExt.WeaveCustomEditorProvider({ extensionPath: EXT_DIR }, { vscodeApi: mockHost.vscodeApi });
  await assert.rejects(() => provider.resolveCustomTextEditor(null, {}), /CRITICAL: resolveCustomTextEditor requires a valid TextDocument/);
  await assert.rejects(
    () => provider.resolveCustomTextEditor({ uri: { fsPath: path.join(REPO_ROOT, 'weave.md') } }, {}),
    /CRITICAL: resolveCustomTextEditor requires a valid WebviewPanel/
  );

  // Script-breakout escaping guard
  const escaped = viewerExt.serializeForInlineScript({ text: '</script><script>alert(1)</script>' });
  assert.doesNotMatch(escaped, /<\/script>/i);
  assert.match(escaped, /\\u003c\/script\\u003e/);
});

test('VSIX Packager (#23) - builds standalone weavemx-viewer.vsix and runs self-contained outside repo root', async () => {
  const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsix-test-'));
  const vsixPath = path.join(tmpOutDir, 'weavemx-viewer.vsix');
  const extractedDir = path.join(tmpOutDir, 'unpacked');
  const sampleWs = path.join(tmpOutDir, 'sample-ws');

  try {
    const built = buildVsixPackage({ repoRoot: REPO_ROOT, outputPath: vsixPath });
    assert.equal(fs.existsSync(vsixPath), true);
    assert.ok(built.bytes > 1000);

    const zipBuf = fs.readFileSync(vsixPath);
    const entries = readZipEntries(zipBuf);
    assert.equal(entries.has('[Content_Types].xml'), true);
    assert.equal(entries.has('extension.vsixmanifest'), true);
    assert.equal(entries.has('extension/package.json'), true);
    assert.equal(entries.has('extension/extension.js'), true);
    assert.equal(entries.has('extension/sidecars/panel/lib/pipeline.mjs'), true);
    assert.equal(entries.has('extension/src/frontmatter.mjs'), true);
    assert.equal(entries.has('extension/src/path_resolver.mjs'), true);
    // Must not bundle sidecar_sdk server entrypoint or unused/deprecated panel shims
    assert.equal(entries.has('extension/sidecars/panel/main.mjs'), false);
    assert.equal(entries.has('extension/sidecars/panel/index.html'), false);
    assert.equal(entries.has('extension/sidecars/panel/trackers/stage_panel.js'), false);
    assert.equal(entries.has('extension/sidecars/panel/trackers/concept_tracker.js'), false);
    assert.equal(entries.has('extension/sidecars/panel/trackers/generic_tracker.js'), false);

    const contentTypesXml = entries.get('[Content_Types].xml').toString('utf8');
    assert.doesNotMatch(contentTypesXml, /Extension="\./);
    const defaultExts = [...contentTypesXml.matchAll(/<Default\s+Extension="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(defaultExts, ['vsixmanifest', 'json', 'js', 'mjs', 'css', 'html', 'md']);
    for (const ext of defaultExts) {
      assert.equal(ext.startsWith('.'), false, `Default Extension="${ext}" must not have a leading period`);
    }

    const manifestXml = entries.get('extension.vsixmanifest').toString('utf8');
    assert.match(manifestXml, /Id="weavemx-viewer"/);
    assert.match(manifestXml, /Publisher="axiomfab"/);
    assert.match(
      manifestXml,
      /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="workspace" \/>/
    );
    assert.doesNotMatch(manifestXml, /Value="ui,workspace"/);

    // Extract extension/ into an isolated temp folder outside the repo to prove zero external repo coupling
    for (const [entryName, data] of entries.entries()) {
      if (!entryName.startsWith('extension/')) continue;
      const rel = entryName.slice('extension/'.length);
      const dest = path.join(extractedDir, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, data);
    }

    fs.mkdirSync(path.join(sampleWs, 'runs', 'standalone_run', 'agents', 'writer'), { recursive: true });
    const weaveFile = path.join(sampleWs, 'runs', 'standalone_run', 'weave.md');
    fs.writeFileSync(weaveFile, '---\ntype: "orchestrator"\nstatus: "completed"\n---\n', 'utf8');
    fs.writeFileSync(
      path.join(sampleWs, 'runs', 'standalone_run', 'agents', 'writer', 'weave.md'),
      '---\ntype: "agent"\nstatus: "completed"\n---\n',
      'utf8'
    );

    const unpackedExt = require(path.join(extractedDir, 'extension.js'));
    assert.equal(
      path.resolve(unpackedExt.resolvePanelAssetsRoot(extractedDir)),
      path.resolve(path.join(extractedDir, 'sidecars', 'panel'))
    );

    const mockHost = createMockVscode(sampleWs);
    const provider = new unpackedExt.WeaveCustomEditorProvider(
      { extensionPath: extractedDir },
      { vscodeApi: mockHost.vscodeApi, watcherDebounceMs: 0 }
    );
    const mockPanel = createMockWebviewPanel();
    await provider.resolveCustomTextEditor({ uri: mockHost.vscodeApi.Uri.file(weaveFile) }, mockPanel.panel);
    await mockPanel.sendFromWebview({ type: 'ready' });
    assert.equal(mockPanel.postedMessages.length, 1);
    assert.equal(mockPanel.postedMessages[0].payload.stageAgents.length, 1);

    // Packager failure/guard paths
    assert.throws(() => crc32('not-a-buffer'), /CRITICAL: crc32 requires a Buffer/);
    assert.throws(() => createZipArchive([]), /CRITICAL: createZipArchive requires a non-empty array/);
    assert.throws(() => createZipArchive([{ path: '../escape.txt', data: 'x' }]), /CRITICAL: Invalid ZIP entry path/);
    assert.throws(
      () => createZipArchive([{ path: 'a.txt', data: '1' }, { path: 'a.txt', data: '2' }]),
      /CRITICAL: Duplicate ZIP entry path/
    );
    assert.throws(() => readZipEntries(Buffer.from('not a zip')), /CRITICAL: readZipEntries requires a valid ZIP Buffer/);
    const validSmallZip = createZipArchive([{ path: 'hello.txt', data: 'hello world' }]);
    const corruptedZip = Buffer.from(validSmallZip);
    const cdOffset = corruptedZip.readUInt32LE(corruptedZip.length - 22 + 16);
    corruptedZip[cdOffset + 16] ^= 0xff; // corrupt central directory CRC-32 field
    assert.throws(() => readZipEntries(corruptedZip), /CRITICAL: CRC-32 mismatch/);
    assert.throws(() => buildVsixPackage({ repoRoot: tmpOutDir }), /CRITICAL: Extension manifest not found/);
  } finally {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }
});

test('VSIX Remote ExtensionKind & OPC Content_Types (#68) - enforces workspace host execution and ECMA-376 ST_Extension attributes', () => {
  const extPkg = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
  assert.deepEqual(extPkg.extensionKind, ['workspace']);
  assert.deepEqual(extPkg.capabilities, {
    untrustedWorkspaces: { supported: false },
    virtualWorkspaces: { supported: false }
  });

  const contentTypesXml = buildContentTypesXml();
  assert.doesNotMatch(contentTypesXml, /Extension="\./);
  const defaultAttrs = [...contentTypesXml.matchAll(/<Default\s+Extension="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(defaultAttrs, ['vsixmanifest', 'json', 'js', 'mjs', 'css', 'html', 'md']);
  for (const attr of defaultAttrs) {
    assert.match(attr, /^[A-Za-z0-9]+$/, `ST_Extension "${attr}" must not start with a period`);
  }
  assert.match(contentTypesXml, /<Override PartName="\/extension\/LICENSE" ContentType="text\/plain" \/>/);

  const manifestFromPkg = buildVsixManifestXml(extPkg);
  assert.match(
    manifestFromPkg,
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="workspace" \/>/
  );
  assert.doesNotMatch(manifestFromPkg, /Value="ui,workspace"/);

  // Fallback and multi-kind derivation in buildVsixManifestXml
  assert.match(
    buildVsixManifestXml({ name: 'test-ext' }),
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="workspace" \/>/
  );
  assert.match(
    buildVsixManifestXml({ name: 'test-ext', extensionKind: [] }),
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="workspace" \/>/
  );
  assert.match(
    buildVsixManifestXml({ name: 'test-ext', extensionKind: ['ui', 'workspace'] }),
    /<Property Id="Microsoft\.VisualStudio\.Code\.ExtensionKind" Value="ui,workspace" \/>/
  );
  assert.throws(() => buildVsixManifestXml(null), /CRITICAL: buildVsixManifestXml requires a package\.json object/);
});

test('VSIX ZIP Bounds & Release Workflow Hardening (#82) - enforces PKZIP path/non-ZIP64/EOCD/header bounds and re-runnable release.yml VSIX upload', () => {
  // 1. createZipArchive rejects unsafe entry paths (\0, //, leading/trailing /, . or .. segments, drive colons)
  const invalidPaths = [
    'extension/a\0b.js',
    'extension//package.json',
    '/extension/package.json',
    '\\extension\\package.json',
    'extension/',
    'extension\\',
    '.',
    './package.json',
    'extension/./package.json',
    'extension/.',
    '..',
    '../escape.txt',
    'extension/../escape.txt',
    'extension/..',
    'C:/extension/package.json',
    'C:\\extension\\package.json',
    'C:package.json'
  ];
  for (const badPath of invalidPaths) {
    assert.throws(
      () => createZipArchive([{ path: badPath, data: 'x' }]),
      /CRITICAL: Invalid ZIP entry path/,
      `Expected createZipArchive to reject invalid path: ${JSON.stringify(badPath)}`
    );
  }

  // 2. createZipArchive rejects non-ZIP64 16-bit entry count (> 0xffff), 16-bit filename length, and 32-bit entry size (> 0xffffffff)
  assert.throws(
    () => createZipArchive(new Array(0x10000)),
    /CRITICAL: ZIP archive entry count \(65536\) exceeds non-ZIP64 limit \(65535\)/
  );
  assert.throws(
    () => createZipArchive([{ path: 'a'.repeat(0x10000), data: 'x' }]),
    /CRITICAL: ZIP entry path .* exceeds non-ZIP64 65535-byte filename limit/
  );
  const fakeHugeBuf = Buffer.alloc(1);
  Object.defineProperty(fakeHugeBuf, 'length', { value: 0x100000000 });
  assert.throws(
    () => createZipArchive([{ path: 'huge.bin', data: fakeHugeBuf }]),
    /CRITICAL: Entry 'huge\.bin' uncompressed size \(4294967296\) exceeds non-ZIP64 32-bit limit/
  );

  // 3. readZipEntries validates EOCD commentLen (eocdOffset + 22 + commentLen === zipBuf.length)
  const baseZip = createZipArchive([{ path: 'abcdefghij', data: 'hello zip' }]);
  const baseEocdOffset = baseZip.length - 22;
  const baseCdOffset = baseZip.readUInt32LE(baseEocdOffset + 16);

  // Valid EOCD with a 4-byte comment succeeds
  const zipWithValidComment = Buffer.concat([baseZip, Buffer.from('VSIX', 'utf8')]);
  zipWithValidComment.writeUInt16LE(4, baseEocdOffset + 20);
  assert.equal(readZipEntries(zipWithValidComment).get('abcdefghij').toString('utf8'), 'hello zip');

  // Trailing garbage bytes after EOCD (commentLen = 0) fails
  const zipWithTrailingGarbage = Buffer.concat([baseZip, Buffer.from('junk', 'utf8')]);
  assert.throws(
    () => readZipEntries(zipWithTrailingGarbage),
    /CRITICAL: Corrupt ZIP End of Central Directory comment length or trailing bytes/
  );

  // Inflated EOCD commentLen exceeding buffer length fails
  const zipWithBadCommentLen = Buffer.from(baseZip);
  zipWithBadCommentLen.writeUInt16LE(12, baseEocdOffset + 20);
  assert.throws(
    () => readZipEntries(zipWithBadCommentLen),
    /CRITICAL: Corrupt ZIP End of Central Directory comment length or trailing bytes/
  );

  // 4. readZipEntries checks explicit buffer bounds on EOCD, Central Directory, and Local File headers
  const badEocdCdBounds = Buffer.from(baseZip);
  badEocdCdBounds.writeUInt32LE(baseEocdOffset + 4, baseEocdOffset + 16);
  assert.throws(() => readZipEntries(badEocdCdBounds), /CRITICAL: Corrupt Central Directory bounds in EOCD/);

  const truncatedCdHeader = Buffer.from(baseZip);
  truncatedCdHeader.writeUInt32LE(20, baseEocdOffset + 12); // cdSize < 46
  assert.throws(() => readZipEntries(truncatedCdHeader), /CRITICAL: Truncated Central Directory header/);

  const oversizedCdNameLen = Buffer.from(baseZip);
  oversizedCdNameLen.writeUInt16LE(500, baseCdOffset + 28); // nameLen exceeds cdEnd
  assert.throws(
    () => readZipEntries(oversizedCdNameLen),
    /CRITICAL: Central Directory entry exceeds Central Directory bounds/
  );

  const outOfBoundsLocalOffset = Buffer.from(baseZip);
  outOfBoundsLocalOffset.writeUInt32LE(baseCdOffset, baseCdOffset + 42); // localOffset points into CD
  assert.throws(
    () => readZipEntries(outOfBoundsLocalOffset),
    /CRITICAL: Out-of-bounds Local File Header offset/
  );

  const outOfBoundsCompSize = Buffer.from(baseZip);
  outOfBoundsCompSize.writeUInt32LE(baseCdOffset + 100, baseCdOffset + 20); // compSize overflows into CD
  assert.throws(
    () => readZipEntries(outOfBoundsCompSize),
    /CRITICAL: Out-of-bounds compressed payload/
  );

  // 5. readZipEntries rejects unsafe entry names (\0, leading /, .., ., :, and backslashes \)
  const unsafeCdNames = [
    'dir\0bad.js',
    '/etc/passw',
    '../evil.js',
    'dir\\bad.js',
    './local.js',
    'C:/evil.js'
  ];
  for (const unsafeName of unsafeCdNames) {
    assert.equal(Buffer.byteLength(unsafeName, 'utf8'), 10);
    const crafted = Buffer.from(baseZip);
    crafted.write(unsafeName, baseCdOffset + 46, 10, 'utf8');
    assert.throws(
      () => readZipEntries(crafted),
      /CRITICAL: Unsafe ZIP entry path/,
      `Expected readZipEntries to reject unsafe entry name: ${JSON.stringify(unsafeName)}`
    );
  }

  // 6. .github/workflows/release.yml supports workflow_dispatch tag_name rerun, runs npm test, and passes RELEASE_TAG via env
  const releaseYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(releaseYml, /workflow_dispatch:/);
  assert.match(releaseYml, /tag_name:/);
  assert.match(
    releaseYml,
    /description:\s*"Existing release tag to re-build and upload VSIX asset \(e\.g\. v1\.2\.0\)"/
  );
  assert.match(releaseYml, /required:\s*false/);
  assert.match(releaseYml, /if:\s*\$\{\{\s*github\.event_name == 'push'\s*\}\}/);
  assert.match(
    releaseYml,
    /steps\.release\.outputs\.release_created == 'true' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.tag_name != ''\)/
  );
  assert.match(releaseYml, /RELEASE_TAG:\s*\$\{\{\s*steps\.release\.outputs\.tag_name \|\| inputs\.tag_name\s*\}\}/);
  assert.match(releaseYml, /run:\s*\|\s*\n\s*npm test\s*\n\s*npm run build:vsix\s*\n\s*gh release upload "\$RELEASE_TAG"/);
  const runBlock = releaseYml.slice(releaseYml.indexOf('run: |'));
  assert.doesNotMatch(runBlock, /\$\{\{/, 'run: script block must not directly interpolate ${{ ... }} expressions');
});

test('WeaveCustomEditorProvider External Git Worktrees (Issue #70) - supports selecting, watching, viewing raw markdown, and serving media from external .git/worktrees runs', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-main-'));
  const extWt = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-extwt-'));
  const unverifiedWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-unverified-'));

  try {
    const mainRun = path.join(tmpWs, 'runs', 'main_run');
    const extRun = path.join(extWt, 'runs', 'ext_wt_run');
    const unverifiedRun = path.join(unverifiedWs, 'runs', 'unverified_run');

    fs.mkdirSync(path.join(mainRun, 'stage01_editorial'), { recursive: true });
    fs.mkdirSync(path.join(extRun, 'stage01_editorial', 'agents', 'illustrator'), { recursive: true });
    fs.mkdirSync(path.join(unverifiedRun, 'stage01_editorial'), { recursive: true });

    const mainWeave = path.join(mainRun, 'weave.md');
    const extWeave = path.join(extRun, 'weave.md');
    fs.writeFileSync(mainWeave, '---\ntype: "orchestrator"\nstatus: "stage01_editorial/in_progress"\n---\n', 'utf8');
    fs.writeFileSync(extWeave, '---\ntype: "orchestrator"\nstatus: "stage01_editorial/completed"\n---\n', 'utf8');
    fs.writeFileSync(
      path.join(extRun, 'stage01_editorial', 'agents', 'illustrator', 'weave.md'),
      '---\ntype: "agent"\nstatus: "completed"\noutputs:\n  - "cover.png"\n---\n',
      'utf8'
    );
    fs.writeFileSync(path.join(extRun, 'stage01_editorial', 'agents', 'illustrator', 'cover.png'), 'PNG_EXT', 'utf8');

    // Bidirectionally link extWt via .git/worktrees/ext-feat
    fs.writeFileSync(path.join(extWt, '.git'), `gitdir: ${path.join(tmpWs, '.git', 'worktrees', 'ext-feat')}\n`, 'utf8');
    fs.mkdirSync(path.join(tmpWs, '.git', 'worktrees', 'ext-feat'), { recursive: true });
    fs.writeFileSync(path.join(tmpWs, '.git', 'worktrees', 'ext-feat', 'gitdir'), `${path.join(extWt, '.git')}\n`, 'utf8');

    const mockHost = createMockVscode(tmpWs);
    const provider = new viewerExt.WeaveCustomEditorProvider(
      { extensionPath: EXT_DIR },
      { vscodeApi: mockHost.vscodeApi, watcherDebounceMs: 0 }
    );
    const { panel, postedMessages, sendFromWebview, disposePanel } = createMockWebviewPanel();
    await provider.resolveCustomTextEditor({ uri: mockHost.vscodeApi.Uri.file(mainWeave) }, panel);

    // 1. localResourceRoots includes external worktree root so Webview media loads cleanly
    const rootFsPaths = panel.webview.options.localResourceRoots.map((u) => path.resolve(u.fsPath));
    assert.ok(rootFsPaths.includes(path.resolve(extWt)), 'localResourceRoots must include verified external worktree root');

    // 2. Watchers registered on both workspaceRoot and external worktree root (4 total)
    assert.equal(mockHost.watchers.length, 4);

    // 3. Selecting external worktree run succeeds and attaches webviewUri to external media
    await sendFromWebview({ type: 'selectContext', contextDir: extRun });
    const extPayload = postedMessages[postedMessages.length - 1].payload;
    assert.equal(extPayload.selectedContextDir, extRun.replace(/\\/g, '/'));
    assert.equal(extPayload.stages[1].status, 'completed');
    const extMediaItem = extPayload.stageAgents[0].nodes[0].outputItems[0];
    assert.match(extMediaItem.webviewUri, /^https:\/\/file\+\.vscode-resource\.vscode-cdn\.net\//);

    // 4. viewRawMarkdown opens external worktree run's weave.md
    await sendFromWebview({ type: 'viewRawMarkdown', contextDir: extRun });
    const openExtRaw = mockHost.executedCommands.find((c) => c.id === 'vscode.openWith' && c.args[1] === 'default');
    assert.ok(openExtRaw);
    assert.equal(path.resolve(openExtRaw.args[0].fsPath), path.resolve(extWeave));

    // 5. Unverified external directory and non-directory file paths are rejected by selectContext
    const countBefore = postedMessages.length;
    await sendFromWebview({ type: 'selectContext', contextDir: unverifiedRun });
    await sendFromWebview({ type: 'selectContext', contextDir: mainWeave });
    assert.equal(postedMessages.length, countBefore);

    disposePanel();
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
    fs.rmSync(extWt, { recursive: true, force: true });
    fs.rmSync(unverifiedWs, { recursive: true, force: true });
  }
});

test('VS Code Live Theme Sync & Webview Bridge Override Attribute (Issue #80)', async () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-theme-'));
  try {
    const runDir = path.join(tmpWs, 'runs', 'theme_run');
    fs.mkdirSync(path.join(runDir, 'stage01_setup'), { recursive: true });
    const weaveFile = path.join(runDir, 'weave.md');
    fs.writeFileSync(weaveFile, '---\ntype: "orchestrator"\nstatus: "stage01_setup/in_progress"\n---\n', 'utf8');

    const mockHost = createMockVscode(tmpWs);
    const themeListeners = new Set();
    let themeSubDisposed = false;
    mockHost.vscodeApi.window.onDidChangeActiveColorTheme = (cb) => {
      themeListeners.add(cb);
      return {
        dispose() {
          themeSubDisposed = true;
          themeListeners.delete(cb);
        }
      };
    };

    const provider = new viewerExt.WeaveCustomEditorProvider(
      { extensionPath: EXT_DIR },
      { vscodeApi: mockHost.vscodeApi, watcherDebounceMs: 0 }
    );
    const { panel, postedMessages, disposePanel } = createMockWebviewPanel();
    await provider.resolveCustomTextEditor({ uri: mockHost.vscodeApi.Uri.file(weaveFile) }, panel);

    assert.match(panel.webview.html, /base-uri 'none'; object-src 'none';/);
    assert.equal(themeListeners.size, 1);

    // Switching VS Code theme to Light (kind 1) and HighContrast (kind 3) posts live theme-change messages
    for (const cb of themeListeners) cb({ kind: 1 });
    assert.deepEqual(postedMessages[postedMessages.length - 1], { type: 'theme-change', theme: 'light' });

    for (const cb of themeListeners) cb({ kind: 3 });
    assert.deepEqual(postedMessages[postedMessages.length - 1], { type: 'theme-change', theme: 'dark' });

    disposePanel();
    assert.equal(themeSubDisposed, true);

    // Webview bridge sets data-theme-override when stored manual theme differs from boot.initialTheme
    const bridgeAttrs = {};
    const mockDoc = {
      documentElement: {
        style: {},
        dataset: {},
        setAttribute(k, v) { bridgeAttrs[k] = String(v); },
        removeAttribute(k) { delete bridgeAttrs[k]; }
      }
    };
    const bridgeCtx = {
      window: { addEventListener() {} },
      document: mockDoc,
      module: { exports: {} },
      console
    };
    vm.createContext(bridgeCtx);
    vm.runInContext(fs.readFileSync(path.join(EXT_DIR, 'webview_bridge.js'), 'utf8'), bridgeCtx);
    let persistedState = { 'weavemx-ui-theme': 'light' };
    const bridge = bridgeCtx.module.exports.createWeaveHostBridge({
      vscodeApi: {
        getState() { return persistedState; },
        setState(next) { persistedState = next; },
        postMessage() {}
      },
      bootConfig: { initialTheme: 'dark' },
      windowObj: bridgeCtx.window
    });
    assert.equal(bridgeAttrs['data-theme'], 'light');
    assert.equal(bridgeAttrs['data-theme-override'], 'light');

    // Host theme-change clears both data-theme-override and stored manual theme
    bridge._handleHostMessage({ data: { type: 'theme-change', theme: 'dark' } });
    assert.equal(bridgeAttrs['data-theme'], 'dark');
    assert.equal(bridgeAttrs['data-theme-override'], undefined);
    assert.equal(bridge.storage.getItem('weavemx-ui-theme'), null);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('VS Code Viewer Crawl Coalescing, View Raw Markdown Sync & openViewer Guard (Issue #81)', async () => {
  const extPkg = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
  const paletteMenus = extPkg.contributes?.menus?.commandPalette || [];
  assert.ok(
    paletteMenus.some((m) => m.command === 'weavemx.openViewer' && m.when === 'resourceFilename == weave.md'),
    'package.json must restrict weavemx.openViewer in commandPalette to resourceFilename == weave.md'
  );
  assert.ok(
    paletteMenus.some((m) => m.command === 'weavemx.viewRawMarkdown' && m.when === 'activeCustomEditorId == weavemx.viewer'),
    'package.json must restrict weavemx.viewRawMarkdown in commandPalette to activeCustomEditorId == weavemx.viewer'
  );

  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-vsce-81-'));
  try {
    const run1 = path.join(tmpWs, 'runs', 'run_alpha');
    const run2 = path.join(tmpWs, 'runs', 'run_beta');
    fs.mkdirSync(path.join(run1, 'stage01_init'), { recursive: true });
    fs.mkdirSync(path.join(run2, 'stage01_init'), { recursive: true });
    const weave1 = path.join(run1, 'weave.md');
    const weave2 = path.join(run2, 'weave.md');
    const nonWeavePkg = path.join(tmpWs, 'package.json');
    fs.writeFileSync(weave1, '---\ntype: "orchestrator"\nstatus: "stage01_init/in_progress"\n---\n', 'utf8');
    fs.writeFileSync(weave2, '---\ntype: "orchestrator"\nstatus: "stage01_init/completed"\n---\n', 'utf8');
    fs.writeFileSync(nonWeavePkg, '{"name":"demo"}\n', 'utf8');

    const mockHost = createMockVscode(tmpWs);
    const warnings = [];
    let dialogResult = null;
    mockHost.vscodeApi.window.showWarningMessage = async (msg) => {
      warnings.push(msg);
    };
    mockHost.vscodeApi.window.showOpenDialog = async () => dialogResult;

    let crawlCount = 0;
    const baseMods = await viewerExt.loadPanelCoreModules(EXT_DIR);
    const spiedLoader = async () => ({
      ...baseMods,
      evaluatePipelineStages(...args) {
        crawlCount += 1;
        return baseMods.evaluatePipelineStages(...args);
      }
    });

    const subscriptions = [];
    const activatedProvider = viewerExt.activate({ extensionPath: EXT_DIR, subscriptions }, mockHost.vscodeApi);
    activatedProvider.moduleLoader = spiedLoader;
    activatedProvider.watcherDebounceMs = 0;

    const panel1 = createMockWebviewPanel();
    const doc1 = { uri: mockHost.vscodeApi.Uri.file(weave1) };
    await activatedProvider.resolveCustomTextEditor(doc1, panel1.panel);
    assert.equal(crawlCount, 1, 'Initial resolveCustomTextEditor must crawl disk exactly once');

    // 1. Webview 'ready' with matching initialContextDir reuses initialPayload without a second disk crawl
    await panel1.sendFromWebview({ type: 'ready', contextDir: run1 });
    assert.equal(crawlCount, 1, 'ready message matching initialContextDir must NOT crawl disk a second time');
    assert.equal(panel1.postedMessages.length, 1);

    // Explicit requestPipeline performs a fresh crawl
    await panel1.sendFromWebview({ type: 'requestPipeline', contextDir: run1 });
    assert.equal(crawlCount, 2);

    // 2. Unsaved keystrokes (onDidChangeTextDocument) do NOT trigger disk crawls, while onDidSaveTextDocument does
    mockHost.fireTextDocChange(weave1);
    mockHost.fireTextDocChange(weave1);
    assert.equal(crawlCount, 2, 'Unsaved keystroke changes must not trigger full pipeline disk crawls');

    mockHost.fireTextDocSave(weave1);
    assert.equal(crawlCount, 3, 'Saving weave.md must trigger a pipeline refresh');

    // 3. Hidden tabs coalesce multiple watcher/save notifications into zero background crawls, flushing once when visible
    panel1.panel.visible = false;
    panel1.panel.active = false;
    mockHost.watchers[0].fireChange(doc1.uri);
    mockHost.watchers[1].fireChange(mockHost.vscodeApi.Uri.file(path.join(run1, 'stage01_init', 'draft.md')));
    mockHost.fireTextDocSave(weave1);
    assert.equal(crawlCount, 3, 'Hidden webview tabs must coalesce watcher events without crawling disk');

    panel1.panel.visible = true;
    panel1.panel.active = true;
    panel1.fireViewStateChange();
    assert.equal(crawlCount, 4, 'Re-showing a hidden tab with pending changes must flush exactly one disk crawl');
    panel1.fireViewStateChange();
    assert.equal(crawlCount, 4, 'Subsequent view-state change without new file events must not crawl again');

    // 4. Switching run via selectContext syncs editor-title "View Raw Markdown" (which passes original doc1.uri!)
    await panel1.sendFromWebview({ type: 'selectContext', contextDir: run2 });
    mockHost.executedCommands.length = 0;
    await mockHost.vscodeApi.commands.executeCommand('weavemx.viewRawMarkdown', doc1.uri);
    const rawOpenCalls = mockHost.executedCommands.filter((c) => c.id === 'vscode.openWith' && c.args[1] === 'default');
    assert.equal(rawOpenCalls.length, 1);
    assert.equal(
      path.resolve(rawOpenCalls[0].args[0].fsPath),
      path.resolve(weave2),
      'Editor-title View Raw Markdown must open the selected run weave.md rather than stale initial tab URI'
    );

    // 5. Disposing all viewer panels clears getActiveTargetUri() to null
    assert.equal(path.resolve(activatedProvider.getActiveTargetUri().fsPath), path.resolve(weave2));
    panel1.disposePanel();
    assert.equal(activatedProvider.getActiveTargetUri(), null, 'Disposing last panel must clear _activeTargetUri');

    // 6. weavemx.openViewer refuses to force non-weave.md files (e.g. package.json) into weavemx.viewer
    mockHost.executedCommands.length = 0;
    mockHost.vscodeApi.window.activeTextEditor = { document: { uri: mockHost.vscodeApi.Uri.file(nonWeavePkg) } };
    dialogResult = null;
    await mockHost.vscodeApi.commands.executeCommand('weavemx.openViewer');
    assert.equal(
      mockHost.executedCommands.some((c) => c.id === 'vscode.openWith' && c.args[1] === 'weavemx.viewer'),
      false,
      'weavemx.openViewer must never open package.json in weavemx.viewer'
    );
    assert.equal(warnings.length, 1);

    // Even when passed a non-weave.md URI explicitly, openViewer blocks it unless file picker selects weave.md
    dialogResult = [mockHost.vscodeApi.Uri.file(nonWeavePkg)];
    await mockHost.vscodeApi.commands.executeCommand('weavemx.openViewer', mockHost.vscodeApi.Uri.file(nonWeavePkg));
    assert.equal(
      mockHost.executedCommands.some((c) => c.id === 'vscode.openWith' && c.args[1] === 'weavemx.viewer'),
      false
    );

    // Picking a valid weave.md in showOpenDialog opens it in weavemx.viewer
    dialogResult = [mockHost.vscodeApi.Uri.file(weave2)];
    await mockHost.vscodeApi.commands.executeCommand('weavemx.openViewer');
    const pickedOpen = mockHost.executedCommands.find((c) => c.id === 'vscode.openWith' && c.args[1] === 'weavemx.viewer');
    assert.ok(pickedOpen);
    assert.equal(path.resolve(pickedOpen.args[0].fsPath), path.resolve(weave2));
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});
