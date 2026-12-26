import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
import { isPathWithinRoot, resolveSafeMediaPath } from '../sidecars/panel/lib/input_verifier.mjs';
import { executeStatusUpdate, readStageAgents } from '../sidecars/panel/lib/status_tool.mjs';
import { buildSidecarIndexHtml, resolveHostTheme, serializeHostCssVariables } from '../sidecars/panel/lib/host_theme.mjs';
import { resolveSafeWorkspaceRoot, resolveEffectiveWorkspace, getAllContextDirs, evaluatePipelineStages } from '../sidecars/panel/lib/pipeline.mjs';
import { weaveInit, weaveUpdate, weaveVerify, weaveRead, writeStatusFileAtomic } from '../src/status_manager.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Security Hygiene (#18) - .gitignore excludes secrets, local Solony runtime state, and temp/bytecode files', () => {
  const gitignorePath = path.join(REPO_ROOT, '.gitignore');
  assert.equal(fs.existsSync(gitignorePath), true, '.gitignore must exist at repository root');
  const content = fs.readFileSync(gitignorePath, 'utf8');

  const requiredPatterns = [
    'node_modules/',
    'runs/',
    'output/',
    'tmp/',
    '.solony/',
    '.env',
    '.env.*',
    '*.pem',
    '*.key',
    '*.pfx',
    'id_rsa*',
    '__pycache__/',
    '*.py[cod]'
  ];

  for (const pat of requiredPatterns) {
    assert.equal(
      content.includes(pat),
      true,
      `.gitignore must include exclusion pattern '${pat}'`
    );
  }
});

test('Security Hygiene (#18) - Tracked repository files contain zero secrets, private keys, or hardcoded local user paths', () => {
  const trackedRaw = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' });
  const trackedFiles = trackedRaw.split(/\r?\n/).filter(Boolean);
  assert.ok(trackedFiles.length > 0, 'Repository must have tracked files');

  const forbiddenPathRegex = /(^|\/)\.env(\.|$)|\.(pem|key|pfx|p12|pyc)$|(^|\/)id_(rsa|ed25519)|^\.solony\//i;
  const secretContentRegex = /\b(AIza[0-9A-Za-z\-_]{20,}|gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,}|sk-[A-Za-z0-9\-_]{20,}|lin_api_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
  const localUserPathRegex = /(?:[A-Za-z]:[/\\]+Users[/\\]+(?![.\s])|\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+)/;

  for (const rel of trackedFiles) {
    assert.equal(
      forbiddenPathRegex.test(rel),
      false,
      `Forbidden sensitive or runtime file tracked in git: ${rel}`
    );

    if (rel === 'tests/test_security_audit.mjs') continue;

    const abs = path.join(REPO_ROOT, rel);
    const buf = fs.readFileSync(abs);
    if (buf.subarray(0, 4096).includes(0)) continue;

    const text = buf.toString('utf8');
    assert.equal(
      secretContentRegex.test(text),
      false,
      `Potential secret or private key header detected in ${rel}`
    );
    assert.equal(
      localUserPathRegex.test(text),
      false,
      `Hardcoded local user directory path detected in ${rel}`
    );
  }
});

test('Sidecar Security (#18) - RuntimeTracker.formatHumanLogBody escapes HTML in log lines, slugs, and progress notes', () => {
  const trackerPath = path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'runtime_tracker.js');
  const code = fs.readFileSync(trackerPath, 'utf8');
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(code, context);
  const { RuntimeTracker } = context.window;

  const maliciousBody = [
    '<img src=x onerror="alert(1)">',
    '- 2026-10-15T10:00:00.000Z: `in_progress/<script>alert(2)</script>` - Reviewing <svg onload="alert(3)">'
  ].join('\n');

  const html = RuntimeTracker.formatHumanLogBody(maliciousBody, Date.parse('2026-10-15T10:00:05.000Z'));
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<script\b/i);
  assert.doesNotMatch(html, /<svg\b/i);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(html, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
  assert.match(html, /&lt;svg onload=&quot;alert\(3\)&quot;&gt;/);
});

