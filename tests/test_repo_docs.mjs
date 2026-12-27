import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_FRONTMATTER_KEYS } from '../src/frontmatter.mjs';
import { TOOLS } from '../src/tool_schemas.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Verifies that a string contains strictly 7-bit printable ASCII or standard whitespace.
 * @param {string} text
 * @returns {{ ok: boolean, line?: number, col?: number, codePoint?: number }}
 */
function checkStrictAscii(text) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (let j = 0; j < line.length; j++) {
      const code = line.charCodeAt(j);
      if (code > 0x7f) {
        return { ok: false, line: i + 1, col: j + 1, codePoint: line.codePointAt(j) };
      }
    }
  }
  return { ok: true };
}

test('Repository Polish (R11) - Happy Path: root MIT LICENSE exists and is strict ASCII', () => {
  const licensePath = path.join(REPO_ROOT, 'LICENSE');
  assert.equal(fs.existsSync(licensePath), true, 'Root LICENSE file must exist');

  const content = fs.readFileSync(licensePath, 'utf8');
  assert.match(content, /^MIT License\b/);
  assert.match(content, /Permission is hereby granted, free of charge/);
  assert.match(content, /THE SOFTWARE IS PROVIDED "AS IS"/);

  const asciiCheck = checkStrictAscii(content);
  assert.equal(
    asciiCheck.ok,
    true,
    `LICENSE contains non-ASCII character at line ${asciiCheck.line}, col ${asciiCheck.col}`
  );
});

test('Repository Polish (R11) - Happy Path: README.md is strict ASCII and documents MCP tools, weave.md keys, and UI sidecar', () => {
  const readmePath = path.join(REPO_ROOT, 'README.md');
  assert.equal(fs.existsSync(readmePath), true, 'Root README.md must exist');

  const readme = fs.readFileSync(readmePath, 'utf8');
  const asciiCheck = checkStrictAscii(readme);
  assert.equal(
    asciiCheck.ok,
    true,
    `README.md contains non-ASCII character U+${(asciiCheck.codePoint || 0).toString(16).toUpperCase()} at line ${asciiCheck.line}, col ${asciiCheck.col}`
  );

  // Installation & MCP setup coverage
  assert.match(readme, /weavemx_weave/);
  assert.match(readme, /src\/mcp_server\.mjs/);
  assert.match(readme, /sidecar:\/\/weavemx\/panel\//);

  for (const tool of TOOLS) {
    assert.equal(
      readme.includes(`\`${tool.name}\``),
      true,
      `README.md must document MCP tool '${tool.name}'`
    );
  }

  // Closed weave.md frontmatter key coverage
  for (const key of ALLOWED_FRONTMATTER_KEYS) {
    assert.equal(
      readme.includes(key),
      true,
      `README.md must document weave.md frontmatter key '${key}'`
    );
  }

  // Relative file links in README.md (excluding fenced code blocks of 3+ backticks, inline code, and URI schemes) must resolve
  const outsideCode = readme.replace(/(`{3,})[\s\S]*?\1/g, '').replace(/`[^`\n]+`/g, '');
  const linkRegex = /\[[^\]]+\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRegex.exec(outsideCode)) !== null) {
    const target = match[1].trim();
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) {
      continue;
    }
    const cleanRel = target.split('#')[0];
    const resolved = path.resolve(REPO_ROOT, cleanRel);
    assert.equal(
      fs.existsSync(resolved),
      true,
      `Broken relative link '${target}' in README.md`
    );
  }
});

test('Repository Polish (R11) - Failure/Guard Path: checkStrictAscii rejects Unicode emojis and punctuation', () => {
  assert.equal(checkStrictAscii('Clean ASCII text -- -> "quotes"\n').ok, true);
  assert.equal(checkStrictAscii('Emoji 🚀 header').ok, false);
  assert.equal(checkStrictAscii('Em-dash — text').ok, false);
});

