import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ALLOWED_TOP_KEYS,
  AGY_EXCLUSIVE_IDENTIFIERS,
  validateHarnessConfig,
  renderTemplate,
  parseAdapterFrontmatter,
  parseAdapterTomlAgent,
  renderHarnessFiles,
  verifyGeneratedAdapter,
  loadHarnessConfigs,
  buildAdapters
} from '../src/adapter_builder.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HARNESSES_DIR = path.join(REPO_ROOT, 'adapters', 'harnesses');
const TEMPLATES_DIR = path.join(REPO_ROOT, 'adapters', 'templates');

test('Adapter Schema & Configs (#24) - Happy Path: schema.json and built-in harness configs are valid and compact', () => {
  const schemaPath = path.join(REPO_ROOT, 'adapters', 'schema.json');
  assert.equal(fs.existsSync(schemaPath), true, 'adapters/schema.json must exist');
  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(
    Object.keys(schema.properties).sort(),
    Array.from(ALLOWED_TOP_KEYS).sort()
  );

  const configs = loadHarnessConfigs(HARNESSES_DIR);
  const ids = configs.map((c) => c.id);
  assert.deepEqual(ids, ['agy', 'claude-code', 'codex', 'cursor']);

  for (const id of ['claude-code', 'codex', 'cursor']) {
    const raw = fs.readFileSync(path.join(HARNESSES_DIR, `${id}.json`), 'utf8');
    const lineCount = raw.trim().split(/\r?\n/).length;
    assert.ok(
      lineCount <= 35,
      `Expected ${id}.json to stay compact (<= 35 lines), got ${lineCount} lines`
    );
  }
});

test('Antigravity Parity (#24) - Happy Path: agy adapter output is byte-for-byte identical to repository skills and agents', () => {
  const [agyConfig] = loadHarnessConfigs(HARNESSES_DIR, 'agy');
  const sampleExisting = fs.readFileSync(
    path.join(REPO_ROOT, 'skills', 'weave-orchestrator', 'SKILL.md'),
    'utf8'
  );
  const repoEol = sampleExisting.includes('\r\n') ? '\r\n' : '\n';

  const rendered = renderHarnessFiles(agyConfig, { templatesDir: TEMPLATES_DIR, eol: repoEol });
  assert.equal(rendered.length, 15);

  const checkRes = verifyGeneratedAdapter(agyConfig, rendered);
  assert.deepEqual(checkRes, { verified: true, harnessId: 'agy', fileCount: 15 });

  for (const file of rendered) {
    const absPath = path.join(REPO_ROOT, file.relativePath);
    assert.equal(fs.existsSync(absPath), true, `Expected ${file.relativePath} to exist in repository`);
    const diskBytes = fs.readFileSync(absPath);
    const renderedBytes = Buffer.from(file.content, 'utf8');
    assert.equal(
      Buffer.compare(diskBytes, renderedBytes),
      0,
      `Byte-level mismatch between canonical template output and '${file.relativePath}'`
    );
  }

  const driftCheck = buildAdapters({ repoRoot: REPO_ROOT, checkOnly: true });
  assert.equal(driftCheck.harnesses.length, 4);
});

