import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inferLookupRoots, substitutePathVariables, resolveInputEntry, mergeOutputDeclarations, verifyOutputFiles, mirrorOutputFiles } from '../src/path_resolver.mjs';

test('substitutePathVariables - Happy Path: substitutes ${PROJECT_DIR}, ${RUN_DIR}, and ${AGENT_DIR}', () => {
  const roots = {
    workspaceRoot: 'C:/repo',
    contextDir: 'C:/repo/runs/show_01',
    agentDir: 'C:/repo/runs/show_01/stage01/agents/director'
  };

  const projectInput = substitutePathVariables('${PROJECT_DIR}/prompts/personas/*.md', roots);
  assert.equal(projectInput, 'C:/repo/prompts/personas/*.md');

  const runInput = substitutePathVariables('${RUN_DIR}/01_host.md', roots);
  assert.equal(runInput, 'C:/repo/runs/show_01/01_host.md');

  const agentInput = substitutePathVariables('${AGENT_DIR}/../architect/beats.md', roots);
  assert.equal(agentInput, 'C:/repo/runs/show_01/stage01/agents/director/../architect/beats.md');
});

test('substitutePathVariables - Happy Path 2: substitutes $VAR$ syntax', () => {
  const roots = {
    workspaceRoot: 'C:/repo',
    contextDir: 'C:/repo/runs/show_01',
    agentDir: 'C:/repo/runs/show_01/stage01/agents/director'
  };

  const runInput = substitutePathVariables('$RUN_DIR$/02_concept.md', roots);
  assert.equal(runInput, 'C:/repo/runs/show_01/02_concept.md');

  const projInput = substitutePathVariables('$PROJECT_DIR$/style.md', roots);
  assert.equal(projInput, 'C:/repo/style.md');
});

test('substitutePathVariables - Failure Path 1: invalid targetPath throws TypeError', () => {
  const roots = { workspaceRoot: 'C:/repo', contextDir: 'C:/repo/runs/show_01', agentDir: 'C:/repo/runs/show_01/agent' };
  assert.throws(() => substitutePathVariables(null, roots), {
    name: 'TypeError',
    message: /CRITICAL: targetPath must be a non-empty string\./
  });
  assert.throws(() => substitutePathVariables('', roots), {
    name: 'TypeError',
    message: /CRITICAL: targetPath must be a non-empty string\./
  });
  assert.throws(() => substitutePathVariables('   ', roots), {
    name: 'TypeError',
    message: /CRITICAL: targetPath must be a non-empty string\./
  });
});

test('substitutePathVariables - Failure Path 2: missing roots object throws TypeError', () => {
  assert.throws(() => substitutePathVariables('${RUN_DIR}/01.md', null), {
    name: 'TypeError',
    message: /CRITICAL: roots must be a non-null object\./
  });
});

test('substitutePathVariables - Failure Path 3: missing workspaceRoot when ${PROJECT_DIR} requested throws Error', () => {
  const roots = { workspaceRoot: null, contextDir: 'C:/repo/runs/show_01', agentDir: 'C:/repo/runs/show_01/agent' };
  assert.throws(() => substitutePathVariables('${PROJECT_DIR}/prompts/personas/*.md', roots), {
    name: 'Error',
    message: /CRITICAL: Unable to resolve \${PROJECT_DIR}; could not infer workspace root\./
  });
});

test('substitutePathVariables - Failure Path 4: missing contextDir when ${RUN_DIR} requested throws Error', () => {
  const roots = { workspaceRoot: 'C:/repo', contextDir: null, agentDir: 'C:/repo/agent' };
  assert.throws(() => substitutePathVariables('${RUN_DIR}/01_setup.md', roots), {
    name: 'Error',
    message: /CRITICAL: Unable to resolve \${RUN_DIR}; could not infer run context directory\./
  });
});

