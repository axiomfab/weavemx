import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  AGY_EXCLUSIVE_IDENTIFIERS,
  parseAdapterFrontmatter
} from '../src/adapter_builder.mjs';
import {
  CURSOR_MCP_SERVER_NAME,
  normalizePosixPath,
  buildCursorMcpServerEntry,
  mergeCursorMcpConfig,
  installCursorAdapter
} from '../src/cursor_installer.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-cursor.mjs');

/**
 * Lightweight newline-delimited JSON-RPC client for driving `src/mcp_server.mjs` over stdio.
 */
function startMcpClient(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let buffer = '';
  let nextId = 1;
  const pending = new Map();

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      }
    }
  });

  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async function callTool(name, toolArgs) {
    const res = await send('tools/call', { name, arguments: toolArgs });
    assert.equal(Boolean(res.isError), false, `MCP tool '${name}' returned error: ${JSON.stringify(res)}`);
    return res.content?.[0]?.text || '';
  }

  function close() {
    if (child.exitCode !== null || child.killed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      child.once('close', () => resolve());
      child.stdin.end();
      child.kill();
    });
  }

  return { send, callTool, close };
}

test('Cursor Installer (#25) - Happy Path: installs valid .mdc rules, agents, and .cursor/mcp.json with zero agy leaks', () => {
  const tmpTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-fresh-'));
  try {
    const res = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: tmpTarget });
    assert.equal(res.harnessId, 'cursor');
    assert.equal(res.mcpStatus, 'created');
    assert.equal(res.adapterFiles.length, 13);

    const expectedRules = [
      '.cursor/rules/weave-orchestrator.mdc',
      '.cursor/rules/weave-agent.mdc',
      '.cursor/rules/weave-authoring.mdc',
      '.cursor/rules/orchestrator-agent-instantiation.mdc',
      '.cursor/rules/orchestrator-agent-execution.mdc'
    ];
    for (const rel of expectedRules) {
      const abs = path.join(tmpTarget, rel);
      assert.equal(fs.existsSync(abs), true, `Expected rule '${rel}' to be installed`);
      const content = fs.readFileSync(abs, 'utf8');
      const { frontmatter, body } = parseAdapterFrontmatter(content);
      assert.equal(frontmatter.alwaysApply, false, `${rel} must set alwaysApply: false`);
      assert.ok(frontmatter.description.length > 10, `${rel} must have a non-empty description`);
      assert.ok(body.trim().length > 0);
      assert.doesNotMatch(content, /\{\{[^}]*\}\}/);

      for (const agyToken of AGY_EXCLUSIVE_IDENTIFIERS) {
        const isIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(agyToken);
        const leaked = isIdent
          ? new RegExp(`\\b${agyToken}\\b`).test(content)
          : content.includes(agyToken);
        assert.equal(leaked, false, `Antigravity identifier '${agyToken}' leaked into ${rel}`);
      }
    }

    const expectedAuthoringRefs = [
      '.cursor/rules/references/authoring_agent.md',
      '.cursor/rules/references/authoring_orchestrator.md',
      '.cursor/rules/references/authoring_parallelization.md',
      '.cursor/rules/references/authoring_verification.md',
      '.cursor/rules/references/authoring_revision.md',
      '.cursor/rules/references/authoring_ui.md'
    ];
    for (const rel of expectedAuthoringRefs) {
      const abs = path.join(tmpTarget, rel);
      assert.equal(fs.existsSync(abs), true, `Expected authoring reference '${rel}' to be installed`);
      const content = fs.readFileSync(abs, 'utf8');
      assert.doesNotMatch(content, /\{\{[^}]*\}\}/);
      for (const agyToken of AGY_EXCLUSIVE_IDENTIFIERS) {
        const isIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(agyToken);
        const leaked = isIdent
          ? new RegExp(`\\b${agyToken}\\b`).test(content)
          : content.includes(agyToken);
        assert.equal(leaked, false, `Antigravity identifier '${agyToken}' leaked into ${rel}`);
      }
    }

    // Verify stateless disk-backed revision fallback and clickable weave.md links in orchestrator rule
    const orchContent = fs.readFileSync(
      path.join(tmpTarget, '.cursor/rules/weave-orchestrator.mdc'),
      'utf8'
    );
    assert.match(orchContent, /stateless disk-backed fallback/);
    assert.match(orchContent, /\[weave\.md\]\(file:\/\/<workspace_root>\/runs\/<context_slug>\/weave\.md\)/);

    // Verify weave-authoring maps worker agents dir to .cursor/agents
    const authoringContent = fs.readFileSync(
      path.join(tmpTarget, '.cursor/rules/weave-authoring.mdc'),
      'utf8'
    );
    assert.match(authoringContent, /\.cursor\/agents\/<agent_name>\.md/);

    // Verify control-plane agents frontmatter and Cursor tools
    const provisionerPath = path.join(tmpTarget, '.cursor/agents/provisioner.md');
    const stageOrchPath = path.join(tmpTarget, '.cursor/agents/stage_orchestrator.md');
    assert.equal(fs.existsSync(provisionerPath), true);
    assert.equal(fs.existsSync(stageOrchPath), true);

    const provFm = parseAdapterFrontmatter(fs.readFileSync(provisionerPath, 'utf8')).frontmatter;
    assert.equal(provFm.name, 'provisioner');
    assert.equal(provFm.subagent, true);
    assert.deepEqual(provFm.tools, ['read_file', 'mcp_weavemx_weave_weave_init']);

    const stageFm = parseAdapterFrontmatter(fs.readFileSync(stageOrchPath, 'utf8')).frontmatter;
    assert.equal(stageFm.name, 'stage_orchestrator');
    assert.equal(stageFm.subagent, true);
    assert.deepEqual(stageFm.tools, [
      'read_file',
      'mcp_task',
      'mcp_weavemx_weave_weave_init',
      'mcp_weavemx_weave_weave_discover_agents',
      'mcp_weavemx_weave_weave_update',
      'mcp_weavemx_weave_weave_read'
    ]);

    // Verify .cursor/mcp.json structure
    const mcpJsonPath = path.join(tmpTarget, '.cursor', 'mcp.json');
    assert.equal(fs.existsSync(mcpJsonPath), true);
    const mcpConfig = JSON.parse(fs.readFileSync(mcpJsonPath, 'utf8'));
    assert.deepEqual(
      mcpConfig.mcpServers[CURSOR_MCP_SERVER_NAME],
      buildCursorMcpServerEntry(path.join(REPO_ROOT, 'src', 'mcp_server.mjs'))
    );
    assert.equal(mcpConfig.mcpServers[CURSOR_MCP_SERVER_NAME].args[0].includes('\\'), false);
  } finally {
    fs.rmSync(tmpTarget, { recursive: true, force: true });
  }
});