test('Repository Polish (R11) - Happy Path: examples/kidswiki markdown specifications and workflow graph SVG exist, are linked from README.md, and are strict ASCII', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /!\[KidsWiki Workflow Graph\]\(assets\/kidswiki_graph\.svg\)/);

  const svgPath = path.join(REPO_ROOT, 'assets', 'kidswiki_graph.svg');
  assert.equal(fs.existsSync(svgPath), true, 'Missing assets/kidswiki_graph.svg');
  const svgContent = fs.readFileSync(svgPath, 'utf8');
  assert.equal(checkStrictAscii(svgContent).ok, true, 'assets/kidswiki_graph.svg must be strict ASCII');
  assert.match(svgContent, /<svg\b/);

  const expectedExampleFiles = [
    'examples/kidswiki/orchestrator.md',
    'examples/kidswiki/orchestrator_trigger.md',
    'examples/kidswiki/orchestrator/stage1_editorial.md',
    'examples/kidswiki/orchestrator/stage2_publishing.md',
    'examples/kidswiki/.agent/agents/stage1_writer.md',
    'examples/kidswiki/.agent/agents/stage1_fact_checker.md',
    'examples/kidswiki/.agent/agents/stage1_age_checker.md',
    'examples/kidswiki/.agent/agents/stage2_illustrator.md'
  ];

  for (const relPath of expectedExampleFiles) {
    const absPath = path.join(REPO_ROOT, relPath);
    assert.equal(fs.existsSync(absPath), true, `Missing KidsWiki example file: ${relPath}`);
    assert.equal(
      readme.includes(`(${relPath})`),
      true,
      `README.md must link to '${relPath}'`
    );

    const content = fs.readFileSync(absPath, 'utf8');
    const asciiCheck = checkStrictAscii(content);
    assert.equal(
      asciiCheck.ok,
      true,
      `${relPath} contains non-ASCII character at line ${asciiCheck.line}, col ${asciiCheck.col}`
    );
    assert.equal(content.includes('TUTORIAL.md'), false, `Stale TUTORIAL.md link in ${relPath}`);
  }
});

test('Repository Polish (R11) - Guard Path: docs/TUTORIAL.md is removed and no tracked docs/configs reference it', () => {
  const tutorialPath = path.join(REPO_ROOT, 'docs', 'TUTORIAL.md');
  assert.equal(fs.existsSync(tutorialPath), false, 'docs/TUTORIAL.md must be removed');

  const filesToCheck = [
    path.join(REPO_ROOT, 'README.md'),
    path.join(REPO_ROOT, 'plugin.json'),
    path.join(REPO_ROOT, 'package.json'),
    path.join(REPO_ROOT, 'rules', 'minimal_frontmatter.md')
  ];

  for (const filePath of filesToCheck) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.equal(
      content.includes('TUTORIAL.md'),
      false,
      `Stale TUTORIAL.md reference found in ${path.relative(REPO_ROOT, filePath)}`
    );
  }
});

test('Install Guides & Release Workflow (#26) - README.md provides self-contained collapsible per-platform guides', () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  const startIdx = readme.indexOf('## Installation and Setup');
  const endIdx = readme.indexOf('### MCP Tools (`weavemx_weave`)');
  assert.notEqual(startIdx, -1, 'README.md must contain Installation and Setup section');
  assert.notEqual(endIdx, -1, 'README.md must contain MCP Tools subsection');
  assert.ok(endIdx > startIdx, 'MCP Tools subsection must follow Installation and Setup');

  const installSection = readme.slice(startIdx, endIdx);
  const asciiCheck = checkStrictAscii(installSection);
  assert.equal(
    asciiCheck.ok,
    true,
    `Installation and Setup contains non-ASCII character at line ${asciiCheck.line}, col ${asciiCheck.col}`
  );

  // Extract all <details...>...</details> blocks in Installation and Setup
  const detailsRegex = /<details(\s+open)?>([\s\S]*?)<\/details>/g;
  const blocks = [];
  let m;
  while ((m = detailsRegex.exec(installSection)) !== null) {
    blocks.push({ open: Boolean(m[1]), body: m[2] });
  }
  assert.equal(blocks.length, 4, 'Installation and Setup must contain exactly 4 <details> blocks');

  // 1. Antigravity App (expanded by default)
  assert.equal(blocks[0].open, true, '1. Antigravity App block must be <details open>');
  assert.match(blocks[0].body, /1\. Antigravity App/);
  assert.match(blocks[0].body, /git clone https:\/\/github\.com\/axiomfab\/weavemx\.git/);

  // 2. Antigravity IDE & VS Code (collapsed, self-contained)
  assert.equal(blocks[1].open, false, '2. Antigravity IDE & VS Code block must be collapsed by default');
  assert.match(blocks[1].body, /2\. Antigravity IDE &amp; VS Code/);
  assert.match(blocks[1].body, /git clone https:\/\/github\.com\/axiomfab\/weavemx\.git/);
  assert.match(blocks[1].body, /code --install-extension[^\n]*weavemx-viewer\.vsix/);

  // 3. Cursor (collapsed, self-contained)
  assert.equal(blocks[2].open, false, '3. Cursor block must be collapsed by default');
  assert.match(blocks[2].body, /3\. Cursor/);
  assert.match(blocks[2].body, /git clone https:\/\/github\.com\/axiomfab\/weavemx\.git/);
  assert.match(blocks[2].body, /install-cursor\.mjs/);
  assert.match(blocks[2].body, /cursor --install-extension[^\n]*weavemx-viewer\.vsix/);

  // 4. Codex, Claude Code, Windsurf & Other Harnesses (collapsed placeholder + standalone MCP JSON)
  assert.equal(blocks[3].open, false, '4. Other Harnesses block must be collapsed by default');
  assert.match(blocks[3].body, /4\. Codex, Claude Code, Windsurf &amp; Other Harnesses/);
  assert.match(blocks[3].body, /contact@axiomfab\.org/);
  assert.match(blocks[3].body, /"mcpServers"/);
  assert.match(blocks[3].body, /src\/mcp_server\.mjs/);
});