test('mergeOutputDeclarations & verifyOutputFiles - Happy Path: preserves <local>: <target> bindings and promotes 1-to-1, wildcard-to-dir, and wildcard-to-wildcard outputs', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-path-test-'));
  const runDir = path.join(workspaceRoot, 'runs', 'show_01');
  const agentDir = path.join(runDir, 'stage05_audio', 'agents', 'audio');
  const audioSubDir = path.join(agentDir, 'audio');
  fs.mkdirSync(audioSubDir, { recursive: true });

  fs.writeFileSync(path.join(agentDir, 'audio_manifest.md'), '# Manifest', 'utf-8');
  fs.writeFileSync(path.join(audioSubDir, 'segment_01_spoken.mp3'), 'MP3_1', 'utf-8');
  fs.writeFileSync(path.join(audioSubDir, 'segment_02_spoken.mp3'), 'MP3_2', 'utf-8');
  fs.writeFileSync(path.join(agentDir, 'segment_01.srt'), 'SRT_1', 'utf-8');

  const existing = [
    'audio_manifest.md: ${RUN_DIR}/05_audio_manifest.md',
    'audio/segment_*_spoken.mp3: ${RUN_DIR}/05_audio/',
    'segment_*.srt: ${RUN_DIR}/07_subtitles/sub_*.srt'
  ];
  const merged = mergeOutputDeclarations(existing, ['audio_manifest.md', 'audio/segment_*_spoken.mp3', 'segment_*.srt']);
  assert.deepEqual(merged, existing);

  const promoted = verifyOutputFiles(agentDir, merged);
  assert.equal(promoted.length, 4);
  assert.equal(fs.readFileSync(path.join(runDir, '05_audio_manifest.md'), 'utf-8'), '# Manifest');
  assert.equal(fs.readFileSync(path.join(runDir, '05_audio', 'segment_01_spoken.mp3'), 'utf-8'), 'MP3_1');
  assert.equal(fs.readFileSync(path.join(runDir, '05_audio', 'segment_02_spoken.mp3'), 'utf-8'), 'MP3_2');
  assert.equal(fs.readFileSync(path.join(runDir, '07_subtitles', 'sub_01.srt'), 'utf-8'), 'SRT_1');

  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test('verifyOutputFiles - Failure Paths: throws on missing local file or invalid wildcard-to-single-file target', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-path-fail-'));
  const runDir = path.join(workspaceRoot, 'runs', 'show_01');
  const agentDir = path.join(runDir, 'stage01', 'agents', 'writer');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'seg_01.md'), '# Seg 1', 'utf-8');

  assert.throws(() => verifyOutputFiles(agentDir, ['missing.md: ${RUN_DIR}/01_missing.md']), {
    name: 'Error',
    message: /CRITICAL: Output file does not exist on disk/
  });

  assert.throws(() => verifyOutputFiles(agentDir, ['seg_*.md: ${RUN_DIR}/01_single_target.md']), {
    name: 'Error',
    message: /CRITICAL: Wildcard output 'seg_\*\.md' cannot map to a single file target/
  });

  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test('mirrorOutputFiles - Happy Path: mirrors single file to exact file path and multiple files to directory', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-mirror-test-'));
  const srcA = path.join(tmp, '01_setup.md');
  const srcB = path.join(tmp, '01_host.md');
  fs.writeFileSync(srcA, '# Setup Deliverable', 'utf-8');
  fs.writeFileSync(srcB, '# Host Deliverable', 'utf-8');

  // 1. Single file -> exact destination file path
  const exactDest = path.join(tmp, 'review', '01_setup_copy.md');
  const mirroredSingle = mirrorOutputFiles([srcA], exactDest);
  assert.deepEqual(mirroredSingle, [path.resolve(exactDest)]);
  assert.equal(fs.readFileSync(exactDest, 'utf-8'), '# Setup Deliverable');

  // 2. Multiple files -> target directory with trailing slash
  const dirDest = path.join(tmp, 'review_dir') + path.sep;
  const mirroredMulti = mirrorOutputFiles([srcA, srcB], dirDest);
  assert.equal(mirroredMulti.length, 2);
  assert.equal(fs.readFileSync(path.join(tmp, 'review_dir', '01_setup.md'), 'utf-8'), '# Setup Deliverable');
  assert.equal(fs.readFileSync(path.join(tmp, 'review_dir', '01_host.md'), 'utf-8'), '# Host Deliverable');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('mirrorOutputFiles - Failure Paths: rejects invalid mirror_to, empty sources, missing source, and multi-to-file', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-mirror-fail-'));
  const srcA = path.join(tmp, 'a.md');
  const srcB = path.join(tmp, 'b.md');
  fs.writeFileSync(srcA, 'A', 'utf-8');
  fs.writeFileSync(srcB, 'B', 'utf-8');

  assert.throws(() => mirrorOutputFiles([srcA], ''), {
    name: 'TypeError',
    message: /CRITICAL: mirror_to must be a non-empty string/
  });
  assert.throws(() => mirrorOutputFiles([srcA], 'relative/out.md'), {
    name: 'Error',
    message: /CRITICAL: mirror_to must be an absolute path/
  });
  assert.throws(() => mirrorOutputFiles([], path.join(tmp, 'out.md')), {
    name: 'Error',
    message: /CRITICAL: mirror_to requires at least one verified output file/
  });
  assert.throws(() => mirrorOutputFiles([path.join(tmp, 'missing.md')], path.join(tmp, 'out.md')), {
    name: 'Error',
    message: /CRITICAL: Source output file does not exist on disk/
  });
  assert.throws(() => mirrorOutputFiles([srcA, srcB], path.join(tmp, 'single_file.md')), {
    name: 'Error',
    message: /CRITICAL: mirror_to target .* must be a directory/
  });

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('resolveInputEntry - Happy Path: resolves local agentDir, explicit ${RUN_DIR}, ${PROJECT_DIR}, ${AGENT_DIR}, and relative paths', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-resolve-ok-'));
  const runDir = path.join(workspaceRoot, 'runs', 'show_01');
  const stageDir = path.join(runDir, 'stage01_setup');
  const writerDir = path.join(stageDir, 'agents', 'writer');
  const editorDir = path.join(stageDir, 'agents', 'editor');
  const promptsDir = path.join(workspaceRoot, 'prompts');

  fs.mkdirSync(writerDir, { recursive: true });
  fs.mkdirSync(editorDir, { recursive: true });
  fs.mkdirSync(promptsDir, { recursive: true });

  const localNotes = path.join(editorDir, 'notes.md');
  const siblingDraft = path.join(writerDir, 'draft.md');
  const runSetup = path.join(runDir, '01_setup.md');
  const projGuide = path.join(promptsDir, 'guide.md');

  fs.writeFileSync(localNotes, '# Notes', 'utf-8');
  fs.writeFileSync(siblingDraft, '# Draft', 'utf-8');
  fs.writeFileSync(runSetup, '# Setup', 'utf-8');
  fs.writeFileSync(projGuide, '# Guide', 'utf-8');

  assert.deepEqual(resolveInputEntry(editorDir, 'notes.md').matches, [localNotes]);
  assert.deepEqual(resolveInputEntry(editorDir, 'Draft: ../writer/draft.md').matches, [siblingDraft]);
  assert.deepEqual(resolveInputEntry(editorDir, 'Setup: ${RUN_DIR}/01_setup.md').matches, [runSetup]);
  assert.deepEqual(resolveInputEntry(editorDir, 'Guide: ${PROJECT_DIR}/prompts/guide.md').matches, [projGuide]);
  assert.deepEqual(resolveInputEntry(editorDir, '${AGENT_DIR}/notes.md').matches, [localNotes]);

  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test('resolveInputEntry - Failure Path 1: bare filename in runDir without ${RUN_DIR} throws CRITICAL Error', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-resolve-fail1-'));
  const runDir = path.join(workspaceRoot, 'runs', 'show_01');
  const agentDir = path.join(runDir, 'stage01', 'agents', 'editor');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(runDir, '01_setup.md'), '# Setup', 'utf-8');

  assert.throws(() => resolveInputEntry(agentDir, '01_setup.md'), {
    name: 'Error',
    message: /CRITICAL: Input file does not exist on disk/
  });

  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test('resolveInputEntry - Failure Path 2: bare relative path in workspaceRoot without ${PROJECT_DIR} throws CRITICAL Error', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-resolve-fail2-'));
  const agentDir = path.join(workspaceRoot, 'runs', 'show_01', 'stage01', 'agents', 'editor');
  const promptsDir = path.join(workspaceRoot, 'prompts');
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(promptsDir, { recursive: true });
  fs.writeFileSync(path.join(promptsDir, 'guide.md'), '# Guide', 'utf-8');

  assert.throws(() => resolveInputEntry(agentDir, 'prompts/guide.md'), {
    name: 'Error',
    message: /CRITICAL: Input file does not exist on disk/
  });

  fs.rmSync(workspaceRoot, { recursive: true, force: true });
});

test('Sandbox Containment (Issue #43): verifyOutputFiles blocks local source escapes and promoted target escapes outside workspace/run boundary', () => {
  const parentDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue43-path-'));
  const workspaceRoot = path.join(parentDir, 'workspace');
  const runDir = path.join(workspaceRoot, 'runs', 'show_43');
  const writerDir = path.join(runDir, 'stage01', 'agents', 'writer');
  const siblingDir = path.join(runDir, 'stage01', 'agents', 'sibling');
  const outsideDest = path.join(parentDir, 'escaped_target.md');

  fs.mkdirSync(writerDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.writeFileSync(path.join(writerDir, 'draft.md'), '# Draft', 'utf-8');
  fs.writeFileSync(path.join(siblingDir, 'peer.md'), '# Peer', 'utf-8');
  fs.writeFileSync(path.join(parentDir, 'outside_src.md'), '# Outside', 'utf-8');

  try {
    // 1. Local source escaping agent CWD must be rejected
    assert.throws(
      () => verifyOutputFiles(writerDir, ['../sibling/peer.md: ${RUN_DIR}/01_stolen.md']),
      /CRITICAL: Local output '\.\.\/sibling\/peer\.md' resolves outside agent working directory/
    );

    // 2. Promoted target escaping workspaceRoot (relative or absolute) must be rejected
    assert.throws(
      () => verifyOutputFiles(writerDir, [`draft.md: ${outsideDest}`]),
      /CRITICAL: Promoted output target .* resolves outside run\/workspace sandbox boundary/
    );
    assert.throws(
      () => verifyOutputFiles(writerDir, ['draft.md: ../../../../../../escaped_rel.md']),
      /CRITICAL: Promoted output target .* resolves outside run\/workspace sandbox boundary/
    );
    assert.equal(fs.existsSync(outsideDest), false);

    // 3. Bare output escaping workspaceRoot must be rejected
    assert.throws(
      () => verifyOutputFiles(writerDir, ['../../../../../../outside_src.md']),
      /CRITICAL: Output path .* resolves outside workspace sandbox boundary/
    );
  } finally {
    fs.rmSync(parentDir, { recursive: true, force: true });
  }
});

test('Path Resolver Edge Cases (Issue #49) - inferLookupRoots handles POSIX root and agents named output/runs; verifyOutputFiles supports multi-wildcard promotion and detects collisions', () => {
  if (process.platform !== 'win32') {
    const rootScoped = inferLookupRoots('/runs/show_root/stage01_setup/agents/writer');
    assert.equal(rootScoped.workspaceRoot, '/');
    assert.equal(rootScoped.contextDir, '/runs/show_root');
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue49-'));
  const runDir = path.join(tmp, 'output', 'show_49');
  const agentNamedOutput = path.join(runDir, 'stage01_setup', 'agents', 'output');
  fs.mkdirSync(path.join(agentNamedOutput, 'sub_a'), { recursive: true });
  fs.mkdirSync(path.join(agentNamedOutput, 'sub_b'), { recursive: true });

  const roots = inferLookupRoots(agentNamedOutput);
  assert.equal(roots.workspaceRoot, tmp);
  assert.equal(roots.contextDir, runDir);

  // Multi-wildcard basename mapping: act_*_seg_*.srt -> 07_act_*_seg_*.srt
  fs.writeFileSync(path.join(agentNamedOutput, 'act_01_seg_02.srt'), 'SRT_01_02', 'utf-8');
  fs.writeFileSync(path.join(agentNamedOutput, 'act_02_seg_05.srt'), 'SRT_02_05', 'utf-8');
  const promoted = verifyOutputFiles(agentNamedOutput, ['act_*_seg_*.srt: ${RUN_DIR}/07_subs/out_act_*_seg_*.srt']);
  assert.equal(promoted.length, 2);
  assert.equal(fs.readFileSync(path.join(runDir, '07_subs', 'out_act_01_seg_02.srt'), 'utf-8'), 'SRT_01_02');
  assert.equal(fs.readFileSync(path.join(runDir, '07_subs', 'out_act_02_seg_05.srt'), 'utf-8'), 'SRT_02_05');

  // Mismatched wildcard counts fail fast
  assert.throws(
    () => verifyOutputFiles(agentNamedOutput, ['act_*_seg_*.srt: ${RUN_DIR}/07_subs/out_*.srt']),
    /CRITICAL: Wildcard count mismatch/
  );

  // Colliding destination filenames in wildcard-to-dir promotion fail fast
  fs.writeFileSync(path.join(agentNamedOutput, 'sub_a', 'clip.mp3'), 'A', 'utf-8');
  fs.writeFileSync(path.join(agentNamedOutput, 'sub_b', 'clip.mp3'), 'B', 'utf-8');
  assert.throws(
    () => verifyOutputFiles(agentNamedOutput, ['sub_*/clip.mp3: ${RUN_DIR}/05_audio/']),
    /CRITICAL: Wildcard output promotion collision/
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('mirrorOutputFiles Security & Collision Guards (Issue #58) - rejects symlinked file/directory destinations and colliding basenames', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue58-mirror-'));
  const subA = path.join(tmp, 'sub_a');
  const subB = path.join(tmp, 'sub_b');
  const protectedDir = path.join(tmp, 'protected_dir');
  fs.mkdirSync(subA, { recursive: true });
  fs.mkdirSync(subB, { recursive: true });
  fs.mkdirSync(protectedDir, { recursive: true });

  const srcA = path.join(subA, 'clip.mp3');
  const srcB = path.join(subB, 'clip.mp3');
  const srcUnique = path.join(subA, 'intro.mp3');
  const protectedFile = path.join(protectedDir, 'sensitive.txt');
  fs.writeFileSync(srcA, 'AUDIO_A', 'utf-8');
  fs.writeFileSync(srcB, 'AUDIO_B', 'utf-8');
  fs.writeFileSync(srcUnique, 'INTRO', 'utf-8');
  fs.writeFileSync(protectedFile, 'ORIGINAL_SECRET', 'utf-8');

  try {
    // 1. Symlinked destination file (absMirror) is rejected without overwriting target
    const symFile = path.join(tmp, 'symlink_target.txt');
    fs.symlinkSync(protectedFile, symFile);
    assert.throws(
      () => mirrorOutputFiles([srcA], symFile),
      /CRITICAL: Refusing to mirror output to symlinked destination path/
    );
    assert.equal(fs.readFileSync(protectedFile, 'utf-8'), 'ORIGINAL_SECRET');

    // 2. Dangling symlink destination file is also rejected without creating target
    const danglingTarget = path.join(protectedDir, 'never_created.txt');
    const danglingLink = path.join(tmp, 'dangling_link.txt');
    fs.symlinkSync(danglingTarget, danglingLink);
    assert.throws(
      () => mirrorOutputFiles([srcA], danglingLink),
      /CRITICAL: Refusing to mirror output to symlinked destination path/
    );
    assert.equal(fs.existsSync(danglingTarget), false);

    // 3. Symlinked destination directory (with or without trailing separator) is rejected
    const symDir = path.join(tmp, 'symlink_dir');
    fs.symlinkSync(protectedDir, symDir, 'dir');
    assert.throws(
      () => mirrorOutputFiles([srcA], symDir),
      /CRITICAL: Refusing to mirror output to symlinked destination path/
    );
    assert.throws(
      () => mirrorOutputFiles([srcA], symDir + path.sep),
      /CRITICAL: Refusing to mirror output to symlinked destination path/
    );
    assert.equal(fs.existsSync(path.join(protectedDir, 'clip.mp3')), false);

    // 4. Real destination directory containing a symlinked entry (dest) is rejected atomically
    const realMirrorDir = path.join(tmp, 'real_mirror_dir');
    fs.mkdirSync(realMirrorDir, { recursive: true });
    fs.symlinkSync(protectedFile, path.join(realMirrorDir, 'clip.mp3'));
    assert.throws(
      () => mirrorOutputFiles([srcUnique, srcA], realMirrorDir + path.sep),
      /CRITICAL: Refusing to mirror output to symlinked destination path/
    );
    assert.equal(fs.readFileSync(protectedFile, 'utf-8'), 'ORIGINAL_SECRET');
    assert.equal(fs.existsSync(path.join(realMirrorDir, 'intro.mp3')), false);

    // 5. Basename collision from distinct source directories is rejected atomically
    const collisionDir = path.join(tmp, 'collision_dir');
    assert.throws(
      () => mirrorOutputFiles([srcA, srcB], collisionDir + path.sep),
      /CRITICAL: Output mirror collision: multiple source files .* map to the same destination path/
    );
    assert.equal(fs.existsSync(path.join(collisionDir, 'clip.mp3')), false);

    // 6. Duplicate references to the exact same physical source file remain allowed
    const dedupDir = path.join(tmp, 'dedup_dir');
    const mirroredDedup = mirrorOutputFiles([srcA, srcA], dedupDir + path.sep);
    assert.equal(mirroredDedup.length, 2);
    assert.equal(fs.readFileSync(path.join(dedupDir, 'clip.mp3'), 'utf-8'), 'AUDIO_A');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Ancestor agents Directory & runs/output Context Slug (Issue #62) - preserves RUN_DIR/PROJECT_DIR resolution and clean agent_id discovery', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue62-'));
  try {
    const { weaveInit, weaveReadBatch } = await import('../src/status_manager.mjs');
    const { discoverAgents } = await import('../src/agent_discovery.mjs');

    // 1. Workspace nested under an ancestor directory named 'agents'
    const wsRoot = path.join(tmp, 'agents', 'my-project');
    const runDir = path.join(wsRoot, 'runs', 'kidswiki_rocket');
    const stageDir = path.join(runDir, 'stage01_editorial');
    const writerDir = path.join(stageDir, 'agents', 'writer');
    const nestedDir = path.join(stageDir, 'agents', 'act_1', 'researcher');

    weaveInit(writerDir, { type: 'agent', status: 'initialized' });
    weaveInit(nestedDir, { type: 'agent', status: 'initialized' });

    const writerRoots = inferLookupRoots(writerDir);
    assert.equal(writerRoots.workspaceRoot, wsRoot);
    assert.equal(writerRoots.contextDir, runDir);

    const discovered = discoverAgents(stageDir, 'initialized');
    const ids = discovered.agents.map((a) => a.agent_id).sort();
    assert.deepEqual(ids, ['act_1/researcher', 'writer']);

    const batchRes = weaveReadBatch({ stage_dir: stageDir });
    assert.deepEqual(batchRes.agents.map((a) => a.agent_id).sort(), ['act_1/researcher', 'writer']);

    // Also works for standalone workspace under '.../agents/standalone_proj' without runs/
    const standaloneWs = path.join(tmp, 'agents', 'standalone_proj');
    const customAgent = path.join(standaloneWs, 'custom_worker');
    weaveInit(customAgent, { type: 'agent', status: 'initialized' });
    const singleBatch = weaveReadBatch({ dirs: [customAgent] });
    // Even without runs/, standalone project with custom_worker directly under it derives basename or clean id
    assert.equal(singleBatch.agents.length, 1);

    // 2. <context_slug> named 'runs' or 'output'
    const runsSlugWorker = path.join(wsRoot, 'runs', 'runs', 'stage01_setup', 'agents', 'writer');
    const runsSlugRoots = inferLookupRoots(runsSlugWorker);
    assert.equal(runsSlugRoots.workspaceRoot, wsRoot);
    assert.equal(runsSlugRoots.contextDir, path.join(wsRoot, 'runs', 'runs'));

    const outputSlugWorker = path.join(wsRoot, 'output', 'output', 'agents', 'writer');
    const outputSlugRoots = inferLookupRoots(outputSlugWorker);
    assert.equal(outputSlugRoots.workspaceRoot, wsRoot);
    assert.equal(outputSlugRoots.contextDir, path.join(wsRoot, 'output', 'output'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Path Variable $-Safety, Colon Splitting, Wildcard Targets & weaveVerify Hardening (Issue #74)', async () => {
  const { parseInputEntry } = await import('../src/path_resolver.mjs');
  const { weaveInit, weaveVerify } = await import('../src/status_manager.mjs');
  const { handleMessage } = await import('../src/mcp_server.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue74-'));

  try {
    // 1. substitutePathVariables preserves literal $, $$, $&, $`, $' and literal $RUN_DIR$ in root paths
    const dollarRoots = {
      workspaceRoot: '\\\\host\\C$\\repo_$$_$&_$\'_$`_$RUN_DIR$',
      contextDir: '/tmp/runs/topic_$$_slug_$&',
      agentDir: '/tmp/runs/topic_$$_slug_$&/agents/w_$1'
    };
    assert.equal(
      substitutePathVariables('${PROJECT_DIR}/prompts/a.md', dollarRoots),
      '\\\\host\\C$\\repo_$$_$&_$\'_$`_$RUN_DIR$/prompts/a.md'
    );
    assert.equal(
      substitutePathVariables('${RUN_DIR}/01_draft.md', dollarRoots),
      '/tmp/runs/topic_$$_slug_$&/01_draft.md'
    );
    assert.equal(
      substitutePathVariables('$AGENT_DIR$/local.md', dollarRoots),
      '/tmp/runs/topic_$$_slug_$&/agents/w_$1/local.md'
    );

    // 2. parseInputEntry supports colons in <Name>/<local> while preserving standalone Windows paths
    assert.deepEqual(parseInputEntry('C:/ws/agent/a.md'), { name: null, rawPath: 'C:/ws/agent/a.md' });
    assert.deepEqual(parseInputEntry('C:/ws/agent/a.md: C:/ws/run/b.md'), {
      name: 'C:/ws/agent/a.md',
      rawPath: 'C:/ws/run/b.md'
    });
    assert.deepEqual(parseInputEntry('Part 1:2: ../writer/draft.md'), {
      name: 'Part 1:2',
      rawPath: '../writer/draft.md'
    });
    assert.throws(() => parseInputEntry(': ../writer/draft.md'), /CRITICAL: Invalid named input entry/);

    // 3. verifyOutputFiles rejects wildcards in target directory segments and target-only wildcards
    const wsRoot = path.join(tmp, 'ws');
    const runDir = path.join(wsRoot, 'runs', 'show_74');
    const writerDir = path.join(runDir, 'stage01_editorial', 'agents', 'writer');
    fs.mkdirSync(writerDir, { recursive: true });
    fs.writeFileSync(path.join(writerDir, 'draft_01.md'), '# Draft 01', 'utf-8');
    fs.writeFileSync(path.join(writerDir, 'single.md'), '# Single', 'utf-8');

    assert.throws(
      () => verifyOutputFiles(writerDir, ['draft_*.md: ${RUN_DIR}/dir_*/']),
      /CRITICAL: Promoted output target directory .* cannot contain '\*' wildcards/
    );
    assert.throws(
      () => verifyOutputFiles(writerDir, ['draft_*.md: ${RUN_DIR}/dir_*/out_*.md']),
      /CRITICAL: Promoted output target .* cannot contain '\*' wildcards in directory segments/
    );
    assert.throws(
      () => verifyOutputFiles(writerDir, ['single.md: ${RUN_DIR}/*_single.md']),
      /CRITICAL: Non-wildcard local output .* cannot map to wildcard target/
    );

    // 4. weaveVerify rejects '.agent/agents/' substring false-positives, preserves '__proto__' input key, and rethrows unresolvable ${RUN_DIR}
    weaveInit(writerDir, 'agent', 'initialized', '.agent/agents/stage1_writer.md', ['__proto__: single.md']);
    assert.throws(() => weaveVerify(writerDir, 'agent'), /CRITICAL: Identity mismatch/);
    assert.throws(() => weaveVerify(writerDir, 'agents'), /CRITICAL: Identity mismatch/);
    const verifiedOk = weaveVerify(writerDir, 'stage1_writer');
    assert.equal(verifiedOk.agent_id, 'writer');
    assert.equal(Object.getPrototypeOf(verifiedOk.resolved_inputs), Object.prototype);
    assert.equal(Object.hasOwn(verifiedOk.resolved_inputs, '__proto__'), true);
    assert.equal(Object.getOwnPropertyDescriptor(verifiedOk.resolved_inputs, '__proto__').value, path.join(writerDir, 'single.md'));
    assert.equal(({}).single, undefined);

    // MCP weave_verify rejects expected_role: "" instead of coercing to null
    let mcpResp = null;
    const origWrite = process.stdout.write;
    try {
      process.stdout.write = (chunk) => {
        mcpResp = JSON.parse(chunk.trim());
        return true;
      };
      handleMessage({
        jsonrpc: '2.0',
        id: 7401,
        method: 'tools/call',
        params: { name: 'weave_verify', arguments: { dir: writerDir, expected_role: '' } }
      });
    } finally {
      process.stdout.write = origWrite;
    }
    assert.equal(mcpResp.result.isError, true);
    assert.match(mcpResp.result.content[0].text, /CRITICAL: Expected agent identifier must be a non-empty string/);

    // Unresolvable ${RUN_DIR} outside runs/output/ rethrows instead of masquerading as Pending inputs
    const orphanAgent = path.join(tmp, 'orphan_worker');
    weaveInit(orphanAgent, 'agent', 'initialized', '.agent/agents/orphan.md', ['${RUN_DIR}/01_setup.md']);
    assert.throws(
      () => weaveVerify(orphanAgent),
      /CRITICAL: Unable to resolve \$\{RUN_DIR\}; could not infer run context directory/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