test('Cursor Installer (#25) - Idempotency: repeated runs produce byte-for-byte identical files and unchanged MCP status', () => {
  const tmpTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-idem-'));
  try {
    const first = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: tmpTarget });
    assert.equal(first.mcpStatus, 'created');

    const snapshot = new Map();
    for (const rel of [...first.adapterFiles, '.cursor/mcp.json']) {
      snapshot.set(rel, fs.readFileSync(path.join(tmpTarget, rel)));
    }

    const second = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: tmpTarget });
    assert.equal(second.mcpStatus, 'unchanged');

    for (const [rel, beforeBytes] of snapshot.entries()) {
      const afterBytes = fs.readFileSync(path.join(tmpTarget, rel));
      assert.equal(Buffer.compare(beforeBytes, afterBytes), 0, `File '${rel}' drifted across idempotent re-install`);
    }
  } finally {
    fs.rmSync(tmpTarget, { recursive: true, force: true });
  }
});

test('Cursor Installer (#25) - MCP Merge: preserves existing servers and sibling top-level keys without clobbering', () => {
  const tmpTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-merge-'));
  try {
    const existingMcp = {
      inputs: [{ id: 'github_token', type: 'promptString' }],
      mcpServers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${input:github_token}' }
        },
        postgres: {
          command: 'uvx',
          args: ['mcp-server-postgres', 'postgres://localhost/app']
        }
      }
    };

    const mcpPath = path.join(tmpTarget, '.cursor', 'mcp.json');
    fs.mkdirSync(path.dirname(mcpPath), { recursive: true });
    fs.writeFileSync(mcpPath, JSON.stringify(existingMcp, null, 2), 'utf8');

    const res = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: tmpTarget });
    assert.equal(res.mcpStatus, 'updated');

    const merged = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
    assert.deepEqual(merged.inputs, existingMcp.inputs);
    assert.deepEqual(merged.mcpServers.github, existingMcp.mcpServers.github);
    assert.deepEqual(merged.mcpServers.postgres, existingMcp.mcpServers.postgres);
    assert.equal(merged.mcpServers[CURSOR_MCP_SERVER_NAME].command, 'node');
    assert.match(merged.mcpServers[CURSOR_MCP_SERVER_NAME].args[0], /src\/mcp_server\.mjs$/);

    // Pure mergeCursorMcpConfig helper must not mutate caller object
    const clonedInput = structuredClone(existingMcp);
    const mergedObj = mergeCursorMcpConfig(clonedInput, path.join(REPO_ROOT, 'src', 'mcp_server.mjs'));
    assert.equal(Object.hasOwn(clonedInput.mcpServers, CURSOR_MCP_SERVER_NAME), false);
    assert.equal(Object.hasOwn(mergedObj.mcpServers, CURSOR_MCP_SERVER_NAME), true);
  } finally {
    fs.rmSync(tmpTarget, { recursive: true, force: true });
  }
});