test('Install Guides & Release Workflow (#26) - release.yml builds and attaches weavemx-viewer.vsix on Release Please cut', () => {
  const releasePath = path.join(REPO_ROOT, '.github', 'workflows', 'release.yml');
  assert.equal(fs.existsSync(releasePath), true, '.github/workflows/release.yml must exist');

  const content = fs.readFileSync(releasePath, 'utf8');
  const asciiCheck = checkStrictAscii(content);
  assert.equal(asciiCheck.ok, true, '.github/workflows/release.yml must be strict ASCII');

  assert.match(content, /googleapis\/release-please-action@v\d+/);
  assert.match(content, /steps\.release\.outputs\.release_created == 'true'/);
  assert.match(content, /npm run build:vsix/);
  assert.match(content, /gh release upload[\s\S]*extensions\/vscode-viewer\/weavemx-viewer\.vsix/);
});

test('Weave Authoring Docs (#38) - clarify that output wildcards are restricted to dynamic collections and never misused for fixed known files', () => {
  const refsDir = path.join(REPO_ROOT, 'skills', 'weave-authoring', 'references');

  const orchGuide = fs.readFileSync(path.join(refsDir, 'authoring_orchestrator.md'), 'utf8');
  assert.match(orchGuide, /Strict Wildcard Discipline/i);
  assert.match(orchGuide, /NEVER.*fixed.*known/i);
  assert.match(orchGuide, /at least one/i);

  const agentGuide = fs.readFileSync(path.join(refsDir, 'authoring_agent.md'), 'utf8');
  assert.match(agentGuide, /Output Target/);
  assert.match(agentGuide, /never.*fixed known files/i);

  const verifyGuide = fs.readFileSync(path.join(refsDir, 'authoring_verification.md'), 'utf8');
  assert.match(verifyGuide, /No Misused Output Wildcards/i);
  assert.match(verifyGuide, /fixed.*known.*files/i);
});

test('KidsWiki Illustrator & Aliased Input Guidance (Issue #52) - uses built-in generate_image + run_command without phantom image-generator subagent and documents Resolved paths reads', () => {
  const illustratorPath = path.join(REPO_ROOT, 'examples', 'kidswiki', '.agent', 'agents', 'stage2_illustrator.md');
  const illustrator = fs.readFileSync(illustratorPath, 'utf8');
  assert.equal(illustrator.includes('image-generator'), false, 'stage2_illustrator.md must not reference phantom image-generator subagent');
  assert.match(illustrator, /- generate_image/);
  assert.match(illustrator, /- run_command/);

  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.equal(readme.includes('image-generator'), false, 'README.md must not reference phantom image-generator subagent');

  const weaveAgentSkill = fs.readFileSync(path.join(REPO_ROOT, 'skills', 'weave-agent', 'SKILL.md'), 'utf8');
  assert.match(weaveAgentSkill, /Inputs Are Not Copied into CWD/);
  assert.match(weaveAgentSkill, /Resolved paths/);
});

