import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const workspaceRoot = path.resolve(__dirname, '..');

const inputVerifierPath = path.resolve(__dirname, '..', 'sidecars', 'panel', 'lib', 'input_verifier.mjs');
const { checkAgentInputs, getMediaType, getMediaMimeType, resolveAgentOutputs, resolveSafeMediaPath, readMediaSlice, MAX_TEXT_OUTPUT_PREVIEW_BYTES } = await import(`file://${inputVerifierPath.replace(/\\/g, '/')}`);
const pipelinePath = path.resolve(__dirname, '..', 'sidecars', 'panel', 'lib', 'pipeline.mjs');
const { resolveEffectiveWorkspace } = await import(`file://${pipelinePath.replace(/\\/g, '/')}`);

const testDir = path.join(workspaceRoot, 'tmp', 'test_input_verifier');
const dummyAgentDir = path.join(testDir, 'runs', 'show_test', 'stage01', 'agents', 'test_agent');
const dummyPromptsDir = path.join(testDir, 'prompts', 'personas');

test.before(() => {
  fs.mkdirSync(dummyAgentDir, { recursive: true });
  fs.mkdirSync(dummyPromptsDir, { recursive: true });
  fs.writeFileSync(path.join(dummyPromptsDir, 'persona_alpha.md'), '# Persona Alpha', 'utf-8');
  fs.writeFileSync(path.join(dummyPromptsDir, 'persona_beta.md'), '# Persona Beta', 'utf-8');
});