test('Cursor Installer CLI (#25) - Happy & Failure Paths: --help, --dry-run, positional/--target, and fail-fast guards', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-cli-'));
  try {
    const helpOut = execFileSync(process.execPath, [INSTALLER_SCRIPT, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.match(helpOut, /Usage: node scripts\/install-cursor\.mjs/);

    // Dry-run writes nothing
    const dryDir = path.join(tmpRoot, 'dry-project');
    fs.mkdirSync(dryDir);
    const dryOut = execFileSync(process.execPath, [INSTALLER_SCRIPT, '--target', dryDir, '--dry-run'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.match(dryOut, /\[dry-run\] Installed WeaveMX Cursor adapter/);
    assert.equal(fs.existsSync(path.join(dryDir, '.cursor')), false);

    // Positional target installs cleanly
    const posDir = path.join(tmpRoot, 'pos-project');
    fs.mkdirSync(posDir);
    const posOut = execFileSync(process.execPath, [INSTALLER_SCRIPT, posDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.match(posOut, /Rules\s+\(5\)/);
    assert.match(posOut, /Refs\s+\(6\)/);
    assert.match(posOut, /Agents\s+\(2\)/);
    assert.equal(fs.existsSync(path.join(posDir, '.cursor', 'mcp.json')), true);

    // Failure: missing target
    assert.throws(
      () => execFileSync(process.execPath, [INSTALLER_SCRIPT], { cwd: REPO_ROOT, stdio: 'pipe' }),
      /CRITICAL: Missing target project directory/
    );

    // Failure: non-existent target dir
    assert.throws(
      () =>
        installCursorAdapter({
          repoRoot: REPO_ROOT,
          targetDir: path.join(tmpRoot, 'does-not-exist')
        }),
      /CRITICAL: Target project directory does not exist/
    );

    // Failure: target is a file
    const fileTarget = path.join(tmpRoot, 'not-a-dir.txt');
    fs.writeFileSync(fileTarget, 'hello', 'utf8');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: fileTarget }),
      /CRITICAL: Target path is not a directory/
    );

    // Failure: corrupt existing .cursor/mcp.json
    const corruptDir = path.join(tmpRoot, 'corrupt-json');
    fs.mkdirSync(path.join(corruptDir, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(corruptDir, '.cursor', 'mcp.json'), '{ invalid json', 'utf8');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: corruptDir }),
      /CRITICAL: Existing .*mcp\.json' contains invalid JSON/
    );

    // Failure: mcpServers is not a plain object
    assert.throws(
      () => mergeCursorMcpConfig({ mcpServers: [] }, path.join(REPO_ROOT, 'src', 'mcp_server.mjs')),
      /CRITICAL: 'mcpServers' must be a non-null plain object/
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('KidsWiki End-to-End Cursor Smoke Test (#25) - drives full 2-stage pipeline + stateless revision loop via .cursor/mcp.json', async () => {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-kidswiki-'));
  let client;

  try {
    // Copy KidsWiki example and install Cursor adapter into it
    fs.cpSync(path.join(REPO_ROOT, 'examples', 'kidswiki'), tmpWorkspace, { recursive: true });
    const installRes = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: tmpWorkspace });
    assert.equal(installRes.mcpStatus, 'created');

    // Launch the MCP server using the exact command & args written to .cursor/mcp.json
    const mcpConfig = JSON.parse(
      fs.readFileSync(path.join(tmpWorkspace, '.cursor', 'mcp.json'), 'utf8')
    );
    const serverEntry = mcpConfig.mcpServers[CURSOR_MCP_SERVER_NAME];
    client = startMcpClient(serverEntry.command, serverEntry.args, tmpWorkspace);

    const initRes = await client.send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'cursor-smoke-test', version: '1.0.0' }
    });
    assert.equal(initRes.serverInfo.name, 'weave-mcp');

    const toolsRes = await client.send('tools/list');
    const toolNames = toolsRes.tools.map((t) => t.name).sort();
    assert.deepEqual(toolNames, [
      'weave_discover_agents',
      'weave_init',
      'weave_read',
      'weave_update',
      'weave_verify'
    ]);

    // Step 0: Pre-create stage directories & initialize master weave.md
    const runDir = path.join(tmpWorkspace, 'runs', 'kidswiki_rocket_age4');
    const stage1Dir = path.join(runDir, 'stage01_editorial');
    const stage2Dir = path.join(runDir, 'stage02_publishing');
    fs.mkdirSync(stage1Dir, { recursive: true });
    fs.mkdirSync(stage2Dir, { recursive: true });

    await client.callTool('weave_init', {
      dir: runDir,
      type: 'orchestrator',
      status: 'stage01_editorial/in_progress'
    });

    // Stage 1 Phase 1: Provisioner initializes writer, fact_checker, age_checker
    const writerDir = path.join(stage1Dir, 'agents', 'writer');
    const factDir = path.join(stage1Dir, 'agents', 'fact_checker');
    const ageDir = path.join(stage1Dir, 'agents', 'age_checker');

    await client.callTool('weave_init', {
      dir: writerDir,
      type: 'agent',
      status: 'initialized',
      instructions_file: '.agent/agents/stage1_writer.md',
      outputs: ['draft.md: ${RUN_DIR}/01_draft.md']
    });
    await client.callTool('weave_init', {
      dir: factDir,
      type: 'agent',
      status: 'initialized',
      instructions_file: '.agent/agents/stage1_fact_checker.md',
      inputs: ['../writer/draft.md'],
      outputs: ['fact_audit.md']
    });
    await client.callTool('weave_init', {
      dir: ageDir,
      type: 'agent',
      status: 'initialized',
      instructions_file: '.agent/agents/stage1_age_checker.md',
      inputs: ['../writer/draft.md'],
      outputs: ['age_audit.md']
    });

    // Stage 1 Phase 2: Discover agents
    const discovered = await client.callTool('weave_discover_agents', {
      directory: stage1Dir,
      filter_status: 'initialized'
    });
    assert.match(discovered, /writer/);
    assert.match(discovered, /fact_checker/);
    assert.match(discovered, /age_checker/);

    // Writer produces initial draft and promotes to 01_draft.md
    await client.callTool('weave_verify', { dir: writerDir });
    fs.writeFileSync(
      path.join(writerDir, 'draft.md'),
      '# Rocket\n\n![A bright red toy rocket zooming past smiling stars in a dark blue sky.](./02_illustration.png)\n*Zoom goes the rocket!*\n\nRockets use propulsion dynamics to achieve orbital velocity.\n',
      'utf8'
    );
    await client.callTool('weave_update', {
      dir: writerDir,
      status: 'completed',
      outputs: 'draft.md',
      progress: 'Initial draft written'
    });
    assert.equal(fs.existsSync(path.join(runDir, '01_draft.md')), true);

    // Parallel audits: fact_checker passes, age_checker fails (vocabulary too complex for 4yo)
    const factVerify = await client.callTool('weave_verify', { dir: factDir });
    assert.match(factVerify, /draft\.md/);
    fs.writeFileSync(path.join(factDir, 'fact_audit.md'), 'verdict: PASS\nScientifically accurate.\n', 'utf8');
    await client.callTool('weave_update', {
      dir: factDir,
      status: 'completed',
      outputs: 'fact_audit.md',
      progress: 'verdict: PASS — Facts verified'
    });

    await client.callTool('weave_verify', { dir: ageDir });
    fs.writeFileSync(
      path.join(ageDir, 'age_audit.md'),
      'verdict: FAIL\nReplace "propulsion dynamics" and "orbital velocity" with simple words for age 4.\n',
      'utf8'
    );
    await client.callTool('weave_update', {
      dir: ageDir,
      status: 'completed',
      outputs: 'age_audit.md',
      progress: 'verdict: FAIL — Vocabulary too advanced for age 4'
    });

    // Cursor stateless disk-backed revision loop: re-enter writer's existing CWD (no duplicate folder)
    await client.callTool('weave_verify', { dir: writerDir });
    fs.writeFileSync(
      path.join(writerDir, 'draft.md'),
      '# Rocket\n\n![A bright red toy rocket zooming past smiling stars in a dark blue sky.](./02_illustration.png)\n*Zoom goes the rocket!*\n\nA rocket is a big fast ship that pushes fire down to fly high into space!\n',
      'utf8'
    );
    await client.callTool('weave_update', {
      dir: writerDir,
      status: 'completed',
      outputs: 'draft.md',
      progress: 'Revised draft for age 4 readability'
    });

    // Re-run age_checker in its existing CWD -> PASS
    await client.callTool('weave_verify', { dir: ageDir });
    fs.writeFileSync(path.join(ageDir, 'age_audit.md'), 'verdict: PASS\nGreat simple words for age 4.\n', 'utf8');
    await client.callTool('weave_update', {
      dir: ageDir,
      status: 'completed',
      outputs: 'age_audit.md',
      progress: 'verdict: PASS — Revised draft is age-appropriate'
    });

    // Batch verify Stage 1
    const stage1Check = await client.callTool('weave_read', {
      stage_dir: stage1Dir,
      expected_status: 'completed'
    });
    assert.match(stage1Check, /verified.*true/i);

    // Stage 1 User Review Gate -> advance to Stage 2
    await client.callTool('weave_update', {
      dir: runDir,
      type: 'orchestrator',
      status: 'stage01_editorial/awaiting_review',
      progress: 'Awaiting user review of 01_draft.md'
    });
    await client.callTool('weave_update', {
      dir: runDir,
      type: 'orchestrator',
      status: 'stage02_publishing/in_progress',
      progress: '01_draft.md approved; starting illustration'
    });

    // Stage 2: Illustrator reads 01_draft.md via alias and promotes 02_illustration.png
    const illustratorDir = path.join(stage2Dir, 'agents', 'illustrator');
    await client.callTool('weave_init', {
      dir: illustratorDir,
      type: 'agent',
      status: 'initialized',
      instructions_file: '.agent/agents/stage2_illustrator.md',
      inputs: ['draft.md: ${RUN_DIR}/01_draft.md'],
      outputs: ['illustration.png: ${RUN_DIR}/02_illustration.png']
    });

    const illVerify = await client.callTool('weave_verify', { dir: illustratorDir });
    assert.match(illVerify, /01_draft\.md/);

    // Write minimal valid PNG header bytes to illustration.png
    const pngStub = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(illustratorDir, 'illustration.png'), pngStub);
    await client.callTool('weave_update', {
      dir: illustratorDir,
      status: 'completed',
      outputs: 'illustration.png',
      progress: 'Generated illustration from alt-text prompt'
    });

    const stage2Check = JSON.parse(
      await client.callTool('weave_read', {
        dir: illustratorDir,
        expected_status: 'completed',
        expected_outputs: 'illustration.png'
      })
    );
    assert.equal(stage2Check.status, 'completed');

    await client.callTool('weave_update', {
      dir: runDir,
      type: 'orchestrator',
      status: 'stage02_publishing/completed',
      outputs: path.join(runDir, '02_illustration.png'),
      progress: 'KidsWiki article and illustration complete'
    });

    // Assert final on-disk deliverables & zero duplicate worker folders
    const promotedDraft = fs.readFileSync(path.join(runDir, '01_draft.md'), 'utf8');
    assert.match(promotedDraft, /big fast ship that pushes fire down/);
    assert.equal(fs.existsSync(path.join(runDir, '02_illustration.png')), true);
    assert.deepEqual(fs.readdirSync(path.join(stage1Dir, 'agents')).sort(), [
      'age_checker',
      'fact_checker',
      'writer'
    ]);
    const masterWeave = fs.readFileSync(path.join(runDir, 'weave.md'), 'utf8');
    assert.match(masterWeave, /status:\s*"stage02_publishing\/completed"/);
  } finally {
    if (client) await client.close();
    fs.rmSync(tmpWorkspace, { recursive: true, force: true });
  }
});