test('Repository Hygiene (Issue #57) - relocates docs-ascii.md to .agents/rules/, moves UI working docs into docs/ui-mocks/, and deduplicates .gitignore', () => {
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'docs-ascii.md')), false, 'Misplaced root docs-ascii.md must be removed');
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'ui-inventory.md')), false, 'Root ui-inventory.md must be moved to docs/ui-mocks/');
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'ui-mockups.md')), false, 'Root ui-mockups.md must be moved to docs/ui-mocks/');

  const rulePath = path.join(REPO_ROOT, '.agents', 'rules', 'docs-ascii.md');
  assert.equal(fs.existsSync(rulePath), true, '.agents/rules/docs-ascii.md must exist');
  const ruleContent = fs.readFileSync(rulePath, 'utf8');
  assert.match(ruleContent, /trigger:\s*glob/);
  assert.doesNotMatch(ruleContent, /"\*\*\/\*\.md"/);

  for (const docName of ['ui-inventory.md', 'ui-mockups.md']) {
    const docPath = path.join(REPO_ROOT, 'docs', 'ui-mocks', docName);
    assert.equal(fs.existsSync(docPath), true, `docs/ui-mocks/${docName} must exist`);
    const docText = fs.readFileSync(docPath, 'utf8');
    const outsideCode = docText.replace(/(`{3,})[\s\S]*?\1/g, '').replace(/`[^`\n]+`/g, '');
    const linkRegex = /\[[^\]]*\]\(([^)]+)\)/g;
    let m;
    while ((m = linkRegex.exec(outsideCode)) !== null) {
      const target = m[1].trim();
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
      const resolved = path.resolve(path.dirname(docPath), target.split('#')[0]);
      assert.equal(fs.existsSync(resolved), true, `Broken relative link '${target}' in docs/ui-mocks/${docName}`);
    }
  }

  const gitignoreLines = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));
  assert.equal(new Set(gitignoreLines).size, gitignoreLines.length, '.gitignore must not contain duplicate entries');
});

test('Examples Links, Sidecar Kit Optional Assets & Anti-UI-Slop Playbooks (Issue #83)', async () => {
  // 1. Recursively check all relative Markdown links across examples/**/*.md (excluding images intended as runtime outputs like ./02_illustration.png inside inline code/fences)
  function collectMarkdownFiles(dirPath) {
    const results = [];
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const abs = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        results.push(...collectMarkdownFiles(abs));
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(abs);
      }
    }
    return results;
  }

  const exampleMdFiles = collectMarkdownFiles(path.join(REPO_ROOT, 'examples'));
  assert.ok(exampleMdFiles.length >= 8, 'Expected KidsWiki example Markdown files under examples/');
  for (const mdPath of exampleMdFiles) {
    const raw = fs.readFileSync(mdPath, 'utf8');
    const outsideCode = raw.replace(/(`{3,})[\s\S]*?\1/g, '').replace(/`[^`\n]+`/g, '');
    const linkRegex = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;
    let m;
    while ((m = linkRegex.exec(outsideCode)) !== null) {
      const target = m[1].trim();
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue;
      const cleanRel = target.split('#')[0];
      const resolved = path.resolve(path.dirname(mdPath), cleanRel);
      assert.equal(
        fs.existsSync(resolved),
        true,
        `Broken relative Markdown link '${target}' in ${path.relative(REPO_ROOT, mdPath)}`
      );
    }
  }

  // 2. Importing .agents/references/antigravity-sidecar-kit/lib/ui.mjs succeeds without ENOENT when optional UI asset files are absent
  const uiMod = await import('../.agents/references/antigravity-sidecar-kit/lib/ui.mjs');
  assert.equal(Array.isArray(uiMod.ALL_AGY_UI_MODULES), true);
  assert.equal(typeof uiMod.buildAgyUiCss('all'), 'string');
  assert.match(uiMod.buildAgyUiJs('core'), /enabledModules/);

  // 3. Every reference/*.md or references/*.md path mentioned in .agents/skills/anti-ui-slop/SKILL.md exists on disk
  const antiSlopDir = path.join(REPO_ROOT, '.agents', 'skills', 'anti-ui-slop');
  const antiSlopSkill = fs.readFileSync(path.join(antiSlopDir, 'SKILL.md'), 'utf8');
  const refMatches = [...antiSlopSkill.matchAll(/\breferences?\/[A-Za-z0-9_.-]+\.md\b/g)].map((hit) => hit[0]);
  assert.ok(refMatches.includes('reference/audit.md'));
  for (const relRef of refMatches) {
    assert.equal(
      fs.existsSync(path.join(antiSlopDir, relRef)),
      true,
      `Missing reference file '${relRef}' referenced in .agents/skills/anti-ui-slop/SKILL.md`
    );
  }
});