test('Multi-Platform Contracts (#24, #51) - Happy Path: Claude Code, Codex, and Cursor adapters bundle weave-authoring references with valid frontmatter and zero agy leaks', () => {
  const expectedRefs = [
    'authoring_agent.md',
    'authoring_orchestrator.md',
    'authoring_parallelization.md',
    'authoring_verification.md',
    'authoring_revision.md',
    'authoring_ui.md'
  ];

  for (const harnessId of ['claude-code', 'codex', 'cursor']) {
    const [config] = loadHarnessConfigs(HARNESSES_DIR, harnessId);
    const rendered = renderHarnessFiles(config, { templatesDir: TEMPLATES_DIR, eol: '\n' });
    assert.equal(rendered.length, 13, `${harnessId} must emit 5 protocol files + 6 authoring references + 2 control-plane agents`);

    const verification = verifyGeneratedAdapter(config, rendered);
    assert.equal(verification.verified, true);

    const authoringDoc = rendered.find((f) => f.kind === 'protocol' && f.name === 'weave-authoring');
    assert.ok(authoringDoc);
    const authoringDir = path.posix.dirname(authoringDoc.relativePath);
    for (const refFile of expectedRefs) {
      const expectedRefPath = `${authoringDir}/references/${refFile}`;
      const renderedRef = rendered.find((f) => f.relativePath === expectedRefPath);
      assert.ok(renderedRef, `Expected ${harnessId} to bundle '${expectedRefPath}' referenced by '${authoringDoc.relativePath}'`);
    }

    for (const file of rendered) {
      assert.doesNotMatch(file.content, /\{\{[^}]*\}\}/, `Unresolved token in ${harnessId}:${file.relativePath}`);
      for (const agyToken of AGY_EXCLUSIVE_IDENTIFIERS) {
        const isIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(agyToken);
        if (isIdent) {
          assert.doesNotMatch(
            file.content,
            new RegExp(`\\b${agyToken}\\b`),
            `Antigravity-only identifier '${agyToken}' leaked into ${harnessId}:${file.relativePath}`
          );
        } else {
          assert.equal(
            file.content.includes(agyToken),
            false,
            `Antigravity-only fragment '${agyToken}' leaked into ${harnessId}:${file.relativePath}`
          );
        }
      }
    }

    if (harnessId === 'claude-code') {
      const stageOrch = rendered.find((f) => f.relativePath === '.claude/agents/stage_orchestrator.md');
      assert.ok(stageOrch);
      assert.ok(stageOrch.requiredMcpTools.includes('weave_init'));
      const { frontmatter, body } = parseAdapterFrontmatter(stageOrch.content);
      assert.deepEqual(frontmatter.tools, [
        'Read',
        'Task',
        'mcp__weavemx_weave__weave_init',
        'mcp__weavemx_weave__weave_discover_agents',
        'mcp__weavemx_weave__weave_update',
        'mcp__weavemx_weave__weave_read'
      ]);
      assert.match(body, /Surgical Revision Resume \(`Task`\)/);
      assert.match(body, /resume: "<agentId>"/);
      assert.doesNotMatch(body, /when UUID-formatted/);
    }

    if (harnessId === 'codex') {
      const stageOrch = rendered.find((f) => f.relativePath === '.codex/agents/stage_orchestrator.toml');
      assert.ok(stageOrch);
      const parsedToml = parseAdapterTomlAgent(stageOrch.content);
      assert.equal(parsedToml.name, 'stage_orchestrator');
      assert.equal(parsedToml.model, undefined, 'inherit model is omitted in Codex TOML');
      assert.match(parsedToml.developer_instructions, /`spawn_agent`/);
      assert.match(parsedToml.developer_instructions, /`wait`/);
      assert.match(parsedToml.developer_instructions, /`send_input`/);
    }

    if (harnessId === 'cursor') {
      const orchRule = rendered.find((f) => f.relativePath === '.cursor/rules/weave-orchestrator.mdc');
      assert.ok(orchRule);
      const { frontmatter, body } = parseAdapterFrontmatter(orchRule.content);
      assert.equal(frontmatter.alwaysApply, false);
      assert.match(frontmatter.description, /WeaveMX orchestrator protocol/);
      assert.match(body, /stateless disk-backed fallback/);
    }
  }
});