test('Sidecar Security (#18) - executeStatusUpdate blocks path traversal in show, stage, and agent parameters', () => {
  const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-sec-ws-'));
  fs.mkdirSync(path.join(tmpWs, 'runs'), { recursive: true });
  try {
    assert.throws(
      () => executeStatusUpdate({ show: '../escape', stage: 'stage01_init', agent: 'writer', status: 'in_progress' }, tmpWs),
      /CRITICAL: Path traversal detected in show parameter/
    );
    assert.throws(
      () => executeStatusUpdate({ show: 'valid_run', stage: '../../escape', agent: 'writer', status: 'in_progress' }, tmpWs),
      /CRITICAL: Path traversal detected in stage parameter/
    );
    assert.throws(
      () => executeStatusUpdate({ show: 'valid_run', stage: 'stage01_init', agent: '../../../escape', status: 'in_progress' }, tmpWs),
      /CRITICAL: Path traversal detected in agent parameter/
    );

    const ok = executeStatusUpdate(
      { show: 'valid_run', stage: 'stage01_init', agent: 'act_1/writer', status: 'in_progress' },
      tmpWs
    );
    assert.equal(isPathWithinRoot(ok.filePath, tmpWs, false), true);
  } finally {
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('Sidecar Security (#18) - resolveSafeMediaPath serves in-workspace media and blocks outside-workspace traversal', () => {
  const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-sec-media-'));
  const wsDir = path.join(tmpParent, 'workspace');
  const outsideFile = path.join(tmpParent, 'secret.png');
  const ctxDir = path.join(wsDir, 'runs', 'demo_run');
  const agentDir = path.join(ctxDir, 'stage02_pub', 'agents', 'illustrator');

  fs.mkdirSync(agentDir, { recursive: true });
  const validImg = path.join(agentDir, 'illustration.png');
  fs.writeFileSync(validImg, 'PNG_STUB', 'utf8');
  fs.writeFileSync(outsideFile, 'OUTSIDE_SECRET', 'utf8');

  try {
    // Happy paths: nested lookup inside contextDir and explicit in-workspace absolute path
    assert.equal(resolveSafeMediaPath('illustration.png', wsDir, ctxDir), validImg);
    assert.equal(resolveSafeMediaPath(validImg, wsDir, ctxDir), validImg);
    assert.equal(resolveSafeMediaPath('missing.png', wsDir, ctxDir), null);

    // Guard paths: relative traversal and arbitrary host absolute path outside workspaceRoot
    assert.throws(
      () => resolveSafeMediaPath('../../../secret.png', wsDir, ctxDir),
      (err) => err && err.code === 'FORBIDDEN_PATH'
    );
    assert.throws(
      () => resolveSafeMediaPath(outsideFile, wsDir, ctxDir),
      (err) => err && err.code === 'FORBIDDEN_PATH'
    );
  } finally {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  }
});

test('Sidecar Security (#41) - AgentPanel escapes frontmatter chip fields and standalone formatHumanLogBody fallback while preserving deliverable button chips', () => {
  const agentPanelPath = path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'agent_panel.js');
  const code = fs.readFileSync(agentPanelPath, 'utf8');
  // Load without RuntimeTracker to verify standalone formatHumanLogBody fallback escaping
  const standaloneCtx = { window: {}, console };
  vm.createContext(standaloneCtx);
  vm.runInContext(code, standaloneCtx);
  const { AgentPanel } = standaloneCtx.window;

  assert.match(AgentPanel.getShowrunnerChip({ total_acts: '<img src=x onerror=1>', total_segments: '<b>2</b>' }), /&lt;img src=x onerror=1&gt; Acts/);
  assert.match(AgentPanel.getSourcerChip({ progress: '<svg onload=1>' }), /&lt;svg onload=1&gt; Verified/);
  assert.match(AgentPanel.getAgentValueChip({ words: '<script>alert(1)</script>' }), /&lt;script&gt;alert\(1\)&lt;\/script&gt; words/);
  assert.match(AgentPanel.formatHumanLogBody('<img src=x onerror="alert(9)">'), /&lt;img src=x onerror=&quot;alert\(9\)&quot;&gt;/);

  AgentPanel.expandedCards.add('card_s1_writer');
  const container = { innerHTML: '', querySelectorAll: () => [] };
  AgentPanel.render(container, {
    stages: [
      {
        num: 1,
        name: 'Editorial',
        nodes: [
          {
            type: 'agent',
            id: 'writer',
            name: 'writer',
            frontmatter: { status: 'in_progress', outputs: [], words: '<img src=x onerror="alert(1)">' },
            body: '<script>alert(2)</script>'
          },
          {
            type: 'agent',
            id: 'publisher',
            name: 'publisher',
            frontmatter: { status: 'completed', outputs: ['article.md'] },
            body: ''
          }
        ]
      }
    ]
  });

  assert.doesNotMatch(container.innerHTML, /<img\b/i);
  assert.doesNotMatch(container.innerHTML, /<script\b/i);
  assert.match(container.innerHTML, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; words/);
  assert.match(container.innerHTML, /data-deliverable-toggle="card_s1_publisher"/);
});

test('Sidecar Security (#41) - buildSidecarIndexHtml injects nonce-protected Content-Security-Policy and matching script nonces', () => {
  const rawIndex = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'index.html'), 'utf8');
  const hostTheme = resolveHostTheme({ userSettings: { themeMode: 'dark' } }, null);
  const rendered = buildSidecarIndexHtml(rawIndex, hostTheme, 'abcdef0123456789abcdef0123456789');

  assert.match(rendered, /<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'self' 'nonce-abcdef0123456789abcdef0123456789';"/);
  assert.doesNotMatch(rendered, /gstatic\.com/);
  assert.match(rendered, /<link rel="stylesheet" href="tailwind\.css">/);
  assert.match(rendered, /<script id="agy-host-theme-meta" nonce="abcdef0123456789abcdef0123456789">/);
  assert.match(rendered, /<script nonce="abcdef0123456789abcdef0123456789">\s*\(function\(\)/);
  assert.throws(() => buildSidecarIndexHtml(''), /CRITICAL: rawHtml must be a non-empty HTML string/);
});

test('Sidecar Security (#44) - resolveSafeWorkspaceRoot rejects root/unmarked directories, status_tool preserves conversation_id & escapes YAML, and CSS sanitizers block url()', () => {
  const tmpParent = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue44-'));
  const defaultWs = path.join(tmpParent, 'default_ws');
  const validExtWs = path.join(tmpParent, 'valid_ext_ws');
  const unmarkedDir = path.join(tmpParent, 'unmarked_random_dir');
  fs.mkdirSync(path.join(defaultWs, 'runs'), { recursive: true });
  fs.mkdirSync(path.join(validExtWs, 'runs'), { recursive: true });
  fs.mkdirSync(unmarkedDir, { recursive: true });

  try {
    const fsRoot = path.parse(defaultWs).root;
    assert.equal(resolveSafeWorkspaceRoot(defaultWs, pathToFileURL(fsRoot).href), path.resolve(defaultWs));
    assert.equal(resolveSafeWorkspaceRoot(defaultWs, pathToFileURL(unmarkedDir).href), path.resolve(defaultWs));
    assert.equal(resolveSafeWorkspaceRoot(defaultWs, pathToFileURL(validExtWs).href), path.resolve(validExtWs));

    // Preserves conversation_id, escapes quotes in strings, and blocks injected metadata keys
    const uuid = '11111111-2222-4333-8444-555555555555';
    executeStatusUpdate(
      {
        show: 'run_44',
        stage: 'stage01_init',
        agent: 'writer',
        status: 'in_progress',
        metadata: { conversation_id: uuid, note: 'quote "here" safe' }
      },
      defaultWs
    );
    const second = executeStatusUpdate(
      { show: 'run_44', stage: 'stage01_init', agent: 'writer', status: 'completed', content: 'Done' },
      defaultWs
    );
    assert.equal(second.frontmatter.conversation_id, uuid);
    assert.equal(second.frontmatter.note, 'quote "here" safe');

    const agents = readStageAgents('run_44', 'stage01_init', defaultWs);
    assert.equal(agents.writer.frontmatter.conversation_id, uuid);
    assert.equal(agents.writer.frontmatter.note, 'quote "here" safe');

    assert.throws(
      () => executeStatusUpdate({ show: 'run_44', stage: 'stage01_init', agent: 'writer', metadata: { 'bad\nkey': 'x' } }, defaultWs),
      /CRITICAL: Invalid metadata key/
    );
    assert.throws(
      () => executeStatusUpdate({ show: 'run_44', stage: 'stage01_init', agent: 'writer', status: 'in_progress\ninjected: 1' }, defaultWs),
      /CRITICAL: status must not contain newlines/
    );

    // Rejects url(...) in CSS variables
    const serializedCss = serializeHostCssVariables({
      '--background': '#131316',
      '--leak': 'url(https://attacker.invalid/leak)'
    });
    assert.match(serializedCss, /--background: #131316;/);
    assert.doesNotMatch(serializedCss, /--leak/);
  } finally {
    fs.rmSync(tmpParent, { recursive: true, force: true });
  }
});

test('Symlink Containment & Atomic Writes (#59) - blocks dangling symlink escapes, symlinked weave.md clobbers, and sidecar symlink read disclosure', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-sec59-'));
  try {
    const wsDir = path.join(tmpBase, 'workspace');
    const outsideDir = path.join(tmpBase, 'outside');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // 1. Dangling symlink escaping root must fail isPathWithinRoot
    const danglingLink = path.join(wsDir, 'dangling_out.md');
    fs.symlinkSync(path.join(outsideDir, 'nonexistent_created_later.md'), danglingLink);
    assert.equal(isPathWithinRoot(danglingLink, wsDir, false), false, 'Dangling symlink to outside target must be rejected');

    // In-root dangling symlink must remain allowed
    const inRootDangling = path.join(wsDir, 'in_root_dangling.md');
    fs.symlinkSync(path.join(wsDir, 'sub', 'future.md'), inRootDangling);
    assert.equal(isPathWithinRoot(inRootDangling, wsDir, false), true, 'In-root dangling symlink must remain allowed');

    // Symlink loop must terminate and return false
    const loopA = path.join(wsDir, 'loopA');
    const loopB = path.join(wsDir, 'loopB');
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
    assert.equal(isPathWithinRoot(loopA, wsDir, false), false, 'Symlink cycle must return false safely');

    // 2. Symlinked weave.md rejected in weaveInit, weaveUpdate, weaveVerify, weaveRead, and executeStatusUpdate
    const secretFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(secretFile, 'TOP_SECRET_HOST_CONTENT', 'utf8');

    const agentDir = path.join(wsDir, 'runs', 'show_01', 'stage01_setup', 'agents', 'writer');
    fs.mkdirSync(agentDir, { recursive: true });
    const symlinkWeave = path.join(agentDir, 'weave.md');
    fs.symlinkSync(secretFile, symlinkWeave);

    assert.throws(() => weaveInit(agentDir), /Refusing to access symlinked weave\.md/);
    assert.throws(() => weaveUpdate(agentDir, 'in_progress', 'hack'), /Refusing to access symlinked weave\.md/);
    assert.throws(() => weaveVerify(agentDir), /Refusing to access symlinked weave\.md/);
    assert.throws(() => weaveRead(agentDir), /Refusing to access symlinked weave\.md/);
    assert.equal(fs.readFileSync(secretFile, 'utf8'), 'TOP_SECRET_HOST_CONTENT', 'External target file must remain untouched');

    // executeStatusUpdate also rejects symlinked weave.md
    assert.throws(
      () => executeStatusUpdate({ show: 'show_01', stage: 'stage01_setup', agent: 'writer', status: 'in_progress' }, wsDir),
      /Refusing to access symlinked/
    );
    assert.equal(fs.readFileSync(secretFile, 'utf8'), 'TOP_SECRET_HOST_CONTENT');

    // 3. Sidecar scanAgentsDir & evaluatePipelineStages do not leak symlinked weave.md body
    const scanned = readStageAgents('show_01', 'stage01_setup', wsDir);
    assert.equal(scanned.writer, undefined, 'Symlinked weave.md must be ignored by readStageAgents');
    assert.deepEqual(scanned._nodes, [], 'Symlinked weave.md must produce zero agent nodes');
    const stages = evaluatePipelineStages(path.join(wsDir, 'runs', 'show_01'), wsDir);
    assert.equal(JSON.stringify(stages).includes('TOP_SECRET_HOST_CONTENT'), false);

    // 4. Atomic write helper writes weave.md cleanly with zero leftover .tmp files
    fs.unlinkSync(symlinkWeave);
    weaveInit(agentDir, { status: 'initialized' });
    weaveUpdate(agentDir, 'in_progress', 'Drafting content');
    const entries = fs.readdirSync(agentDir);
    assert.deepEqual(entries, ['weave.md'], 'Atomic write must leave zero .weave.md.tmp.* files');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('Workspace Root Escalation Guards (#60) - blocks $HOME workspaceUri, runs-named workspace parent escape, unverified worktrees, and standalone weave.md escalation', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-sec60-'));
  try {
    const defaultWs = path.join(tmpBase, 'default_ws');
    fs.mkdirSync(defaultWs, { recursive: true });

    // 1. resolveSafeWorkspaceRoot rejects os.homedir() even if markers like .claude/.cursor exist
    const homeUri = pathToFileURL(os.homedir()).href;
    assert.equal(resolveSafeWorkspaceRoot(defaultWs, homeUri), path.resolve(defaultWs));

    // 2. resolveEffectiveWorkspace never steps above workspaceDir when workspaceDir is named 'runs' or 'output'
    const runsNamedWs = path.join(tmpBase, 'runs');
    const subShow = path.join(runsNamedWs, 'sub_project');
    fs.mkdirSync(subShow, { recursive: true });
    assert.equal(
      path.resolve(resolveEffectiveWorkspace(runsNamedWs, subShow)),
      path.resolve(runsNamedWs),
      'Workspace named runs must not escalate to parent directory'
    );

    // 3. getAllContextDirs ignores symlinked worktrees escaping workspace and unverified .git/worktrees pointers
    const outsideWt = path.join(tmpBase, 'outside_wt');
    fs.mkdirSync(path.join(outsideWt, 'runs', 'secret_run', 'stage01_setup'), { recursive: true });
    fs.mkdirSync(path.join(defaultWs, 'worktrees'), { recursive: true });
    fs.symlinkSync(outsideWt, path.join(defaultWs, 'worktrees', 'escaped_wt'));

    fs.mkdirSync(path.join(defaultWs, '.git', 'worktrees', 'spoofed'), { recursive: true });
    fs.writeFileSync(
      path.join(defaultWs, '.git', 'worktrees', 'spoofed', 'gitdir'),
      `${path.join(outsideWt, '.git')}\n`,
      'utf8'
    );
    const discovered = getAllContextDirs(defaultWs);
    assert.equal(discovered.some((d) => d.id === 'secret_run'), false);

    // 4. VS Code extension inferContextAndWorkspace scopes standalone weave.md to docDir (never $HOME, /, or unrelated workspace)
    const { createRequire } = await import('node:module');
    const req = createRequire(import.meta.url);
    const extMod = req('../extensions/vscode-viewer/extension.js');
    const { inferLookupRoots } = await import('../src/path_resolver.mjs');

    const standaloneHomeDoc = path.join(os.homedir(), 'Downloads', 'weave.md');
    const resNoWs = extMod.inferContextAndWorkspace(standaloneHomeDoc, null, inferLookupRoots);
    assert.equal(resNoWs.workspaceRoot, path.join(os.homedir(), 'Downloads'));
    assert.notEqual(resNoWs.workspaceRoot, path.resolve(os.homedir()));

    const unrelatedWs = path.join(tmpBase, 'unrelated_open_project');
    fs.mkdirSync(unrelatedWs, { recursive: true });
    const resUnrelated = extMod.inferContextAndWorkspace(standaloneHomeDoc, unrelatedWs, inferLookupRoots);
    assert.equal(resUnrelated.workspaceRoot, path.join(os.homedir(), 'Downloads'));

    const tmpRootDoc = path.join(path.parse(tmpBase).root, 'tmp', 'weave.md');
    const resTmp = extMod.inferContextAndWorkspace(tmpRootDoc, null, inferLookupRoots);
    assert.notEqual(resTmp.workspaceRoot, path.parse(tmpBase).root);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});


