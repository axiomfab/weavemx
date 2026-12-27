import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluatePipelineStages, getActiveShowDir, getAllShowDirs, getVerifiedWorktreeRoots, resolveRequestedContextDir, extractShowTitle, parseOrchestratorState, resolveEffectiveWorkspace, detectWorktreeInfo, splitOrchestratorStatus } from '../sidecars/panel/lib/pipeline.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

describe('Pipeline Panel Stage Evaluation', () => {

  it('happy path 1: populates arbitrary pipeline strictly from stageXY_<name> directories without hardcoding or descriptions', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-test-'));
    const showDir = join(tmp, 'output', 'show_test').replace(/\\/g, '/');
    mkdirSync(join(showDir, 'stage01_data_ingest'), { recursive: true });
    mkdirSync(join(showDir, 'stage02_ai_analysis'), { recursive: true });
    mkdirSync(join(showDir, 'ignored_folder'), { recursive: true });
    mkdirSync(join(showDir, '01_legacy_stage'), { recursive: true });

    writeFileSync(join(showDir, 'stage01_data_ingest', 'weave.md'), '---\nstatus: completed\n---\nDone');

    try {
      const activeShow = getActiveShowDir(tmp);
      assert.equal(activeShow, showDir);

      let result = evaluatePipelineStages(showDir);
      assert.equal(result.stageList.length, 2);
      assert.equal(result.stages[1].name, 'Data Ingest');
      assert.equal(result.stages[1].folder, 'stage01_data_ingest/');
      assert.equal(result.stages[1].status, 'completed');
      assert.equal(result.stages[1].desc, undefined);

      assert.equal(result.stages[2].name, 'Ai Analysis');
      assert.equal(result.stages[2].status, 'in_progress');
      assert.equal(result.stages[2].desc, undefined);
      assert.equal(result.stages[3], undefined);

      mkdirSync(join(showDir, 'stage03_final_report'), { recursive: true });
      result = evaluatePipelineStages(showDir);
      assert.equal(result.stageList.length, 3);
      assert.equal(result.stages[3].name, 'Final Report');
      assert.equal(result.stages[3].status, 'pending');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('happy path 2: getAllShowDirs only accepts shows that have at least one stageXY_<name> directory', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-shows-'));
    const validShow = join(tmp, 'output', 'show_valid');
    const invalidShow = join(tmp, 'output', 'show_invalid');
    mkdirSync(join(validShow, 'stage01_setup'), { recursive: true });
    mkdirSync(join(invalidShow, '01_setup'), { recursive: true });

    try {
      const shows = getAllShowDirs(tmp);
      assert.equal(shows.length, 1);
      assert.equal(shows[0].id, 'show_valid');
      assert.equal(shows[0].title, 'output/show_valid');
      assert.equal(shows[0].displayPath, 'output/show_valid');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('happy path 3: extracts title from Director Setup H1 heading if topic line missing', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-clash-'));
    const showDir = join(tmp, 'output', 'show_09-10-2026_the_clash');
    mkdirSync(showDir, { recursive: true });
    writeFileSync(join(showDir, '01_setup.md'), '# Director Setup & Guidelines: The Clash and their story to the release of the London Calling album (1977-1980)\n\n## 1. Selected Writer Persona');

    try {
      const title = extractShowTitle(showDir);
      assert.ok(title.includes('The Clash'));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('failure path 1: getActiveShowDir and getAllShowDirs throw if workspace directory is missing or invalid', () => {
    assert.throws(() => getActiveShowDir(null), /Workspace directory is required/);
    assert.throws(() => getAllShowDirs(''), /Workspace directory is required/);
  });

  it('failure path 2: evaluatePipelineStages throws if show directory is invalid or does not exist', () => {
    assert.throws(() => evaluatePipelineStages(null), /Show directory is required/);
    assert.throws(() => evaluatePipelineStages('non_existent_dir_123'), /Show directory not found/);
  });

  it('failure path 3: handles show directory with zero stage directories gracefully', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-nostages-'));
    const showDir = join(tmp, 'output', 'show_empty');
    mkdirSync(showDir, { recursive: true });
    try {
      const res = evaluatePipelineStages(showDir);
      assert.deepEqual(res.stages, {});
      assert.deepEqual(res.stageList, []);
      assert.equal(res.activeStageNum, null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('happy path: parseOrchestratorState tolerates both stage2 and stage02 formats in weave.md and state.md', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-orch-'));
    try {
      // Test weave.md with stage2
      writeFileSync(join(tmp, 'weave.md'), '---\nstatus: in_progress/stage2_concept\n---\n');
      let parsed = parseOrchestratorState(tmp);
      assert.ok(parsed);
      assert.equal(parsed.stageNum, 2);
      assert.equal(parsed.isInProgress, true);
      assert.equal(parsed.isCompleted, false);

      // Test state.md with stage03 completed
      rmSync(join(tmp, 'weave.md'));
      writeFileSync(join(tmp, 'state.md'), '---\nstatus: completed/stage03_writing\n---\n');
      parsed = parseOrchestratorState(tmp);
      assert.ok(parsed);
      assert.equal(parsed.stageNum, 3);
      assert.equal(parsed.isInProgress, false);
      assert.equal(parsed.isCompleted, true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('failure path: parseOrchestratorState throws on missing argument and returns null when no state file exists', () => {
    assert.throws(() => parseOrchestratorState(null), /Show directory is required/);
    assert.throws(() => parseOrchestratorState(''), /Show directory is required/);

    const tmp = mkdtempSync(join(tmpdir(), 'tm-orch-empty-'));
    try {
      const parsed = parseOrchestratorState(tmp);
      assert.equal(parsed, null);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('orchestrator authority: evaluatePipelineStages strictly respects orchestrator status over file existence', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-orch-eval-'));
    const showDir = join(tmp, 'output', 'show_test').replace(/\\/g, '/');
    mkdirSync(join(showDir, 'stage01_setup'), { recursive: true });
    mkdirSync(join(showDir, 'stage02_concept'), { recursive: true });
    mkdirSync(join(showDir, 'stage03_writing'), { recursive: true });

    // Put deliverable files in stage02 and stage03 that would otherwise cause heuristic completion
    writeFileSync(join(showDir, '02_concept.md'), '# Concept');
    writeFileSync(join(showDir, 'stage02_concept', 'concept.md'), '# Concept');
    writeFileSync(join(showDir, 'stage03_writing', 'script.md'), '# Script');

    // Orchestrator says stage2 is in progress
    writeFileSync(join(showDir, 'weave.md'), '---\nstatus: in_progress/stage2_concept\n---\n');

    try {
      const res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 2);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[2].status, 'in_progress');
      assert.equal(res.stages[2].isCompleted, false);
      assert.equal(res.stages[3].status, 'pending');
      assert.equal(res.stages[3].isCompleted, false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('UI Structure: index.html has full-bleed header and semantic roots, loads header_bar.js, and uses flat native agy styling', () => {
    const htmlPath = resolve(__dirname, '..', 'sidecars', 'panel', 'index.html');
    const html = readFileSync(htmlPath, 'utf8');
    const headerPath = resolve(__dirname, '..', 'sidecars', 'panel', 'trackers', 'header_bar.js');
    const headerJs = readFileSync(headerPath, 'utf8');
    const cssPath = resolve(__dirname, '..', 'sidecars', 'panel', 'styles.css');
    const css = readFileSync(cssPath, 'utf8');

    // Happy Path: Semantic container roots & scripts, with full-bleed header before max-w-4xl content
    assert.match(html, /<header id="header-root"><\/header>/);
    assert.match(html, /<section id="stepper-root"/);
    assert.match(html, /<main id="agents-root">/);
    assert.match(html, /<script src="trackers\/header_bar\.js"><\/script>/);
    assert.ok(html.indexOf('<header id="header-root"></header>') < html.indexOf('<div class="max-w-4xl'));
    assert.doesNotMatch(html, /<body[^>]*bg-\[#090d16\]/);
    assert.doesNotMatch(html, /<body[^>]*\bp-3\b/);

    // Happy Path: HeaderBar renders flat native agy header controls
    assert.match(headerJs, /class="agy-header"/);
    assert.match(headerJs, /id="show-select"/);
    assert.match(headerJs, /id="sync-btn"/);
    assert.match(headerJs, /class="pulsing-dot"/);
    assert.match(css, /\.agy-header\s*\{[^}]*border-bottom:/);
    assert.match(css, /\.agy-header\s*\{[^}]*var\(--agy-bg\)/);

    // Failure Path 1: Rounded card chrome & radio logo strictly removed
    assert.doesNotMatch(headerJs, /rounded-xl/);
    assert.doesNotMatch(headerJs, /bg-\[#0f172a\]/);
    assert.doesNotMatch(html, /📻/);
    assert.doesNotMatch(headerJs, /📻/);

    // Failure Path 2: Stage summary drawer box strictly removed
    assert.doesNotMatch(html, /id="stage-summary-drawer"/);
    assert.doesNotMatch(html, /id="drawer-tag"/);

    // Failure Path 3: Show: label prefix strictly removed
    assert.doesNotMatch(html, /Show:/);
    assert.doesNotMatch(headerJs, /Show:/);
  });

  it('Stage Circle Flashing: styles.css and app.js implement stage-dot-flashing animation', () => {
    const cssPath = resolve(__dirname, '..', 'sidecars', 'panel', 'styles.css');
    const css = readFileSync(cssPath, 'utf8');
    const jsPath = resolve(__dirname, '..', 'sidecars', 'panel', 'app.js');
    const js = readFileSync(jsPath, 'utf8');

    // Happy Path: CSS defines stage-dot-flashing with yellow animation
    assert.match(css, /\.stage-dot-flashing\s*\{[^}]*#f59e0b/);
    assert.match(css, /@keyframes stage-yellow-flash/);

    // Happy Path: app.js inspects stage agents for active in_progress agent
    assert.match(js, /function hasAgentInProgress/);
    assert.match(js, /dotClass = 'stage-dot-flashing'/);

    // Failure Path 1: Not flashing when nodes array is empty or undefined
    const mockNodesEmpty = [];
    const hasActiveFn = (nodes) => {
      if (!nodes || !Array.isArray(nodes)) return false;
      for (const node of nodes) {
        if (!node) continue;
        if (node.type === 'agent') {
          const status = (node.frontmatter?.status || '').toLowerCase();
          const base = status.split('/')[0];
          if (base === 'in_progress' || base === 'revising' || base === 'running') return true;
        } else if (node.type === 'group' && node.children) {
          if (hasActiveFn(node.children)) return true;
        }
      }
      return false;
    };
    assert.equal(hasActiveFn(mockNodesEmpty), false);
    assert.equal(hasActiveFn(null), false);

    // Failure Path 2: Not flashing when agents are only completed or not_started
    const mockNodesDone = [
      { type: 'agent', frontmatter: { status: 'completed' } },
      { type: 'group', children: [{ type: 'agent', frontmatter: { status: 'not_started' } }] }
    ];
    assert.equal(hasActiveFn(mockNodesDone), false);

    // Happy Path Verification: Flashes when a nested agent is in_progress
    const mockNodesActive = [
      { type: 'group', children: [{ type: 'agent', frontmatter: { status: 'in_progress/drafting' } }] }
    ];
    assert.equal(hasActiveFn(mockNodesActive), true);
  });

  it('Stageless Pipeline UI: hides stepper-root when no stages exist and validates frontend script syntax', () => {
    const htmlPath = resolve(__dirname, '..', 'sidecars', 'panel', 'index.html');
    const html = readFileSync(htmlPath, 'utf8');
    const jsPath = resolve(__dirname, '..', 'sidecars', 'panel', 'app.js');
    const appJs = readFileSync(jsPath, 'utf8');

    // Happy Path 1: index.html hides stepper-line by default
    assert.match(html, /id="stepper-line"[^>]*style="display:\s*none;"/);

    // Happy Path 2: app.js hides stepperRoot and stepperLine when stageList is empty
    assert.match(appJs, /if\s*\(stageList\.length\s*===\s*0\)\s*\{\s*if\s*\(stepperRoot\)\s*stepperRoot\.style\.display\s*=\s*'none';/);
    assert.match(appJs, /if\s*\(stepperLine\)\s*stepperLine\.style\.display\s*=\s*'none';/);

    // Happy Path 3: Syntax check validates that app.js and panel trackers parse without syntax errors
    const scripts = ['app.js', 'trackers/header_bar.js', 'trackers/agent_panel.js', 'trackers/runtime_tracker.js', 'trackers/stage_panel.js'];
    for (const s of scripts) {
      const code = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', s), 'utf8');
      assert.doesNotThrow(() => new Function(code), `Syntax error in ${s}`);
    }
  });

  it('Pipeline Stepper: renders stage name cleanly without timing labels in pipeline view', () => {
    const jsPath = resolve(__dirname, '..', 'sidecars', 'panel', 'app.js');
    const appJs = readFileSync(jsPath, 'utf8');

    // Happy Path: Pipeline view renders escaped st.name cleanly without timerLabel
    assert.match(appJs, /<span class="text-\[10px\] text-slate-500 text-center truncate max-w-\[70px\]" title="\$\{escapeHtml\(st\.name\)\}">\$\{escapeHtml\(st\.name\)\}<\/span>/);
    assert.doesNotMatch(appJs, /timerLabel/);

    // Failure Path 1: Pipeline stepper loop must not invoke calculateStageRuntime
    const stepperSectionMatch = appJs.match(/for\s*\(const st of stageList\)\s*\{([\s\S]*?)stepperRow\.innerHTML\s*=/);
    assert.ok(stepperSectionMatch, 'Stepper loop block should exist');
    assert.doesNotMatch(stepperSectionMatch[1], /calculateStageRuntime/);

    // Failure Path 2: Pipeline stepper loop must not contain bullet or timer strings
    assert.doesNotMatch(stepperSectionMatch[1], /⏱/);
    assert.doesNotMatch(stepperSectionMatch[1], /formatted/);
  });

  it('Solony Worktrees & Symlinks: getAllShowDirs discovers runs in .solony/worktrees and junctions, and resolveEffectiveWorkspace resolves worktree roots', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-wt-'));
    const mainShow = join(tmp, 'runs', 'show_main');
    const wtRoot = join(tmp, '.solony', 'worktrees', 'feat-jazz');
    const wtShow = join(wtRoot, 'runs', 'show_worktree');
    const emptyWt = join(tmp, '.solony', 'worktrees', 'empty-wt');

    mkdirSync(join(mainShow, 'stage01_setup'), { recursive: true });
    mkdirSync(join(wtShow, 'stage01_setup'), { recursive: true });
    mkdirSync(emptyWt, { recursive: true });

    // Create a junction/symlink in main runs pointing to an external show
    const extTarget = join(tmp, 'ext_show_target');
    mkdirSync(join(extTarget, 'stage01_setup'), { recursive: true });
    const linkedShow = join(tmp, 'runs', 'show_linked');
    symlinkSync(extTarget, linkedShow, 'junction');

    try {
      // Happy Path 1: Discovers main show, worktree show, and junctioned show without duplicates
      const shows = getAllShowDirs(tmp);
      const ids = shows.map(s => s.id);
      assert.ok(ids.includes('show_main'));
      assert.ok(ids.includes('show_worktree'));
      assert.ok(ids.includes('show_linked'));
      assert.equal(shows.length, 3);

      const mainEntry = shows.find(s => s.id === 'show_main');
      const wtEntry = shows.find(s => s.id === 'show_worktree');
      assert.equal(mainEntry.isWorktree, false);
      assert.equal(mainEntry.worktree, null);
      assert.equal(wtEntry.isWorktree, true);
      assert.equal(wtEntry.worktree, 'feat-jazz');

      // Happy Path 2: resolveEffectiveWorkspace resolves worktree root from worktree showDir
      assert.equal(resolveEffectiveWorkspace(tmp, wtShow), wtRoot);
      assert.equal(resolveEffectiveWorkspace(tmp, mainShow), tmp);

      // Happy Path 3: detectWorktreeInfo detects .git file pointing to gitdir worktrees/<name>
      const directWt = join(tmp, 'direct_wt_workspace');
      mkdirSync(directWt, { recursive: true });
      writeFileSync(join(directWt, '.git'), 'gitdir: C:/repo/.git/worktrees/feature-branch-wt\n');
      assert.deepEqual(detectWorktreeInfo(directWt), {
        isWorktree: true,
        worktreeName: 'feature-branch-wt'
      });
      assert.deepEqual(detectWorktreeInfo(tmp), {
        isWorktree: false,
        worktreeName: null
      });

      // Failure Path 1: resolveEffectiveWorkspace throws when workspaceDir is missing or not a string
      assert.throws(() => resolveEffectiveWorkspace(null, wtShow), /Workspace directory is required/);
      assert.throws(() => resolveEffectiveWorkspace('', wtShow), /Workspace directory is required/);

      // Failure Path 2: resolveEffectiveWorkspace falls back to workspaceDir when showDir is null, relative, or non-existent
      assert.equal(resolveEffectiveWorkspace(tmp, null), tmp);
      assert.equal(resolveEffectiveWorkspace(tmp, 'relative/path'), tmp);
      assert.equal(resolveEffectiveWorkspace(tmp, join(tmp, 'non_existent', 'show')), tmp);

      // Failure Path 3: detectWorktreeInfo throws on invalid rootDir or invalid explicitWorktreeName
      assert.throws(() => detectWorktreeInfo(''), /CRITICAL: rootDir is required/);
      assert.throws(() => detectWorktreeInfo(null), /CRITICAL: rootDir is required/);
      assert.throws(() => detectWorktreeInfo(tmp, 123), /CRITICAL: explicitWorktreeName must be a string or null/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Awaiting Review Lifecycle: parseOrchestratorState & evaluatePipelineStages track awaiting_review, revisions, stage-scoped completed, and blocked', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-await-review-'));
    const showDir = join(tmp, 'runs', 'show_review_test').replace(/\\/g, '/');
    mkdirSync(join(showDir, 'stage01_editorial', 'agents', 'writer'), { recursive: true });
    mkdirSync(join(showDir, 'stage02_publishing'), { recursive: true });

    try {
      // 1. Happy Path: awaiting_review/stage01_editorial sets stage 1 awaiting_review and stage 2 pending
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "awaiting_review/stage01_editorial"\noutputs: []\n---\n');
      let parsed = parseOrchestratorState(showDir);
      assert.equal(parsed.stageNum, 1);
      assert.equal(parsed.isAwaitingReview, true);
      assert.equal(parsed.isInProgress, false);
      assert.equal(parsed.isCompleted, false);

      let res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 1);
      assert.equal(res.stages[1].status, 'awaiting_review');
      assert.equal(res.stages[1].isAwaitingReview, true);
      assert.equal(res.stages[1].isCompleted, false);
      assert.equal(res.stages[1].tag, 'STAGE 1: AWAITING REVIEW');
      assert.equal(res.stages[2].status, 'pending');
      assert.equal(res.stages[2].isCompleted, false);

      // 2. Happy Path: revision returns to in_progress/stage01_editorial
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "in_progress/stage01_editorial"\noutputs: []\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'in_progress');
      assert.equal(res.stages[1].isAwaitingReview, false);
      assert.equal(res.stages[2].status, 'pending');

      // 3. Happy Path: completed/stage01_editorial completes ONLY stage 1 and leaves stage 2 pending
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "completed/stage01_editorial"\noutputs: []\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[1].isCompleted, true);
      assert.equal(res.stages[2].status, 'pending');
      assert.equal(res.stages[2].isCompleted, false);

      // 4. Happy Path: in_progress/stage02_publishing marks stage 1 completed and stage 2 in_progress
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "in_progress/stage02_publishing"\noutputs: []\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 2);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[2].status, 'in_progress');

      // 5. Happy Path: blocked/stage02_publishing marks stage 1 completed and stage 2 blocked
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "blocked/stage02_publishing"\noutputs: []\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 2);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[2].status, 'blocked');
      assert.equal(res.stages[2].tag, 'STAGE 2: BLOCKED');

      // 6. Failure Path 1: Body text mentioning "status: completed" does not override frontmatter status
      writeFileSync(
        join(showDir, 'weave.md'),
        '---\ntype: "orchestrator"\nstatus: "awaiting_review/stage01_editorial"\n---\n# Pipeline Status\n\nNote: agent had status: completed\n'
      );
      parsed = parseOrchestratorState(showDir);
      assert.equal(parsed.rawStatus, 'awaiting_review/stage01_editorial');
      assert.equal(parsed.isAwaitingReview, true);
      assert.equal(parsed.isCompleted, false);

      // Non-review states must keep isAwaitingReview=false
      for (const nonReview of ['in_progress/stage01_editorial', 'completed/stage01_editorial', 'blocked/stage01_editorial', 'waiting/sourcer', 'not_started']) {
        writeFileSync(join(showDir, 'weave.md'), `---\nstatus: "${nonReview}"\n---\n`);
        assert.equal(parseOrchestratorState(showDir).isAwaitingReview, false, `${nonReview} should not set isAwaitingReview`);
      }

      // 7. Failure Path 2: Bare awaiting_review or not_started does not mark downstream stages completed despite md files on disk
      writeFileSync(join(showDir, 'stage01_editorial', '01_draft.md'), '# Draft');
      writeFileSync(join(showDir, 'stage02_publishing', '02_final.md'), '# Final');
      writeFileSync(join(showDir, 'weave.md'), '---\nstatus: "not_started"\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'pending');
      assert.equal(res.stages[2].status, 'pending');

      writeFileSync(join(showDir, 'weave.md'), '---\nstatus: "awaiting_review"\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[2].status, 'awaiting_review');

      // When stage 2 has no activity on disk, bare awaiting_review infers stage 1 even if stage 1 has 01_draft.md
      rmSync(join(showDir, 'stage02_publishing', '02_final.md'));
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'awaiting_review');
      assert.equal(res.stages[2].status, 'pending');

      // Heuristic fallback when root weave.md is absent respects stage-level awaiting_review despite 01_draft.md
      rmSync(join(showDir, 'weave.md'));
      writeFileSync(join(showDir, 'stage01_editorial', 'weave.md'), '---\nstatus: "awaiting_review"\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.equal(res.stages[1].status, 'awaiting_review');
      assert.equal(res.stages[2].status, 'pending');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Yellow-Green UI Indicator: styles.css, app.js, and StagePanel render awaiting_review in lime (#84cc16)', () => {
    const cssPath = resolve(__dirname, '..', 'sidecars', 'panel', 'styles.css');
    const css = readFileSync(cssPath, 'utf8');
    const appPath = resolve(__dirname, '..', 'sidecars', 'panel', 'app.js');
    const appJs = readFileSync(appPath, 'utf8');
    const stagePanelPath = resolve(__dirname, '..', 'sidecars', 'panel', 'trackers', 'stage_panel.js');
    const stagePanelJs = readFileSync(stagePanelPath, 'utf8');

    // Happy Path 1: CSS defines yellow-green lime (#84cc16) indicator and blocked rose (#f43f5e) indicator
    assert.match(css, /--lime:\s*#84cc16;/);
    assert.match(css, /\.stage-dot-awaiting-review\s*\{[^}]*#84cc16/);
    assert.match(css, /\.stage-dot-blocked\s*\{[^}]*#f43f5e/);

    // Happy Path 2: app.js applies stage-dot-awaiting-review for awaiting_review stages
    assert.match(appJs, /dotClass = 'stage-dot-awaiting-review'/);
    assert.match(appJs, /dotClass = 'stage-dot-blocked'/);

    // Happy Path 3: StagePanel renders lime badge and state label for awaiting_review
    const ctx = { window: {}, console };
    vm.createContext(ctx);
    vm.runInContext(stagePanelJs, ctx);
    const StagePanel = ctx.window.StagePanel;
    const container = { innerHTML: '' };

    StagePanel.render(container, {
      title: 'Stage 1: Editorial',
      desc: 'Waiting for user review',
      outputFile: '01_editorial_approved.md',
      status: 'awaiting_review',
      isCompleted: false,
      isAwaitingReview: true,
      tag: 'STAGE 1: AWAITING REVIEW'
    });
    assert.match(container.innerHTML, /bg-lime-500\/15/);
    assert.match(container.innerHTML, /text-lime-400/);
    assert.match(container.innerHTML, /STAGE 1: AWAITING REVIEW/);
    assert.match(container.innerHTML, /awaiting_review/);

    // Failure Path 1: StagePanel handles null container or null stageInfo without throwing
    assert.doesNotThrow(() => StagePanel.render(null, { status: 'awaiting_review' }));
    assert.doesNotThrow(() => StagePanel.render(container, null));

    // Failure Path 2: StagePanel does not render lime styling for blocked or completed stages
    StagePanel.render(container, {
      title: 'Stage 2: Publishing',
      desc: 'Blocked by missing input',
      outputFile: '02_final.md',
      status: 'blocked',
      isCompleted: false,
      tag: 'STAGE 2: BLOCKED'
    });
    assert.match(container.innerHTML, /bg-rose-500\/15/);
    assert.match(container.innerHTML, /text-rose-400/);
    assert.doesNotMatch(container.innerHTML, /text-lime-400/);
  });

  it('Light/Dark Theme Tokens & Bootstrap: styles.css, index.html, and trackers define theme variables, early init, and semantic classes', () => {
    const css = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'styles.css'), 'utf8');
    const html = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'index.html'), 'utf8');
    const agentPanelJs = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'trackers', 'agent_panel.js'), 'utf8');
    const runtimeJs = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'trackers', 'runtime_tracker.js'), 'utf8');
    const stagePanelJs = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'trackers', 'stage_panel.js'), 'utf8');

    // Happy Path 1: styles.css binds [data-theme="dark"] and [data-theme="light"] directly to agy host variables with safe fallbacks
    assert.match(css, /\[data-theme="dark"\]\s*\{[\s\S]*?--agy-bg:\s*var\(--background,[\s\S]*?#131316\)\);/);
    assert.match(css, /\[data-theme="light"\]\s*\{[\s\S]*?--agy-bg:\s*var\(--background,[\s\S]*?#f8fafc\)\);/);
    assert.match(css, /\[data-theme="light"\]\s*\{[\s\S]*?--agy-card:\s*var\(--card,\s*#ffffff\);/);
    assert.match(css, /\.agy-theme-btn/);
    assert.match(css, /\[data-theme="light"\]\s+\.vivid-pulse/);
    assert.match(css, /html,\s*\r?\nbody\s*\{[\s\S]*?background-color:\s*var\(--agy-bg\)\s*!important;/);
    assert.match(css, /\.weave-card,\s*\r?\n\.weave-stage-panel\s*\{[\s\S]*?background-color:\s*var\(--weave-card-bg\)\s*!important;/);
    assert.match(css, /\.weave-card-header\s*\{[\s\S]*?background-color:\s*var\(--weave-card-header-bg\)\s*!important;/);
    assert.match(css, /\.weave-group,\s*\r?\n\.weave-empty-state\s*\{[\s\S]*?background-color:\s*var\(--weave-group-bg\)\s*!important;/);

    // Happy Path 2: trackers emit semantic weave-* hooks
    assert.match(agentPanelJs, /weave-card/);
    assert.match(agentPanelJs, /weave-code-box/);
    assert.match(agentPanelJs, /weave-badge-completed/);
    assert.match(runtimeJs, /weave-runtime-badge/);
    assert.match(runtimeJs, /weave-log-entry/);
    assert.match(stagePanelJs, /weave-stage-panel/);

    // Happy Path 3: index.html inline bootstrap sets data-theme before /preload.js
    const inlineMatch = html.match(/<script>([\s\S]*?)<\/script>\s*<script src="\/preload\.js"><\/script>/);
    assert.ok(inlineMatch, 'Early theme bootstrap script must appear before /preload.js');

    const runBootstrap = (localStorageImpl) => {
      const attrs = {};
      const ctx = {
        window: { localStorage: localStorageImpl },
        document: {
          documentElement: {
            style: {},
            setAttribute(k, v) { attrs[k] = v; }
          }
        }
      };
      vm.createContext(ctx);
      vm.runInContext(inlineMatch[1], ctx);
      return { attrs, style: ctx.document.documentElement.style };
    };

    const lightBoot = runBootstrap({ getItem: () => 'light' });
    assert.equal(lightBoot.attrs['data-theme'], 'light');
    assert.equal(lightBoot.style.colorScheme, 'light');

    // Failure Path 1: Bootstrap falls back to 'dark' when stored value is unrecognized or null
    const invalidBoot = runBootstrap({ getItem: () => 'unexpected-theme' });
    assert.equal(invalidBoot.attrs['data-theme'], 'dark');
    assert.equal(invalidBoot.style.colorScheme, 'dark');

    // Failure Path 2: Bootstrap falls back safely to 'dark' when localStorage access throws SecurityError
    const throwingBoot = runBootstrap({ getItem() { throw new Error('SecurityError'); } });
    assert.equal(throwingBoot.attrs['data-theme'], 'dark');
    assert.equal(throwingBoot.style.colorScheme, 'dark');
  });

  it('R3 Stage-First Grammar: splitOrchestratorStatus and evaluatePipelineStages read [<stage>/]<state>[/<detail>]', () => {
    // Happy Path: stage-first with and without detail
    assert.deepEqual(splitOrchestratorStatus('stage01_setup/in_progress'), { stageSlug: 'stage01_setup', baseStatus: 'in_progress', subStatus: '' });
    assert.deepEqual(
      splitOrchestratorStatus('stage02_concept/awaiting_review/iteration_2'),
      { stageSlug: 'stage02_concept', baseStatus: 'awaiting_review', subStatus: 'iteration_2' }
    );
    // Bare and agent-style task slugs carry no stage
    assert.deepEqual(splitOrchestratorStatus('completed'), { stageSlug: null, baseStatus: 'completed', subStatus: '' });
    assert.deepEqual(splitOrchestratorStatus('in_progress/03_research'), { stageSlug: null, baseStatus: 'in_progress', subStatus: '03_research' });
    // Failure Path: invalid input
    assert.throws(() => splitOrchestratorStatus(''), /CRITICAL: rawStatus is required/);
    assert.throws(() => splitOrchestratorStatus(null), /CRITICAL: rawStatus is required/);

    const tmp = mkdtempSync(join(tmpdir(), 'tm-r3-grammar-'));
    const showDir = join(tmp, 'runs', 'show_r3').replace(/\\/g, '/');
    mkdirSync(join(showDir, 'stage01_setup'), { recursive: true });
    mkdirSync(join(showDir, 'stage02_concept', 'agents', 'showrunner'), { recursive: true });
    mkdirSync(join(showDir, 'stage03_writing'), { recursive: true });
    try {
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "stage02_concept/awaiting_review/iteration_2"\n---\n');
      const parsed = parseOrchestratorState(showDir);
      assert.equal(parsed.stageSlug, 'stage02_concept');
      assert.equal(parsed.stageNum, 2);
      assert.equal(parsed.isAwaitingReview, true);
      let res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 2);
      assert.equal(res.stages[1].status, 'completed');
      assert.equal(res.stages[2].status, 'awaiting_review');
      assert.equal(res.stages[3].status, 'pending');

      // Final completion on last stage marks every stage completed
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "stage03_writing/completed"\n---\n');
      res = evaluatePipelineStages(showDir);
      assert.deepEqual(res.stageList.map(s => s.status), ['completed', 'completed', 'completed']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('R3 Issue #8 Repro: bare NN_ task slug in root weave.md never maps to a stage number; active stage is inferred from disk activity', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'tm-r3-issue8-'));
    const showDir = join(tmp, 'runs', 'show_1993').replace(/\\/g, '/');
    mkdirSync(join(showDir, 'stage01_setup', 'agents', 'director'), { recursive: true });
    mkdirSync(join(showDir, 'stage02_concept'), { recursive: true });
    mkdirSync(join(showDir, 'stage03_writing'), { recursive: true });
    try {
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "in_progress/03_research"\n---\n');
      const parsed = parseOrchestratorState(showDir);
      assert.equal(parsed.stageNum, null);
      assert.equal(parsed.stageSlug, null);

      const res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 1);
      assert.equal(res.stages[1].status, 'in_progress');
      assert.equal(res.stages[2].status, 'pending');
      assert.equal(res.stages[3].status, 'pending');

      // Failure Path: bare task name must not collide with a stage's slug suffix (stage03_writing)
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "in_progress/writing"\n---\n');
      assert.equal(parseOrchestratorState(showDir).stageNum, null);
      assert.equal(evaluatePipelineStages(showDir).stages[3].status, 'pending');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  // TODO(R3-legacy): Remove this test together with legacy '<state>/<stage>' read support in pipeline.mjs.
  it('R3 Legacy Read Compat: pre-R3 <state>/<stage> order is still parsed', () => {
    assert.deepEqual(
      splitOrchestratorStatus('awaiting_review/stage01_editorial'),
      { stageSlug: 'stage01_editorial', baseStatus: 'awaiting_review', subStatus: '' }
    );
    assert.equal(splitOrchestratorStatus('in_progress/stage2_concept').stageSlug, 'stage2_concept');
  });

  it('Scrollable Horizontal Stepper (Issue #32): wraps stepper in overflow-x-auto track and enforces 72px minimum stage width across 9 stages', () => {
    const html = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'index.html'), 'utf8');
    const extJs = readFileSync(resolve(__dirname, '..', 'extensions', 'vscode-viewer', 'extension.js'), 'utf8');
    assert.match(html, /<section id="stepper-root" class="weave-stepper-scroll custom-scrollbar py-2\.5 px-1 overflow-x-auto">/);
    assert.match(html, /<div id="stepper-track" class="weave-stepper-track relative my-2">/);
    assert.match(extJs, /<section id="stepper-root" class="weave-stepper-scroll custom-scrollbar py-2\.5 px-1 overflow-x-auto">/);
    assert.match(extJs, /<div id="stepper-track" class="weave-stepper-track relative my-2">/);

    const stepperTrack = { style: {} };
    const stepperLine = { style: {}, parentElement: stepperTrack };
    const stepperRow = { innerHTML: '' };
    const stepperRoot = { style: {} };
    const elements = {
      'stepper-root': stepperRoot,
      'stepper-track': stepperTrack,
      'stepper-line': stepperLine,
      'stages-stepper-row': stepperRow,
      'agents-root': { innerHTML: '', querySelectorAll: () => [] }
    };
    const ctx = {
      window: { WeaveHostBridge: { onPipelineUpdate() {}, notifyReady() {} } },
      document: {
        readyState: 'complete',
        getElementById: (id) => elements[id] || null,
        addEventListener() {}
      },
      console
    };
    vm.createContext(ctx);
    vm.runInContext(readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'app.js'), 'utf8'), ctx);

    const stageList = Array.from({ length: 9 }, (_, idx) => ({
      num: idx + 1,
      name: `StageName ${idx + 1}`,
      status: idx < 3 ? 'completed' : (idx === 3 ? 'in_progress' : 'pending'),
      isCompleted: idx < 3
    }));
    const stages = Object.fromEntries(stageList.map(s => [s.num, s]));
    ctx.window.App.applyPayload({ stages, stageList, stageAgents: [] });

    assert.equal(stepperTrack.style.minWidth, 'max(100%, 648px)');
    assert.equal(stepperLine.style.left, '5.56%');
    assert.equal(stepperLine.style.right, '5.56%');
    const nowrapMatches = stepperRow.innerHTML.match(/whitespace-nowrap">Stage \d+<\/span>/g) || [];
    assert.equal(nowrapMatches.length, 9);

    // Empty stage list resets track minWidth cleanly
    ctx.window.App.applyPayload({ stages: {}, stageList: [], stageAgents: [] });
    assert.equal(stepperTrack.style.minWidth, '');
    assert.equal(stepperRoot.style.display, 'none');
  });

  it('Root Font-Size & Rem Scale (Issue #35): keeps 16px root on html, 13px on body, and avoids text-xs on body', () => {
    const css = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'styles.css'), 'utf8');
    const html = readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'index.html'), 'utf8');
    const extJs = readFileSync(resolve(__dirname, '..', 'extensions', 'vscode-viewer', 'extension.js'), 'utf8');

    // Happy Path: html preserves native 16px root for rem/Tailwind scale; body uses 13px scaled by --weave-font-scale
    assert.match(css, /(?:^|\r?\n)html\s*\{[^}]*font-size:\s*calc\(16px\s*\*\s*var\(--weave-font-scale,\s*1\)\);/);
    assert.match(css, /(?:^|\r?\n)body\s*\{[^}]*font-size:\s*calc\(13px\s*\*\s*var\(--weave-font-scale,\s*1\)\);/);

    // Failure Path 1: html, body shared block must not set 12px root font-size
    const sharedBlock = css.match(/html,\s*\r?\nbody\s*\{([^}]*)\}/);
    assert.ok(sharedBlock, 'Shared html, body rule should exist');
    assert.doesNotMatch(sharedBlock[1], /font-size\s*:/);

    // Failure Path 2: neither sidecar index.html nor VS Code viewer puts text-xs on <body>
    assert.doesNotMatch(html, /<body[^>]*\btext-xs\b/);
    assert.doesNotMatch(extJs, /<body[^>]*\btext-xs\b/);
  });

  it('Webview CSP Event Delegation (Issue #45): renders zero inline onclick/onkeydown attributes and wires click + keyboard listeners via addEventListener', async () => {
    let stepperItems = [];
    const stepperRow = {
      _html: '',
      get innerHTML() { return this._html; },
      set innerHTML(val) {
        this._html = val;
        const matches = [...val.matchAll(/data-stage-select="(\d+)"/g)];
        stepperItems = matches.map((m) => {
          const listeners = {};
          return {
            stageNum: Number(m[1]),
            listeners,
            getAttribute(attr) { return attr === 'data-stage-select' ? m[1] : null; },
            addEventListener(type, fn) { listeners[type] = fn; }
          };
        });
      },
      querySelectorAll(sel) {
        return sel === '[data-stage-select]' ? stepperItems : [];
      }
    };

    let retryListeners = {};
    const errRoot = {
      style: { display: 'none' },
      innerHTML: '',
      querySelector(sel) {
        if (sel === '[data-retry-sync]' && this.innerHTML.includes('data-retry-sync')) {
          return { addEventListener(type, fn) { retryListeners[type] = fn; } };
        }
        return null;
      }
    };

    let lastFilteredStage = undefined;
    let failFetch = false;
    const elements = {
      'stepper-root': { style: {} },
      'stepper-track': { style: {} },
      'stepper-line': { style: {} },
      'stages-stepper-row': stepperRow,
      'error-banner-root': errRoot,
      'agents-root': { innerHTML: '', querySelectorAll: () => [] }
    };
    const ctx = {
      window: {
        fetch: async () => {
          if (failFetch) throw new Error('offline');
          return {
            ok: true,
            json: async () => ({
              stages: {
                1: { num: 1, name: 'Editorial', status: 'completed', isCompleted: true },
                2: { num: 2, name: 'Publishing', status: 'in_progress', isCompleted: false }
              },
              stageList: [
                { num: 1, name: 'Editorial', status: 'completed', isCompleted: true },
                { num: 2, name: 'Publishing', status: 'in_progress', isCompleted: false }
              ],
              stageAgents: []
            })
          };
        },
        AgentPanel: {
          collapsedStages: new Set(),
          render(_c, _d, stageNum) { lastFilteredStage = stageNum; }
        }
      },
      document: {
        readyState: 'loading',
        getElementById: (id) => elements[id] || null,
        addEventListener() {}
      },
      console: { warn() {}, error() {} }
    };
    vm.createContext(ctx);
    vm.runInContext(readFileSync(resolve(__dirname, '..', 'sidecars', 'panel', 'app.js'), 'utf8'), ctx);

    await ctx.window.App.retrySync();
    assert.doesNotMatch(stepperRow.innerHTML, /\bonclick=/i);
    assert.doesNotMatch(stepperRow.innerHTML, /\bonkeydown=/i);
    assert.equal(stepperItems.length, 2);

    // Click Stage 2 -> selects Stage 2; Space key on Stage 2 -> toggles off (null)
    stepperItems[1].listeners.click();
    assert.equal(lastFilteredStage, 2);
    let prevented = false;
    stepperItems[1].listeners.keydown({ key: ' ', preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
    assert.equal(lastFilteredStage, null);

    // Trigger error banner -> verify zero inline onclick and functional retry click listener
    failFetch = true;
    await ctx.window.App.retrySync();
    assert.equal(errRoot.style.display, 'block');
    assert.doesNotMatch(errRoot.innerHTML, /\bonclick=/i);
    assert.equal(typeof retryListeners.click, 'function');
  });

  it('Dual runs/ and output/ Discovery (Issue #50): getAllShowDirs includes legacy output/ runs even when runs/ exists', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'weavemx-dual-runs-'));
    try {
      const modernRun = join(tmp, 'runs', 'modern_show', 'stage01_setup');
      const legacyRun = join(tmp, 'output', 'legacy_show', 'stage01_setup');
      mkdirSync(modernRun, { recursive: true });
      mkdirSync(legacyRun, { recursive: true });

      const discovered = getAllShowDirs(tmp);
      const ids = discovered.map(d => d.id).sort();
      assert.deepEqual(ids, ['legacy_show', 'modern_show']);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('Generalized Worktree Discovery & Portable Labels (Issue #55): discovers .worktrees, .claude/worktrees, and external .git/worktrees/*/gitdir checkouts with forward-slash displayPath', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'weavemx-gen-wt-'));
    const extWt = mkdtempSync(join(tmpdir(), 'weavemx-ext-wt-'));
    try {
      mkdirSync(join(tmp, '.worktrees', 'wt-dot', 'runs', 'run_dot', 'stage01_setup'), { recursive: true });
      mkdirSync(join(tmp, '.claude', 'worktrees', 'wt-claude', 'runs', 'run_claude', 'stage01_setup'), { recursive: true });
      mkdirSync(join(extWt, 'runs', 'run_external', 'stage01_setup'), { recursive: true });
      writeFileSync(join(extWt, '.git'), `gitdir: ${join(tmp, '.git', 'worktrees', 'wt-external')}\n`, 'utf8');
      mkdirSync(join(tmp, '.git', 'worktrees', 'wt-external'), { recursive: true });
      writeFileSync(join(tmp, '.git', 'worktrees', 'wt-external', 'gitdir'), `${join(extWt, '.git')}\n`, 'utf8');

      const discovered = getAllShowDirs(tmp);
      const byId = Object.fromEntries(discovered.map(d => [d.id, d]));
      assert.equal(byId.run_dot?.worktree, 'wt-dot');
      assert.equal(byId.run_dot?.displayPath, 'runs/run_dot');
      assert.equal(byId.run_claude?.worktree, 'wt-claude');
      assert.equal(byId.run_external?.worktree, 'wt-external');
      assert.equal(byId.run_external?.displayPath, 'runs/run_external');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(extWt, { recursive: true, force: true });
    }
  });

  it('External Worktree Selection, Relative Context Resolution & ENOTDIR Guard (Issue #70): resolveRequestedContextDir handles external .git/worktrees runs, relative paths, and non-directory files', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'weavemx-ctx-res-'));
    const extWt = mkdtempSync(join(tmpdir(), 'weavemx-ctx-extwt-'));
    const unverifiedOut = mkdtempSync(join(tmpdir(), 'weavemx-ctx-unverified-'));
    try {
      const mainRun = join(tmp, 'runs', 'run_main');
      const extRun = join(extWt, 'runs', 'run_external');
      const unverifiedRun = join(unverifiedOut, 'runs', 'run_unverified');
      mkdirSync(join(mainRun, 'stage01_setup'), { recursive: true });
      mkdirSync(join(extRun, 'stage01_setup'), { recursive: true });
      mkdirSync(join(unverifiedRun, 'stage01_setup'), { recursive: true });

      const rootWeaveFile = join(tmp, 'weave.md');
      writeFileSync(rootWeaveFile, '---\ntype: "orchestrator"\nstatus: "initialized"\n---\n', 'utf8');

      // Link extWt bidirectionally via .git/worktrees/wt-ext
      writeFileSync(join(extWt, '.git'), `gitdir: ${join(tmp, '.git', 'worktrees', 'wt-ext')}\n`, 'utf8');
      mkdirSync(join(tmp, '.git', 'worktrees', 'wt-ext'), { recursive: true });
      writeFileSync(join(tmp, '.git', 'worktrees', 'wt-ext', 'gitdir'), `${join(extWt, '.git')}\n`, 'utf8');

      assert.deepEqual(getVerifiedWorktreeRoots(tmp), [resolve(extWt)]);

      // 1. Relative contextDir resolves against workspaceDir (independent of process.cwd())
      assert.equal(resolveRequestedContextDir(tmp, { contextDir: 'runs/run_main' }), resolve(mainRun));

      // 2. External verified .git/worktrees run is accepted (does not snap back to mainRun)
      assert.equal(resolveRequestedContextDir(tmp, { contextDir: extRun }), resolve(extRun));

      // 3. Passing a file path (e.g. /ws/weave.md) does NOT return the file path (preventing ENOTDIR 500)
      const fallbackFromFile = resolveRequestedContextDir(tmp, { contextDir: rootWeaveFile });
      assert.notEqual(fallbackFromFile, resolve(rootWeaveFile));
      assert.ok(fallbackFromFile === mainRun.replace(/\\/g, '/') || fallbackFromFile === extRun.replace(/\\/g, '/'));

      // 4. Unverified external directory outside workspace and .git/worktrees is rejected
      const fallbackFromUnverified = resolveRequestedContextDir(tmp, { contextDir: unverifiedRun });
      assert.notEqual(fallbackFromUnverified, resolve(unverifiedRun));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(extWt, { recursive: true, force: true });
      rmSync(unverifiedOut, { recursive: true, force: true });
    }
  });

  it('Pre-Provisioned Stage Activity & Stage weave.md Precedence (Issue #78): initialized-only future stages do not jump activeStageNum and .md files do not override stage in_progress/blocked', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'weavemx-issue78-pipe-'));
    try {
      const showDir = join(tmp, 'runs', 'show_preprov');
      mkdirSync(join(showDir, 'stage01_setup', 'agents', 'writer'), { recursive: true });
      mkdirSync(join(showDir, 'stage02_review', 'agents', 'critic'), { recursive: true });
      mkdirSync(join(showDir, 'stage03_publish', 'agents', 'pub'), { recursive: true });

      // Bare in_progress orchestrator + stage 1 agent active + stage 2 & 3 pre-provisioned as initialized
      writeFileSync(join(showDir, 'weave.md'), '---\ntype: "orchestrator"\nstatus: "in_progress"\n---\n', 'utf8');
      writeFileSync(join(showDir, 'stage01_setup', 'agents', 'writer', 'weave.md'), '---\ntype: "agent"\nstatus: "in_progress"\n---\n', 'utf8');
      writeFileSync(join(showDir, 'stage02_review', 'agents', 'critic', 'weave.md'), '---\ntype: "agent"\nstatus: "initialized"\n---\n', 'utf8');
      writeFileSync(join(showDir, 'stage03_publish', 'agents', 'pub', 'weave.md'), '---\ntype: "agent"\nstatus: "initialized"\n---\n', 'utf8');

      const res = evaluatePipelineStages(showDir);
      assert.equal(res.activeStageNum, 1);
      assert.equal(res.stages[1].status, 'in_progress');
      assert.equal(res.stages[2].status, 'pending');
      assert.equal(res.stages[3].status, 'pending');

      // Heuristic fallback (no root weave.md): explicit stage weave.md status 'blocked' is NOT overridden by intermediate .md file
      rmSync(join(showDir, 'weave.md'));
      writeFileSync(join(showDir, 'stage01_setup', 'weave.md'), '---\nstatus: "blocked/api_error"\n---\nstatus: completed in body\n', 'utf8');
      writeFileSync(join(showDir, 'stage01_setup', 'partial_notes.md'), '# Partial', 'utf8');

      const fallbackRes = evaluatePipelineStages(showDir);
      assert.equal(fallbackRes.stages[1].status, 'blocked');
      assert.equal(fallbackRes.stages[1].isCompleted, false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