test.after(() => {
  if (fs.existsSync(testDir)) {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
});

test('checkAgentInputs - Happy Path: resolves inputs using ${PROJECT_DIR} wildcard pattern', () => {
  const inputs = ['persona_*.md: ${PROJECT_DIR}/prompts/personas/*.md'];
  const result = checkAgentInputs(dummyAgentDir, inputs, testDir, 'show_test');

  assert.equal(result.length, 1);
  assert.equal(result[0].isWildcard, true);
  assert.equal(result[0].exists, true);
  assert.equal(result[0].count, 2);
});

test('checkAgentInputs - Failure Path 1: throws TypeError when agentDir is invalid or missing', () => {
  assert.throws(
    () => checkAgentInputs('', ['test.md'], testDir, 'show_test'),
    {
      name: 'TypeError',
      message: 'CRITICAL: agentDir must be a non-empty string'
    }
  );

  assert.throws(
    () => checkAgentInputs(null, ['test.md'], testDir, 'show_test'),
    {
      name: 'TypeError',
      message: 'CRITICAL: agentDir must be a non-empty string'
    }
  );
});

test('checkAgentInputs - Failure Path 2: non-existent file returns exists=false and count=0', () => {
  const inputs = ['missing: ${PROJECT_DIR}/prompts/personas/non_existent_*.md'];
  const result = checkAgentInputs(dummyAgentDir, inputs, testDir, 'show_test');

  assert.equal(result.length, 1);
  assert.equal(result[0].isWildcard, true);
  assert.equal(result[0].exists, false);
  assert.equal(result[0].count, 0);
});

test('checkAgentInputs - Strict Single-Root Resolution: bare filenames only resolve in agentDir and never fall back to runDir or workspaceRoot', () => {
  const runDir = path.join(testDir, 'runs', 'show_test');
  fs.writeFileSync(path.join(runDir, '01_setup.md'), '# Run Setup', 'utf-8');
  fs.writeFileSync(path.join(dummyAgentDir, 'local_input.md'), '# Local Input', 'utf-8');

  const inputs = [
    'local_input.md',
    '01_setup.md',
    'prompts/personas/persona_alpha.md',
    'Run Setup: ${RUN_DIR}/01_setup.md'
  ];
  const result = checkAgentInputs(dummyAgentDir, inputs, testDir, 'show_test');

  assert.equal(result.length, 4);
  assert.equal(result[0].exists, true);
  assert.equal(result[0].count, 1);
  // Bare filename in runDir must NOT resolve without ${RUN_DIR}/
  assert.equal(result[1].exists, false);
  assert.equal(result[1].count, 0);
  // Bare relative path in workspaceRoot must NOT resolve without ${PROJECT_DIR}/
  assert.equal(result[2].exists, false);
  assert.equal(result[2].count, 0);
  // Explicit ${RUN_DIR}/ resolves cleanly
  assert.equal(result[3].exists, true);
  assert.equal(result[3].count, 1);
});

test('getMediaType & getMediaMimeType - Happy Path: classifies image, audio, and video files and resolves MIME types', () => {
  assert.equal(getMediaType('cover.png'), 'image');
  assert.equal(getMediaType('photo.JPG'), 'image');
  assert.equal(getMediaType('episode.mp3'), 'audio');
  assert.equal(getMediaType('voice.wav'), 'audio');
  assert.equal(getMediaType('trailer.mp4'), 'video');
  assert.equal(getMediaType('clip.webm'), 'video');
  assert.equal(getMediaType('notes.md'), null);

  assert.equal(getMediaMimeType('cover.png'), 'image/png');
  assert.equal(getMediaMimeType('episode.mp3'), 'audio/mpeg');
  assert.equal(getMediaMimeType('trailer.mp4'), 'video/mp4');
  assert.equal(getMediaMimeType('notes.md'), null);
});

test('getMediaType & getMediaMimeType - Failure Path 1: throws TypeError on empty or non-string filePath', () => {
  assert.throws(() => getMediaType(''), /CRITICAL: filePath must be a non-empty string/);
  assert.throws(() => getMediaType(null), /CRITICAL: filePath must be a non-empty string/);
  assert.throws(() => getMediaMimeType(''), /CRITICAL: filePath must be a non-empty string/);
  assert.throws(() => getMediaMimeType(undefined), /CRITICAL: filePath must be a non-empty string/);
});

test('resolveAgentOutputs - Happy Path: populates mediaType and filePath for image, audio, and video outputs', () => {
  fs.writeFileSync(path.join(dummyAgentDir, 'banner.png'), 'PNG_DATA', 'utf-8');
  fs.writeFileSync(path.join(dummyAgentDir, 'jingle.mp3'), 'MP3_DATA', 'utf-8');
  fs.writeFileSync(path.join(dummyAgentDir, 'intro.mp4'), 'MP4_DATA', 'utf-8');

  const res = resolveAgentOutputs(dummyAgentDir, ['banner.png: ${RUN_DIR}/01_banner.png', 'jingle.mp3', 'intro.mp4'], testDir, 'show_test', 'stage01');
  assert.equal(res.outputItems.length, 3);
  assert.equal(res.outputItems[0].name, 'banner.png');
  assert.equal(res.outputItems[0].mediaType, 'image');
  assert.ok(res.outputItems[0].filePath.endsWith('/banner.png'));
  assert.equal(res.outputItems[1].mediaType, 'audio');
  assert.ok(res.outputItems[1].filePath.endsWith('/jingle.mp3'));
  assert.equal(res.outputItems[2].mediaType, 'video');
  assert.ok(res.outputItems[2].filePath.endsWith('/intro.mp4'));
});

test('resolveAgentOutputs - Failure Path: throws TypeError on invalid dir and sets filePath=null for missing media', () => {
  assert.throws(() => resolveAgentOutputs('', ['a.png'], testDir, 'show_test', 'stage01'), /CRITICAL: dir must be a non-empty string/);
  const missing = resolveAgentOutputs(dummyAgentDir, ['missing_video.mp4'], testDir, 'show_test', 'stage01');
  assert.equal(missing.outputItems.length, 1);
  assert.equal(missing.outputItems[0].exists, false);
  assert.equal(missing.outputItems[0].mediaType, 'video');
  assert.equal(missing.outputItems[0].filePath, null);
});

test('Git Worktree Media Resolution (Issue #34): resolveEffectiveWorkspace + resolveSafeMediaPath serves worktree media and blocks boundary escapes', () => {
  const mainWs = path.join(testDir, 'ext_workspace');
  const wtRoot = path.join(mainWs, '.solony', 'worktrees', 'feat-media-wt');
  const wtContextDir = path.join(wtRoot, 'runs', 'show_wt');
  const wtAgentDir = path.join(wtContextDir, 'stage01_art', 'agents', 'illustrator');
  const outsideFile = path.join(testDir, 'outside_secret.png');

  fs.mkdirSync(wtAgentDir, { recursive: true });
  const wtImage = path.join(wtAgentDir, 'poster.png');
  fs.writeFileSync(wtImage, 'PNG_WT_DATA', 'utf-8');
  fs.writeFileSync(outsideFile, 'SECRET_DATA', 'utf-8');

  // resolveEffectiveWorkspace maps the worktree run dir to the worktree root
  const effectiveWs = resolveEffectiveWorkspace(mainWs, wtContextDir);
  assert.equal(path.resolve(effectiveWs), path.resolve(wtRoot));

  // Happy Paths: absolute path, worktree-relative path, and bare filename all resolve inside effectiveWs
  assert.equal(resolveSafeMediaPath(wtImage, effectiveWs, wtContextDir), wtImage);
  assert.equal(
    resolveSafeMediaPath('runs/show_wt/stage01_art/agents/illustrator/poster.png', effectiveWs, wtContextDir),
    wtImage
  );
  assert.equal(resolveSafeMediaPath('poster.png', effectiveWs, wtContextDir), wtImage);
  assert.equal(resolveSafeMediaPath('does_not_exist.png', effectiveWs, wtContextDir), null);

  // Guard Paths: traversal outside worktree boundary and arbitrary external paths throw FORBIDDEN_PATH
  assert.throws(
    () => resolveSafeMediaPath('../../../../outside_secret.png', effectiveWs, wtContextDir),
    (err) => err && err.code === 'FORBIDDEN_PATH'
  );
  assert.throws(
    () => resolveSafeMediaPath(outsideFile, effectiveWs, wtContextDir),
    (err) => err && err.code === 'FORBIDDEN_PATH'
  );

  // Sidecar /api/media handler wires resolveEffectiveWorkspace(ws, contextDir) into resolveSafeMediaPath
  const mainMjs = fs.readFileSync(path.resolve(__dirname, '..', 'sidecars', 'panel', 'main.mjs'), 'utf-8');
  assert.match(mainMjs, /const effectiveWs = resolveEffectiveWorkspace\(ws,\s*contextDir\);[\s\S]*?resolveSafeMediaPath\(rawPath,\s*effectiveWs,\s*contextDir\)/);
});

test('Workspace Boundary Containment (Issue #42): resolveAgentOutputs and checkAgentInputs block ../ and absolute host reads outside workspaceRoot', () => {
  const isolatedParent = path.join(testDir, 'issue42_sandbox');
  const wsDir = path.join(isolatedParent, 'workspace');
  const agentDir = path.join(wsDir, 'runs', 'ctx_1', 'stage01_draft', 'agents', 'writer');
  const outsideSecret = path.join(isolatedParent, 'outside_secret.md');

  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'draft.md'), '# Safe In-Workspace Draft', 'utf-8');
  fs.writeFileSync(outsideSecret, 'TOP_SECRET_HOST_CONTENT', 'utf-8');

  // Legitimate local output continues resolving normally
  const safeRes = resolveAgentOutputs(agentDir, ['draft.md'], wsDir, 'ctx_1', 'stage01_draft');
  assert.equal(safeRes.deliverableContent, '# Safe In-Workspace Draft');
  assert.equal(safeRes.outputItems[0].exists, true);

  // Relative traversal, wildcard traversal, and absolute paths outside wsDir must never be read
  const blockedRel = resolveAgentOutputs(agentDir, ['../../../../../../outside_secret.md'], wsDir, 'ctx_1', 'stage01_draft');
  assert.equal(blockedRel.deliverableContent, null);
  assert.equal(blockedRel.outputItems[0].exists, false);
  assert.equal(blockedRel.outputItems[0].filePath, null);

  const blockedAbs = resolveAgentOutputs(agentDir, [outsideSecret], wsDir, 'ctx_1', 'stage01_draft');
  assert.equal(blockedAbs.deliverableContent, null);
  assert.equal(blockedAbs.outputItems[0].exists, false);

  const blockedGlob = resolveAgentOutputs(agentDir, ['../../../../../../*.md'], wsDir, 'ctx_1', 'stage01_draft');
  assert.equal(blockedGlob.deliverableContent, null);
  assert.equal(blockedGlob.outputItems[0].exists, false);

  // checkAgentInputs also refuses to leak existence/counts of files outside wsDir
  const inputChecks = checkAgentInputs(
    agentDir,
    ['draft.md', '../../../../../../outside_secret.md', outsideSecret, '../../../../../../*.md'],
    wsDir,
    'ctx_1'
  );
  assert.equal(inputChecks[0].exists, true);
  assert.equal(inputChecks[1].exists, false);
  assert.equal(inputChecks[1].count, 0);
  assert.equal(inputChecks[2].exists, false);
  assert.equal(inputChecks[3].exists, false);
  assert.equal(inputChecks[3].count, 0);
});