test('Cursor Installer Hardening (#82) - zero-arg options, whitespace trimming, directory --server-path rejection, pre-validation before buildAdapters, UTF-8 BOM, symlink containment, and atomic writes', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cursor-82-'));
  try {
    // 1. Default options = {} throws clean CRITICAL validation error instead of destructuring TypeError
    assert.throws(() => installCursorAdapter(), /CRITICAL: 'repoRoot' must be a non-empty string/);
    assert.throws(() => installCursorAdapter(null), /CRITICAL: 'options' must be a non-null plain object/);
    assert.throws(() => installCursorAdapter('bad'), /CRITICAL: 'options' must be a non-null plain object/);

    // 2. Leading/trailing whitespace on absolute paths is trimmed before path.resolve
    const sampleAbsPath = path.resolve(tmpRoot, 'custom_mcp_server.mjs');
    assert.equal(
      normalizePosixPath(`   ${sampleAbsPath}   `),
      sampleAbsPath.replace(/\\/g, '/')
    );

    const trimmedTarget = path.join(tmpRoot, 'trimmed-project');
    fs.mkdirSync(trimmedTarget);
    const defaultServer = path.join(REPO_ROOT, 'src', 'mcp_server.mjs');
    const trimRes = installCursorAdapter({
      repoRoot: `  ${REPO_ROOT}  `,
      targetDir: `  ${trimmedTarget}  `,
      serverScriptPath: `  ${defaultServer}  `
    });
    assert.equal(trimRes.targetDir, path.resolve(trimmedTarget));
    assert.equal(trimRes.mcpServer.args[0], defaultServer.replace(/\\/g, '/'));

    // 3. Directory passed as serverScriptPath (--server-path) is rejected before writing any files
    const dirServerTarget = path.join(tmpRoot, 'dir-server-project');
    fs.mkdirSync(dirServerTarget);
    assert.throws(
      () =>
        installCursorAdapter({
          repoRoot: REPO_ROOT,
          targetDir: dirServerTarget,
          serverScriptPath: path.join(REPO_ROOT, 'src')
        }),
      /CRITICAL: MCP server script path is not a file/
    );
    assert.equal(fs.existsSync(path.join(dirServerTarget, '.cursor')), false);

    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [INSTALLER_SCRIPT, '--target', dirServerTarget, '--server-path', path.join(REPO_ROOT, 'src')],
          { cwd: REPO_ROOT, stdio: 'pipe' }
        ),
      /CRITICAL: MCP server script path is not a file/
    );
    assert.equal(fs.existsSync(path.join(dirServerTarget, '.cursor')), false);

    // 4. Malformed or schema-invalid .cursor/mcp.json fails BEFORE buildAdapters writes any .cursor/rules or .cursor/agents
    const badJsonTarget = path.join(tmpRoot, 'prevalidate-bad-json');
    fs.mkdirSync(path.join(badJsonTarget, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(badJsonTarget, '.cursor', 'mcp.json'), '{ broken: true', 'utf8');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: badJsonTarget }),
      /CRITICAL: Existing .*mcp\.json' contains invalid JSON/
    );
    assert.equal(
      fs.existsSync(path.join(badJsonTarget, '.cursor', 'rules')),
      false,
      'Malformed mcp.json must not leave half-installed .cursor/rules on disk'
    );
    assert.equal(
      fs.existsSync(path.join(badJsonTarget, '.cursor', 'agents')),
      false,
      'Malformed mcp.json must not leave half-installed .cursor/agents on disk'
    );

    const badShapeTarget = path.join(tmpRoot, 'prevalidate-bad-shape');
    fs.mkdirSync(path.join(badShapeTarget, '.cursor'), { recursive: true });
    fs.writeFileSync(path.join(badShapeTarget, '.cursor', 'mcp.json'), '{"mcpServers": []}', 'utf8');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: badShapeTarget }),
      /CRITICAL: 'mcpServers' must be a non-null plain object/
    );
    assert.equal(fs.existsSync(path.join(badShapeTarget, '.cursor', 'rules')), false);
    assert.equal(fs.existsSync(path.join(badShapeTarget, '.cursor', 'agents')), false);

    // 5. UTF-8 BOM (^\uFEFF) in existing .cursor/mcp.json is stripped before JSON.parse and rewritten atomically without leftover temp files
    const bomTarget = path.join(tmpRoot, 'bom-project');
    const bomCursorDir = path.join(bomTarget, '.cursor');
    const bomMcpPath = path.join(bomCursorDir, 'mcp.json');
    fs.mkdirSync(bomCursorDir, { recursive: true });
    const bomContent = `\uFEFF${JSON.stringify(
      {
        mcpServers: {
          existing_tool: { command: 'npx', args: ['-y', 'some-mcp-tool'] }
        }
      },
      null,
      2
    )}\n`;
    fs.writeFileSync(bomMcpPath, bomContent, 'utf8');

    const bomRes = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: bomTarget });
    assert.equal(bomRes.mcpStatus, 'updated');
    const writtenRaw = fs.readFileSync(bomMcpPath, 'utf8');
    assert.equal(writtenRaw.startsWith('\uFEFF'), false, 'Atomic rewrite must emit BOM-free UTF-8');
    const parsedBomMerged = JSON.parse(writtenRaw);
    assert.deepEqual(parsedBomMerged.mcpServers.existing_tool, {
      command: 'npx',
      args: ['-y', 'some-mcp-tool']
    });
    assert.equal(parsedBomMerged.mcpServers[CURSOR_MCP_SERVER_NAME].command, 'node');
    const cursorDirEntries = fs.readdirSync(bomCursorDir);
    assert.equal(
      cursorDirEntries.some((name) => name.endsWith('.tmp')),
      false,
      'Atomic write must not leave sibling .tmp files behind'
    );

    const bomIdem = installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: bomTarget });
    assert.equal(bomIdem.mcpStatus, 'unchanged');

    // 6. Escaping symlinks on .cursor or .cursor/mcp.json are rejected before touching external targets or writing adapter files
    const outsideDir = path.join(tmpRoot, 'outside-secret');
    fs.mkdirSync(outsideDir);
    const outsideMcp = path.join(outsideDir, 'external-mcp.json');
    fs.writeFileSync(outsideMcp, '{"mcpServers":{}}\n', 'utf8');

    const symlinkDirTarget = path.join(tmpRoot, 'symlink-cursor-dir');
    fs.mkdirSync(symlinkDirTarget);
    fs.symlinkSync(outsideDir, path.join(symlinkDirTarget, '.cursor'), 'dir');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: symlinkDirTarget }),
      /CRITICAL: Symlink .* escapes target project directory/
    );
    assert.equal(fs.existsSync(path.join(outsideDir, 'rules')), false);

    const symlinkFileTarget = path.join(tmpRoot, 'symlink-mcp-file');
    fs.mkdirSync(path.join(symlinkFileTarget, '.cursor'), { recursive: true });
    fs.symlinkSync(outsideMcp, path.join(symlinkFileTarget, '.cursor', 'mcp.json'), 'file');
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: symlinkFileTarget }),
      /CRITICAL: Symlink .* escapes target project directory/
    );
    assert.equal(fs.existsSync(path.join(symlinkFileTarget, '.cursor', 'rules')), false);
    assert.equal(fs.readFileSync(outsideMcp, 'utf8'), '{"mcpServers":{}}\n');

    const danglingSymlinkTarget = path.join(tmpRoot, 'dangling-symlink-mcp');
    fs.mkdirSync(path.join(danglingSymlinkTarget, '.cursor'), { recursive: true });
    fs.symlinkSync(
      path.join(outsideDir, 'nonexistent-outside.json'),
      path.join(danglingSymlinkTarget, '.cursor', 'mcp.json'),
      'file'
    );
    assert.throws(
      () => installCursorAdapter({ repoRoot: REPO_ROOT, targetDir: danglingSymlinkTarget }),
      /CRITICAL: Symlink .* escapes target project directory/
    );
    assert.equal(fs.existsSync(path.join(danglingSymlinkTarget, '.cursor', 'rules')), false);
    assert.equal(fs.existsSync(path.join(outsideDir, 'nonexistent-outside.json')), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('CLI Entrypoint Symlink/Argv Hardening, Cross-Platform Packaging & Bounded Frontmatter Reads (Issue #84)', async () => {
  const { execFileSync } = await import('node:child_process');
  const { parseBuildVsixCliArgs } = await import('../scripts/build_vsix.mjs');
  const { weaveInit, weaveVerify, weaveRead } = await import('../src/status_manager.mjs');

  const { discoverTestFiles } = await import('../scripts/run-tests.mjs');

  // 1. package.json runs shell-free Node 18/20/22+ scripts/run-tests.mjs and declares engines.node; src/mcp_server.mjs starts with shebang
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs');
  assert.equal(pkg.engines?.node, '>=18.19.0');
  const discoveredSuites = discoverTestFiles();
  assert.ok(discoveredSuites.length >= 20, 'discoverTestFiles must enumerate all tests/*.mjs suites');
  assert.ok(discoveredSuites.every((p) => path.isAbsolute(p) && p.endsWith('.mjs') && fs.existsSync(p)));
  assert.throws(() => discoverTestFiles(path.join(REPO_ROOT, 'nonexistent_tests_dir')), /CRITICAL: Tests directory not found/);
  const mcpHead = fs.readFileSync(path.join(REPO_ROOT, 'src', 'mcp_server.mjs'), 'utf8').split(/\r?\n/)[0];
  assert.equal(mcpHead, '#!/usr/bin/env node');

  // 2. parseBuildVsixCliArgs rejects unknown flags, positionals, and blank --out values
  assert.deepEqual(parseBuildVsixCliArgs(['--help']), { help: true, outputPath: null });
  assert.deepEqual(parseBuildVsixCliArgs(['--out', 'dist/custom.vsix']), { help: false, outputPath: 'dist/custom.vsix' });
  assert.throws(() => parseBuildVsixCliArgs(['--unknown']), /Unknown option '--unknown'/i);
  assert.throws(() => parseBuildVsixCliArgs(['extra-positional']), /Unexpected argument 'extra-positional'/i);
  assert.throws(() => parseBuildVsixCliArgs(['--out', '   ']), /CRITICAL: --out requires a non-empty output file path/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-cli-84-'));
  try {
    // 3. build_vsix.mjs executes cleanly when invoked via a symlinked bin path
    const symlinkScript = path.join(tmpDir, 'weavemx-build-vsix');
    fs.symlinkSync(path.join(REPO_ROOT, 'scripts', 'build_vsix.mjs'), symlinkScript);
    const helpOut = execFileSync(process.execPath, [symlinkScript, '--help'], { encoding: 'utf8' });
    assert.match(helpOut, /Usage: node scripts\/build_vsix\.mjs/);

    // 4. install-cursor.mjs rejects unquoted extra positional arguments and simultaneous --target + positional
    assert.throws(
      () => execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, 'scripts', 'install-cursor.mjs'), path.join(tmpDir, 'My'), 'Project'],
        { encoding: 'utf8', stdio: 'pipe' }
      ),
      /CRITICAL: Unexpected extra positional arguments: Project/
    );
    assert.throws(
      () => execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, 'scripts', 'install-cursor.mjs'), '--target', tmpDir, tmpDir],
        { encoding: 'utf8', stdio: 'pipe' }
      ),
      /CRITICAL: Specify target directory either via --target <dir> or a single positional <target-dir>, not both/
    );

    // 5. weaveVerify and single-dir weaveRead parse frontmatter cleanly via bounded readFrontmatterChunk even with large >64KB status log bodies
    const agentDir = path.join(tmpDir, 'runs', 'big_log_run', 'stage01_test', 'agents', 'worker');
    weaveInit(agentDir, 'agent', 'in_progress', '.agent/agents/worker.md', [], ['result.md']);
    fs.writeFileSync(path.join(agentDir, 'result.md'), '# Done\n', 'utf8');
    const weavePath = path.join(agentDir, 'weave.md');
    const hugeTail = '\n' + ('- 2026-12-26T00:00:00.000Z: `in_progress` - Progress entry padding\n'.repeat(1500));
    fs.appendFileSync(weavePath, hugeTail, 'utf8');
    assert.ok(fs.statSync(weavePath).size > 90000);

    let fullReadCount = 0;
    const origReadFileSync = fs.readFileSync;
    fs.readFileSync = function patchedReadFileSync(p, ...rest) {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(weavePath)) {
        fullReadCount += 1;
      }
      return origReadFileSync.call(this, p, ...rest);
    };
    try {
      const vRes = weaveVerify(agentDir, 'worker');
      assert.equal(vRes.status, 'in_progress');
      const rRes = weaveRead(agentDir);
      assert.equal(rRes.status, 'in_progress');
      assert.deepEqual(rRes.outputs, ['result.md']);
      assert.equal(fullReadCount, 0, 'weaveVerify and single-dir weaveRead must use bounded readFrontmatterChunk instead of fs.readFileSync');
    } finally {
      fs.readFileSync = origReadFileSync;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