test('Extensibility (#24) - Happy Path: custom ~25-line Windsurf config renders markdown rules and agents without code changes', () => {
  const windsurfConfig = {
    id: 'windsurf',
    displayName: 'Windsurf Cascade',
    targets: {
      protocolsDir: '.windsurf/rules',
      protocolFormat: 'rule',
      agentsDir: '.windsurf/agents'
    },
    models: { fast: 'fast', inherit: 'inherit' },
    tools: {
      read: 'read_file',
      write: 'write_to_file',
      shell: 'run_command',
      subagent: 'spawn_subagent',
      resume: null
    },
    mcp: {
      style: 'direct',
      serverName: 'weavemx_weave'
    },
    revision: { mode: 'stateless' }
  };

  const rendered = renderHarnessFiles(windsurfConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const verified = verifyGeneratedAdapter(windsurfConfig, rendered);
  assert.equal(verified.verified, true);
  assert.ok(rendered.some((f) => f.relativePath === '.windsurf/rules/weave-orchestrator.md'));
  assert.ok(rendered.some((f) => f.relativePath === '.windsurf/agents/provisioner.md'));

  const ruleDoc = rendered.find((f) => f.relativePath === '.windsurf/rules/weave-agent.md');
  const { frontmatter } = parseAdapterFrontmatter(ruleDoc.content);
  assert.equal(frontmatter.trigger, 'model_decision');
});

test('CLI Execution (#24) - Happy & Failure Paths: scripts/build-adapters.mjs supports --check, --harness, and --out-dir', () => {
  const scriptPath = path.join(REPO_ROOT, 'scripts', 'build-adapters.mjs');
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-adapters-cli-'));

  try {
    const checkOut = execFileSync(process.execPath, [scriptPath, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.match(checkOut, /Verified \[agy\]/);
    assert.match(checkOut, /Verified \[claude-code\]/);

    const singleOutDir = path.join(tmpOut, 'claude-workspace');
    execFileSync(
      process.execPath,
      [scriptPath, '--harness', 'claude-code', '--out-dir', singleOutDir],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    );
    assert.equal(
      fs.existsSync(path.join(singleOutDir, '.claude', 'skills', 'weave-orchestrator', 'SKILL.md')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(singleOutDir, '.claude', 'agents', 'stage_orchestrator.md')),
      true
    );

    const multiOutDir = path.join(tmpOut, 'all-harnesses');
    execFileSync(process.execPath, [scriptPath, '--out-dir', multiOutDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(
      fs.existsSync(path.join(multiOutDir, 'cursor', '.cursor', 'rules', 'weave-agent.mdc')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(multiOutDir, 'codex', '.agents', 'skills', 'weave-agent', 'SKILL.md')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(multiOutDir, 'codex', '.codex', 'agents', 'provisioner.toml')),
      true
    );

    assert.throws(
      () =>
        execFileSync(process.execPath, [scriptPath, '--harness', 'nonexistent'], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          stdio: 'pipe'
        }),
      /CRITICAL: Unknown harness 'nonexistent'/
    );
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('Guard & Failure Paths (#24) - Schema validation, unresolved tokens, agy leaks, and drift detection fail fast', () => {
  const [validClaude] = loadHarnessConfigs(HARNESSES_DIR, 'claude-code');

  // Unknown key in closed schema
  assert.throws(
    () => validateHarnessConfig({ ...validClaude, extraKey: true }),
    /CRITICAL: Unknown key 'extraKey'/
  );

  // Path traversal in target directories
  assert.throws(
    () =>
      validateHarnessConfig({
        ...validClaude,
        targets: { ...validClaude.targets, agentsDir: '../escape' }
      }),
    /CRITICAL: 'targets\.agentsDir' contains invalid path segments/
  );

  // Resume mode missing resume tool or handleKey
  assert.throws(
    () =>
      validateHarnessConfig({
        ...validClaude,
        tools: { ...validClaude.tools, resume: null }
      }),
    /CRITICAL: 'tools\.resume \(required when revision\.mode is "resume"\)' must be a non-empty string/
  );

  // Wrapper style missing wrapperTool
  assert.throws(
    () =>
      validateHarnessConfig({
        ...validClaude,
        mcp: { style: 'wrapper', serverName: 'weavemx_weave' }
      }),
    /CRITICAL: 'mcp\.wrapperTool' must be a non-empty string/
  );

  // Unresolved or unknown template token
  assert.throws(
    () => renderTemplate('Hello {{MISSING_VAR}}', {}),
    /CRITICAL: Unknown template token '\{\{MISSING_VAR\}\}'/
  );
  assert.throws(
    () => renderTemplate('Broken {{bad-token}}', {}),
    /CRITICAL: Unresolved template token '\{\{bad-token\}\}'/
  );

  // Antigravity leak detection on non-agy output
  const cleanRendered = renderHarnessFiles(validClaude, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const leakedFiles = cleanRendered.map((f, idx) =>
    idx === 0 ? { ...f, content: `${f.content}\nLeaked tool call: invoke_subagent\n` } : f
  );
  assert.throws(
    () => verifyGeneratedAdapter(validClaude, leakedFiles),
    /CRITICAL: Antigravity-only identifier 'invoke_subagent' leaked/
  );

  // Drift detection when an in-repo agy file diverges from canonical template
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-drift-check-'));
  try {
    fs.cpSync(path.join(REPO_ROOT, 'adapters'), path.join(tmpRepo, 'adapters'), { recursive: true });
    buildAdapters({ repoRoot: tmpRepo, harnessId: 'agy' });
    const driftedTarget = path.join(tmpRepo, 'agents', 'provisioner.md');
    fs.appendFileSync(driftedTarget, '\n<!-- drifted -->\n', 'utf8');
    assert.throws(
      () => buildAdapters({ repoRoot: tmpRepo, harnessId: 'agy', checkOnly: true }),
      /CRITICAL: Adapter drift detected in 'agents\/provisioner\.md'/
    );
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('YAML 1.2 Protocol Frontmatter Quoting (#64) - .cursor/rules/*.mdc and rule outputs quote single-line descriptions containing ": "', () => {
  const [cursorConfig] = loadHarnessConfigs(HARNESSES_DIR, 'cursor');
  const cursorRendered = renderHarnessFiles(cursorConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const cursorProtocols = cursorRendered.filter((f) => f.kind === 'protocol');
  assert.equal(cursorProtocols.length, 5);

  for (const file of cursorProtocols) {
    assert.match(
      file.content,
      /^---\ndescription: ".*"\nalwaysApply: false\n---/,
      `Expected ${file.relativePath} to emit JSON-quoted YAML 1.2 description`
    );
    const { frontmatter } = parseAdapterFrontmatter(file.content);
    assert.equal(typeof frontmatter.description, 'string');
    assert.ok(frontmatter.description.length > 10);
  }

  const cursorAuthoring = cursorProtocols.find((f) => f.relativePath === '.cursor/rules/weave-authoring.mdc');
  assert.ok(cursorAuthoring);
  const { frontmatter: authoringFm } = parseAdapterFrontmatter(cursorAuthoring.content);
  assert.match(authoringFm.description, /^Authoring guide for WeaveMX: designing decoupled multi-agent pipelines/);

  // 'rule' format (e.g. Windsurf) must also emit quoted description
  const windsurfRuleConfig = {
    id: 'windsurf',
    displayName: 'Windsurf Cascade',
    targets: {
      protocolsDir: '.windsurf/rules',
      protocolFormat: 'rule',
      agentsDir: '.windsurf/agents'
    },
    models: { fast: 'fast', inherit: 'inherit' },
    tools: {
      read: 'read_file',
      write: 'write_to_file',
      shell: 'run_command',
      subagent: 'spawn_subagent',
      resume: null
    },
    mcp: { style: 'direct', serverName: 'weavemx_weave' },
    revision: { mode: 'stateless' }
  };
  const windsurfRendered = renderHarnessFiles(windsurfRuleConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const windsurfAuthoring = windsurfRendered.find((f) => f.relativePath === '.windsurf/rules/weave-authoring.md');
  assert.ok(windsurfAuthoring);
  assert.match(windsurfAuthoring.content, /^---\ntrigger: model_decision\ndescription: "Authoring guide for WeaveMX: /);
  const { frontmatter: windsurfFm } = parseAdapterFrontmatter(windsurfAuthoring.content);
  assert.match(windsurfFm.description, /^Authoring guide for WeaveMX: designing decoupled multi-agent pipelines/);
});

test('parseAdapterFrontmatter Hardening (#64) - Happy Paths: inline # comments, list comments/blank lines, [] vs bare key:, escaped quotes, and | block scalars', () => {
  const doc = [
    '---',
    '# Top-level comment',
    'name: stage1_writer # trailing comment on plain scalar',
    'model: flash # NEVER use flash_lite',
    'subagent: true # boolean comment',
    'alwaysApply: false # false comment',
    'nullableA: null # explicit null',
    'nullableB: ~ # tilde null',
    'bareEmptyKey:',
    'bareCommentedKey: # comment right after colon with zero list items',
    'emptyArray: [] # empty inline sequence',
    'quotedArrayLiteral: "[]"',
    'quotedBoolLiteral: "true"',
    'singleQuotedBoolLiteral: \'false\'',
    'doubleQuoted: "Authoring guide for \\"WeaveMX\\": #1\\nLine 2" # comment after double-quoted scalar',
    'singleQuoted: \'It\'\'s WeaveMX\'\'s rule: #1\' # comment after single-quoted scalar',
    'emptySingleQuoted: \'\'',
    'emptyDoubleQuoted: ""',
    'safeColonToken: weavemx:provisioner # colon not followed by space is valid YAML 1.2',
    'urlWithFragment: https://example.com/docs#section # trailing comment after URL fragment',
    'tools: # list header comment',
    '  # Primary read tool',
    '  - view_file',
    '',
    '  # Built-in tool with colon inside inline comment',
    '  - <builtin_tool> # Built-in tools ONLY: view_file, write_to_file, search_web, run_command',
    '  - "quoted: tool" # comment after quoted list item',
    '  - \'single\'\'quoted: tool\'',
    '  # Trailing list comment before next key',
    '',
    'literalPipe: |',
    '  # Markdown Heading Inside Block',
    '',
    '  First paragraph: with unquoted colon.',
    '    - indented bullet 1',
    '    - indented bullet 2',
    '',
    '  Second paragraph.',
    '',
    'literalStrip: |-',
    '    Indented line 1',
    '  Base line 2',
    '',
    '  Base line 3',
    'foldedBlock: >-',
    '  Folded line one:',
    '  folded line two.',
    '---',
    '# Body Heading',
    'Body text.'
  ].join('\n');

  const { frontmatter, body } = parseAdapterFrontmatter(doc);
  assert.equal(frontmatter.name, 'stage1_writer');
  assert.equal(frontmatter.model, 'flash');
  assert.equal(frontmatter.subagent, true);
  assert.equal(frontmatter.alwaysApply, false);
  assert.equal(frontmatter.nullableA, null);
  assert.equal(frontmatter.nullableB, null);
  assert.equal(frontmatter.bareEmptyKey, null);
  assert.equal(frontmatter.bareCommentedKey, null);
  assert.deepEqual(frontmatter.emptyArray, []);
  assert.equal(frontmatter.quotedArrayLiteral, '[]');
  assert.equal(frontmatter.quotedBoolLiteral, 'true');
  assert.equal(frontmatter.singleQuotedBoolLiteral, 'false');
  assert.equal(frontmatter.doubleQuoted, 'Authoring guide for "WeaveMX": #1\nLine 2');
  assert.equal(frontmatter.singleQuoted, "It's WeaveMX's rule: #1");
  assert.equal(frontmatter.emptySingleQuoted, '');
  assert.equal(frontmatter.emptyDoubleQuoted, '');
  assert.equal(frontmatter.safeColonToken, 'weavemx:provisioner');
  assert.equal(frontmatter.urlWithFragment, 'https://example.com/docs#section');
  assert.deepEqual(frontmatter.tools, [
    'view_file',
    '<builtin_tool>',
    'quoted: tool',
    "single'quoted: tool"
  ]);
  assert.equal(
    frontmatter.literalPipe,
    [
      '# Markdown Heading Inside Block',
      '',
      'First paragraph: with unquoted colon.',
      '  - indented bullet 1',
      '  - indented bullet 2',
      '',
      'Second paragraph.'
    ].join('\n')
  );
  assert.equal(
    frontmatter.literalStrip,
    ['  Indented line 1', 'Base line 2', '', 'Base line 3'].join('\n')
  );
  assert.equal(frontmatter.foldedBlock, 'Folded line one: folded line two.');
  assert.equal(body, '# Body Heading\nBody text.');
});

test('parseAdapterFrontmatter Security & YAML 1.2 Guards (#64) - Rejects __proto__/constructor/prototype keys, unquoted ": ", and malformed quotes', () => {
  // Forbidden prototype keys across scalar, list, block scalar, and quoted key forms
  const protoPayloads = [
    '---\n__proto__: polluted\n---\nBody\n',
    '---\n__proto__:\n  - polluted\n---\nBody\n',
    '---\n__proto__: >-\n  polluted\n---\nBody\n',
    '---\nconstructor: polluted\n---\nBody\n',
    '---\nprototype: polluted\n---\nBody\n',
    '---\n"__proto__": polluted\n---\nBody\n',
    "---\n'__proto__': polluted\n---\nBody\n"
  ];
  for (const payload of protoPayloads) {
    assert.throws(
      () => parseAdapterFrontmatter(payload),
      /CRITICAL: Forbidden prototype key/,
      `Expected prototype key guard to reject payload:\n${payload}`
    );
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf({}), Object.prototype);

  // Unquoted ': ' or trailing ':' in plain scalars and list items
  assert.throws(
    () =>
      parseAdapterFrontmatter(
        '---\ndescription: Authoring guide for WeaveMX: designing decoupled pipelines\n---\nBody\n'
      ),
    /CRITICAL: Unquoted ': ' is invalid in YAML 1.2 plain scalar/
  );
  assert.throws(
    () => parseAdapterFrontmatter('---\ndescription: Trailing colon:\n---\nBody\n'),
    /CRITICAL: Unquoted ': ' is invalid in YAML 1.2 plain scalar/
  );
  assert.throws(
    () => parseAdapterFrontmatter('---\ntools:\n  - nested: mapping\n---\nBody\n'),
    /CRITICAL: Unquoted ': ' is invalid in YAML 1.2 plain scalar/
  );

  // Invalid double/single quoted escapes or unterminated quotes
  assert.throws(
    () => parseAdapterFrontmatter('---\ndescription: "bad \\q escape"\n---\nBody\n'),
    /CRITICAL: Invalid double-quoted YAML scalar/
  );
  assert.throws(
    () => parseAdapterFrontmatter('---\ndescription: "unterminated\n---\nBody\n'),
    /CRITICAL: Unterminated double-quoted YAML scalar/
  );
  assert.throws(
    () => parseAdapterFrontmatter("---\ndescription: 'unterminated\n---\nBody\n"),
    /CRITICAL: Unterminated single-quoted YAML scalar/
  );
  assert.throws(
    () => parseAdapterFrontmatter('---\ndescription: "quoted" trailing_junk\n---\nBody\n'),
    /CRITICAL: Invalid trailing characters after double-quoted YAML scalar/
  );
});

test('OpenAI Codex Adapter Alignment (#65) - emits .agents/skills, TOML agents, exec_command/apply_patch, and spawn_agent + wait + send_input', () => {
  const [codexConfig] = loadHarnessConfigs(HARNESSES_DIR, 'codex');
  assert.equal(codexConfig.targets.protocolsDir, '.agents/skills');
  assert.equal(codexConfig.targets.agentFormat, 'toml');
  assert.equal(codexConfig.tools.read, 'exec_command');
  assert.equal(codexConfig.tools.write, 'apply_patch');
  assert.equal(codexConfig.tools.subagent, 'spawn_agent');
  assert.equal(codexConfig.tools.wait, 'wait');
  assert.equal(codexConfig.tools.resume, 'send_input');

  const rendered = renderHarnessFiles(codexConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  for (const file of rendered) {
    assert.equal(file.content.includes('read_file'), false, `Unexpected read_file in ${file.relativePath}`);
    assert.equal(file.content.includes('write_file'), false, `Unexpected write_file in ${file.relativePath}`);
  }

  const provisioner = rendered.find((f) => f.relativePath === '.codex/agents/provisioner.toml');
  assert.ok(provisioner);
  const provToml = parseAdapterTomlAgent(provisioner.content);
  assert.equal(provToml.name, 'provisioner');
  assert.equal(provToml.model, 'gpt-5-mini');
  assert.match(provToml.developer_instructions, /`exec_command`/);

  const orchSkill = rendered.find((f) => f.relativePath === '.agents/skills/weave-orchestrator/SKILL.md');
  assert.ok(orchSkill);
  assert.match(orchSkill.content, /`spawn_agent`/);
  assert.match(orchSkill.content, /`wait`/);
  assert.match(orchSkill.content, /`send_input`/);
});

test('Harness Trigger Rules, Cursor Rule Paths & Single-Level Subagent Nesting (#66)', () => {
  const [claudeConfig] = loadHarnessConfigs(HARNESSES_DIR, 'claude-code');
  const [codexConfig] = loadHarnessConfigs(HARNESSES_DIR, 'codex');
  const [cursorConfig] = loadHarnessConfigs(HARNESSES_DIR, 'cursor');

  assert.equal(claudeConfig.supportsNestedSubagents, false);
  assert.equal(cursorConfig.supportsNestedSubagents, false);

  const claudeFiles = renderHarnessFiles(claudeConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const codexFiles = renderHarnessFiles(codexConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });
  const cursorFiles = renderHarnessFiles(cursorConfig, { templatesDir: TEMPLATES_DIR, eol: '\n' });

  // 1. Trigger placement & frontmatter per harness
  const claudeOrchAuth = claudeFiles.find((f) => f.relativePath.endsWith('/references/authoring_orchestrator.md'));
  assert.match(claudeOrchAuth.content, /\.claude\/rules\/orchestrator_trigger\.md/);
  assert.doesNotMatch(claudeOrchAuth.content, /\.claude\/skills\/orchestrator_trigger\.md/);
  assert.doesNotMatch(claudeOrchAuth.content, /trigger:\s*always_on/);

  const codexOrchAuth = codexFiles.find((f) => f.relativePath.endsWith('/references/authoring_orchestrator.md'));
  assert.match(codexOrchAuth.content, /`AGENTS\.md`/);
  assert.doesNotMatch(codexOrchAuth.content, /\.agents\/skills\/orchestrator_trigger\.md/);
  assert.doesNotMatch(codexOrchAuth.content, /trigger:\s*always_on/);

  const cursorOrchAuth = cursorFiles.find((f) => f.relativePath.endsWith('/references/authoring_orchestrator.md'));
  assert.match(cursorOrchAuth.content, /\.cursor\/rules\/orchestrator_trigger\.mdc/);
  assert.match(cursorOrchAuth.content, /alwaysApply:\s*true/);
  assert.doesNotMatch(cursorOrchAuth.content, /trigger:\s*always_on/);

  // 2. Cursor worker agents receive explicit <workspace_root>/.cursor/rules/weave-agent.mdc path
  const cursorAgentAuth = cursorFiles.find((f) => f.relativePath.endsWith('/references/authoring_agent.md'));
  assert.match(cursorAgentAuth.content, /<workspace_root>\/\.cursor\/rules\/weave-agent\.mdc/);

  // 3. Single-level subagent hosts execute stage Phase 1 & 2 from Root Orchestrator
  const claudeOrchSkill = claudeFiles.find((f) => f.relativePath === '.claude/skills/weave-orchestrator/SKILL.md');
  assert.match(claudeOrchSkill.content, /Single-Level Subagent Host/);
  assert.doesNotMatch(claudeOrchSkill.content, /Root Orchestrator \*\*never\*\* runs `provisioner` or stage workers directly/);

  const cursorOrchRule = cursorFiles.find((f) => f.relativePath === '.cursor/rules/weave-orchestrator.mdc');
  assert.match(cursorOrchRule.content, /Single-Level Subagent Host/);
  assert.doesNotMatch(cursorOrchRule.content, /Root Orchestrator \*\*never\*\* runs `provisioner` or stage workers directly/);
});

test('Static DFG Verifier & Agent Authoring Strict Input Resolution (#67)', () => {
  for (const harnessId of ['agy', 'claude-code', 'codex', 'cursor']) {
    const [config] = loadHarnessConfigs(HARNESSES_DIR, harnessId);
    const files = renderHarnessFiles(config, { templatesDir: TEMPLATES_DIR, eol: '\n' });
    const agentAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_agent.md'));
    const verifyAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_verification.md'));

    assert.match(agentAuth.content, /- draft\.md: \$\{RUN_DIR\}\/01_draft\.md/);
    assert.doesNotMatch(agentAuth.content, /- draft\.md: 01_draft\.md/);

    assert.match(verifyAuth.content, /lacking `\$\{RUN_DIR\}\/` or `\$\{PROJECT_DIR\}\/`/);
    assert.match(verifyAuth.content, /\$\{PROJECT_DIR\}\/prompts\/personas\/<host_id>\.md/);
    assert.doesNotMatch(verifyAuth.content, /Paths starting with `\.\/` or `\.\.\/` resolve \*\*exclusively\*\* against `agentDir`/);
  }
});

test('buildAdapters --check --out-dir, dryRun, dist Cleanup, CLI --help & Schema Sync (Issue #75)', async () => {
  const { buildTemplateContext } = await import('../src/adapter_builder.mjs');
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'weavemx-issue75-'));

  try {
    // 1. checkOnly with explicit outDir fails when files are missing on disk
    const nonExistentOut = path.join(tmpOut, 'missing-target');
    assert.throws(
      () => buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'claude-code', outDir: nonExistentOut, checkOnly: true }),
      /CRITICAL: Missing expected adapter file/
    );

    // dryRun previews without writing or requiring outDir on disk
    const dryRes = buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'claude-code', outDir: nonExistentOut, dryRun: true });
    assert.equal(dryRes.harnesses[0].files.length, 13);
    assert.equal(fs.existsSync(nonExistentOut), false);

    // Build to outDir -> checkOnly passes -> mutate one file -> checkOnly detects drift
    const builtOut = path.join(tmpOut, 'claude-built');
    buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'claude-code', outDir: builtOut });
    assert.doesNotThrow(() =>
      buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'claude-code', outDir: builtOut, checkOnly: true })
    );
    const sampleSkill = path.join(builtOut, '.claude', 'skills', 'weave-agent', 'SKILL.md');
    fs.appendFileSync(sampleSkill, '\n<!-- drift -->\n', 'utf8');
    assert.throws(
      () => buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'claude-code', outDir: builtOut, checkOnly: true }),
      /CRITICAL: Adapter drift detected/
    );

    // 2. Full default dist/adapters/<id> build cleans stale files
    const distCursorDir = path.join(REPO_ROOT, 'dist', 'adapters', 'cursor');
    fs.mkdirSync(distCursorDir, { recursive: true });
    const staleFile = path.join(distCursorDir, 'stale_obsolete_file.mdc');
    fs.writeFileSync(staleFile, 'stale', 'utf8');
    buildAdapters({ repoRoot: REPO_ROOT, harnessId: 'cursor' });
    assert.equal(fs.existsSync(staleFile), false, 'Default dist build must clean stale files');

    // 3. CLI --help exits 0 and prints usage without building
    const helpOut = execFileSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-adapters.mjs'), '--help'], {
      encoding: 'utf8'
    });
    assert.match(helpOut, /Usage: node scripts\/build-adapters\.mjs/);
    assert.match(helpOut, /--check/);

    // 4. validateHarnessConfig checks $schema, optional wrapperTool/toolPrefix/handleKey, and direct style ignores toolPrefix
    const [cursorBase] = loadHarnessConfigs(HARNESSES_DIR, 'cursor');
    assert.throws(
      () => validateHarnessConfig({ ...cursorBase, $schema: 123 }),
      /CRITICAL: '\$schema' must be a non-empty string/
    );
    assert.throws(
      () => validateHarnessConfig({ ...cursorBase, mcp: { ...cursorBase.mcp, wrapperTool: '' } }),
      /CRITICAL: 'mcp\.wrapperTool' must be a non-empty string/
    );
    const [agyBase] = loadHarnessConfigs(HARNESSES_DIR, 'agy');
    assert.throws(
      () => validateHarnessConfig({ ...agyBase, mcp: { ...agyBase.mcp, toolPrefix: 42 } }),
      /CRITICAL: 'mcp\.toolPrefix' must be a string/
    );
    assert.throws(
      () => validateHarnessConfig({ ...cursorBase, revision: { mode: 'stateless', handleKey: '' } }),
      /CRITICAL: 'revision\.handleKey' must be a non-empty string/
    );

    const directWithPrefixCtx = buildTemplateContext({
      ...cursorBase,
      mcp: { ...cursorBase.mcp, style: 'direct', toolPrefix: 'SHOULD_BE_IGNORED__' }
    });
    assert.doesNotMatch(directWithPrefixCtx.AGENT_STAGE_ORCHESTRATOR_FRONTMATTER, /SHOULD_BE_IGNORED__/);

    // 5. schema.json includes conditional allOf rules and minLength constraints
    const schema = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'adapters', 'schema.json'), 'utf8'));
    assert.equal(Array.isArray(schema.allOf), true);
    assert.equal(schema.allOf.length, 3);
    assert.equal(schema.properties.$schema.minLength, 1);
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
    fs.rmSync(path.join(REPO_ROOT, 'dist'), { recursive: true, force: true });
  }
});