test('Input Verifier Resilience, Bounded Text Previews, SVG Binary Summary & Async Range Media (Issue #69)', async () => {
  const caseDir = path.join(testDir, 'issue69_case');
  const standaloneAgent = path.join(caseDir, 'standalone_agent');
  fs.mkdirSync(standaloneAgent, { recursive: true });

  // 1. checkAgentInputs never crashes on empty string, malformed alias, unresolvable ${RUN_DIR}, or dangling symlink
  const danglingLink = path.join(standaloneAgent, 'broken_link.md');
  fs.symlinkSync(path.join(standaloneAgent, 'missing_target.md'), danglingLink);
  const checks = checkAgentInputs(
    standaloneAgent,
    ['', '   ', 'BrokenAlias: ', '${RUN_DIR}/01_setup.md', 'broken_link.md'],
    null,
    null
  );
  assert.equal(checks.length, 5);
  assert.equal(checks.every((c) => c.exists === false && c.count === 0), true);

  // 2. .svg outputs return concise [Media/Binary file: ...] summary rather than raw XML dump
  const svgFile = path.join(standaloneAgent, 'diagram.svg');
  fs.writeFileSync(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>', 'utf-8');
  const svgOut = resolveAgentOutputs(standaloneAgent, ['diagram.svg'], caseDir, null, null);
  assert.equal(svgOut.outputItems[0].exists, true);
  assert.equal(svgOut.outputItems[0].mediaType, 'image');
  assert.match(svgOut.deliverableContent, /^\[Media\/Binary file: diagram\.svg/);

  // 3. Large text outputs (>256 KB) are capped cleanly with truncation notice
  const bigFile = path.join(standaloneAgent, 'huge.jsonl');
  fs.writeFileSync(bigFile, 'x'.repeat(MAX_TEXT_OUTPUT_PREVIEW_BYTES + 8192), 'utf-8');
  const bigOut = resolveAgentOutputs(standaloneAgent, ['huge.jsonl'], caseDir, null, null);
  assert.equal(bigOut.outputItems[0].exists, true);
  assert.match(bigOut.deliverableContent, /\[Truncated output preview /);
  assert.ok(Buffer.byteLength(bigOut.deliverableContent, 'utf8') < MAX_TEXT_OUTPUT_PREVIEW_BYTES + 256);

  // 4. readMediaSlice supports full 200 reads, 206 HTTP Range requests, 416 invalid ranges, and auto-capped slices
  const mediaBin = path.join(standaloneAgent, 'clip.mp4');
  fs.writeFileSync(mediaBin, Buffer.from('0123456789ABCDEFGHIJ'));

  const fullSlice = await readMediaSlice(mediaBin, null);
  assert.equal(fullSlice.status, 200);
  assert.equal(fullSlice.buffer.toString('utf8'), '0123456789ABCDEFGHIJ');
  assert.equal(fullSlice.headers['Accept-Ranges'], 'bytes');

  const rangeSlice = await readMediaSlice(mediaBin, 'bytes=4-9');
  assert.equal(rangeSlice.status, 206);
  assert.equal(rangeSlice.buffer.toString('utf8'), '456789');
  assert.equal(rangeSlice.headers['Content-Range'], 'bytes 4-9/20');

  const badRange = await readMediaSlice(mediaBin, 'bytes=50-60');
  assert.equal(badRange.status, 416);

  const cappedAuto = await readMediaSlice(mediaBin, null, 8);
  assert.equal(cappedAuto.status, 206);
  assert.equal(cappedAuto.buffer.toString('utf8'), '01234567');
  assert.equal(cappedAuto.headers['Content-Range'], 'bytes 0-7/20');
});

test('Variable Substitution, Promoted Output Fallback & In-Context Relative Media Paths (Issue #78)', () => {
  const ws78 = path.join(testDir, 'issue78_ws');
  const run78 = path.join(ws78, 'runs', 'show_78');
  const s1Dir = path.join(run78, 'stage01_art');
  const s2Dir = path.join(run78, 'stage02_pub');
  const agent78 = path.join(s2Dir, 'agents', 'publisher');
  fs.mkdirSync(s1Dir, { recursive: true });
  fs.mkdirSync(agent78, { recursive: true });

  // Promoted output exists ONLY at ${RUN_DIR}/02_final.md (local copy absent)
  fs.writeFileSync(path.join(run78, '02_final.md'), '# Promoted Final Deliverable', 'utf-8');
  const bannerPath = path.join(s1Dir, 'banner.png');
  fs.writeFileSync(bannerPath, 'PNG_BANNER', 'utf-8');

  // 1. resolveAgentOutputs substitutes ${RUN_DIR} directly and falls back from <local> to promoted <target>
  const directVarRes = resolveAgentOutputs(agent78, ['${RUN_DIR}/02_final.md'], ws78, 'show_78', 'stage02_pub');
  assert.equal(directVarRes.outputItems[0].exists, true);
  assert.equal(directVarRes.deliverableContent, '# Promoted Final Deliverable');

  const boundFallbackRes = resolveAgentOutputs(agent78, ['final.md: ${RUN_DIR}/02_final.md'], ws78, 'show_78', 'stage02_pub');
  assert.equal(boundFallbackRes.outputItems[0].exists, true);
  assert.equal(boundFallbackRes.outputItems[0].name, 'final.md');
  assert.equal(boundFallbackRes.deliverableContent, '# Promoted Final Deliverable');

  // 2. resolveSafeMediaPath resolves valid '../stage01_art/banner.png' inside safeContextDir without false FORBIDDEN_PATH
  const resolvedBanner = resolveSafeMediaPath('../stage01_art/banner.png', ws78, run78);
  assert.equal(resolvedBanner, bannerPath);
  assert.equal(resolveSafeMediaPath('../stage01_art/missing.png', ws78, run78), null);
});