test('Rule Scoping, 4-Way Version Parity, README/DESIGN Alignment & CI Workflow Hardening (Issue #85)', async () => {
  const vm = await import('node:vm');

  // 1. 4-way version parity across package.json, plugin.json, extensions/vscode-viewer/package.json, and .release-please-manifest.json
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const pluginManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
  const viewerPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'extensions', 'vscode-viewer', 'package.json'), 'utf8'));
  const releaseManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.release-please-manifest.json'), 'utf8'));

  assert.match(rootPkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pluginManifest.version, rootPkg.version, 'plugin.json version must match package.json');
  assert.equal(viewerPkg.version, rootPkg.version, 'extensions/vscode-viewer/package.json version must match package.json');
  assert.equal(releaseManifest['.'], rootPkg.version, '.release-please-manifest.json "." version must match package.json');

  // 2. rules/minimal_frontmatter.md has YAML glob frontmatter scoped strictly to **/weave.md
  const ruleText = fs.readFileSync(path.join(REPO_ROOT, 'rules', 'minimal_frontmatter.md'), 'utf8');
  assert.equal(checkStrictAscii(ruleText).ok, true, 'rules/minimal_frontmatter.md must be strict ASCII');
  assert.match(ruleText, /^---\r?\ntrigger:\s*glob\r?\nglobs:\r?\n\s*-\s*"\*\*\/weave\.md"/);
  assert.doesNotMatch(ruleText, /in any markdown file/i);

  // 3. README.md documents weave_init reset, all 5 compiled skills (including weave-authoring + playbooks), and Codex .agents/skills + .toml
  const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.match(readme, /\|\s*`weave_init`\s*\|[^\n]*`reset:\s*true`/);
  assert.match(readme, /5 compiled protocol skills[^\n]*`weave-authoring`[^\n]*`references\/authoring_\*\.md`/);
  assert.match(readme, /\|\s*`codex`\s*\|[^\n]*`\.agents\/skills\/<name>\/SKILL\.md`[^\n]*`\.codex\/agents\/\*\.toml`/);

  // 4. AgentPanel card header chip for total_acts/total_segments renders CSS .weave-sep-dot without raw U+2022 bullet
  const agentPanelCode = fs.readFileSync(path.join(REPO_ROOT, 'sidecars', 'panel', 'trackers', 'agent_panel.js'), 'utf8');
  const panelCtx = { window: {}, console };
  vm.createContext(panelCtx);
  vm.runInContext(agentPanelCode, panelCtx);
  const box = { innerHTML: '', querySelectorAll: () => [] };
  panelCtx.window.AgentPanel.render(box, {
    stages: [{
      num: 1,
      name: 'Outline',
      nodes: [{
        type: 'agent',
        id: 'showrunner',
        name: 'showrunner',
        frontmatter: { status: 'completed', total_acts: 3, total_segments: 12 }
      }]
    }]
  });
  assert.match(box.innerHTML, /3 Acts<span class="weave-sep-dot" aria-hidden="true"><\/span>12 Segments/);
  assert.doesNotMatch(box.innerHTML, /\u2022|&bull;/);

  // 5. ci.yml has concurrency cancellation, windows-latest matrix, and build-adapters --check; release.yml scopes write permissions to job level
  const ciYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.equal(checkStrictAscii(ciYml).ok, true, '.github/workflows/ci.yml must be strict ASCII');
  assert.match(ciYml, /concurrency:\s*\r?\n\s*group:/);
  assert.match(ciYml, /cancel-in-progress:\s*true/);
  assert.match(ciYml, /os:\s*\[ubuntu-latest,\s*windows-latest\]/);
  assert.match(ciYml, /node scripts\/build-adapters\.mjs --check/);

  const releaseYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(releaseYml, /^permissions:\s*\{\}/m);
  assert.match(releaseYml, /release-please:\s*\r?\n\s*runs-on:\s*ubuntu-latest\s*\r?\n\s*permissions:\s*\r?\n\s*contents:\s*write\s*\r?\n\s*pull-requests:\s*write/);
});