test('Cross-Harness Leak Guards, Resume Grammar, Post-Compaction Recovery & Stale Prose Cleanup (Issue #76)', () => {
  for (const token of ['ask_question', 'TypeName:', 'trigger: always_on', 'sidecar_sdk']) {
    assert.equal(AGY_EXCLUSIVE_IDENTIFIERS.includes(token), true, `Expected AGY_EXCLUSIVE_IDENTIFIERS to include '${token}'`);
  }

  for (const harnessId of ['agy', 'claude-code', 'codex', 'cursor']) {
    const [config] = loadHarnessConfigs(HARNESSES_DIR, harnessId);
    const files = renderHarnessFiles(config, { templatesDir: TEMPLATES_DIR, eol: '\n' });

    const orchDoc = files.find((f) => f.kind === 'protocol' && f.name === 'weave-orchestrator');
    const revAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_revision.md'));
    const parAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_parallelization.md'));
    const uiAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_ui.md'));
    const agentAuth = files.find((f) => f.relativePath.endsWith('/references/authoring_agent.md'));

    // 1. Zero doubled "via resuming via" grammar in any rendered file
    for (const f of files) {
      assert.doesNotMatch(f.content, /\bvia resuming via\b/i, `Doubled 'via resuming via' in ${harnessId}:${f.relativePath}`);
    }

    // 2. Stale Tier 1 / Tier 2 prose and Example B outputs boilerplate removed everywhere
    assert.doesNotMatch(revAuth.content, /Tier 1|Tier 2/i);
    assert.match(revAuth.content, /declared `inputs`.*`Runtime Parameters`/);
    assert.doesNotMatch(agentAuth.content, /\(outputs:\s*`\["illustration\.png"\]`\)/);

    // 3. Multi-stage post-compaction / on-disk conversation_id recovery supported in weave-orchestrator
    assert.match(orchDoc.content, /filter_status: "completed"/);

    // 4. Non-agy harnesses never leak ask_question, TypeName:, trigger: always_on, or sidecar_sdk
    if (harnessId !== 'agy') {
      assert.doesNotMatch(revAuth.content, /\bask_question\b/);
      assert.doesNotMatch(parAuth.content, /TypeName:/);
      assert.doesNotMatch(uiAuth.content, /\bsidecar_sdk\b/);
    }
  }
});




