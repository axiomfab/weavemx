import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, isAbsolute, join, parse as parsePath, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STAGE_DIR_REGEX } from '../../../src/status_grammar.mjs';
import { isPathWithinRoot } from '../../../src/path_resolver.mjs';
import { parseFrontmatter } from '../../../src/frontmatter.mjs';

export { STAGE_DIR_REGEX };

const WORKSPACE_ROOT_MARKERS = Object.freeze([
  'runs',
  'output',
  '.git',
  '.agent',
  '.agents',
  '.cursor',
  '.claude',
  '.codex',
  'orchestrator.md',
  'package.json'
]);

/**
 * Safely resolves an optional `workspaceUri` (`file://...`) from sidecar HTTP requests,
 * rejecting filesystem roots, user home directories, non-existent/non-directory targets,
 * and directories that neither lie within `defaultWorkspace` nor contain any recognized marker.
 * @param {string} defaultWorkspace
 * @param {unknown} workspaceUri
 * @returns {string}
 */
export function resolveSafeWorkspaceRoot(defaultWorkspace, workspaceUri) {
  if (!defaultWorkspace || typeof defaultWorkspace !== 'string') {
    throw new TypeError('CRITICAL: defaultWorkspace must be a non-empty string');
  }
  const fallback = resolvePath(defaultWorkspace);
  if (typeof workspaceUri !== 'string' || !workspaceUri.trim()) {
    return fallback;
  }
  let candidate = null;
  try {
    candidate = resolvePath(fileURLToPath(workspaceUri.trim()));
  } catch {
    return fallback;
  }
  if (candidate === parsePath(candidate).root) {
    return fallback;
  }
  const homeRoot = resolvePath(os.homedir());
  if (candidate === homeRoot && fallback !== homeRoot) {
    return fallback;
  }
  if (!existsSync(candidate)) {
    return fallback;
  }
  try {
    if (!statSync(candidate).isDirectory()) return fallback;
  } catch {
    return fallback;
  }
  if (isPathWithinRoot(candidate, fallback, true)) {
    return candidate;
  }
  const hasWorkspaceMarker = WORKSPACE_ROOT_MARKERS.some((marker) => existsSync(join(candidate, marker)));
  return hasWorkspaceMarker ? candidate : fallback;
}

/** Loose stage-number extractor for a single stage segment (`stage01_setup`, `stage2_concept`, `stage_01`). */
const STAGE_SEGMENT_NUM_REGEX = /^stage[_-]?0*(\d+)(?:[_-]|$)/i;

/**
 * Splits an orchestrator status into stage / lifecycle base / detail.
 * Canonical grammar: `[<stage>/]<state>[/<detail>]`.
 * @param {string} rawStatus
 * @returns {{ stageSlug: string|null, baseStatus: string, subStatus: string }}
 */
export function splitOrchestratorStatus(rawStatus) {
  if (typeof rawStatus !== 'string' || !rawStatus.trim()) {
    throw new TypeError('CRITICAL: rawStatus is required and must be a non-empty string');
  }
  const segments = rawStatus.trim().toLowerCase().split('/').filter(Boolean);
  if (segments.length > 1 && STAGE_DIR_REGEX.test(segments[0])) {
    return { stageSlug: segments[0], baseStatus: segments[1], subStatus: segments.slice(2).join('/') };
  }
  // TODO(R3-legacy): Remove legacy '<state>/<stage>' read support (e.g. 'in_progress/stage01_setup')
  // once pre-R3 runs are retired. weave_update already rejects new writes in this legacy order.
  if (segments.length > 1 && STAGE_SEGMENT_NUM_REGEX.test(segments[1])) {
    return { stageSlug: segments[1], baseStatus: segments[0], subStatus: segments.slice(2).join('/') };
  }
  return { stageSlug: null, baseStatus: segments[0], subStatus: segments.slice(1).join('/') };
}

function isDirOrLinkedDir(parentDir, dirent) {
  if (dirent.isDirectory()) return true;
  if (dirent.isSymbolicLink()) {
    try {
      return statSync(join(parentDir, dirent.name)).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

export function resolveEffectiveWorkspace(workspaceDir, showDir) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('CRITICAL: Workspace directory is required and must be a string');
  }
  if (!showDir || typeof showDir !== 'string') {
    return workspaceDir;
  }
  if (isAbsolute(showDir) && existsSync(showDir)) {
    const resolvedWs = resolvePath(workspaceDir);
    const parentDir = resolvePath(dirname(showDir));
    const parentBase = basename(parentDir).toLowerCase();
    if ((parentBase === 'runs' || parentBase === 'output') && parentDir !== resolvedWs) {
      const candidateRoot = dirname(parentDir);
      const homeRoot = resolvePath(os.homedir());
      if (
        candidateRoot !== parsePath(candidateRoot).root &&
        (candidateRoot !== homeRoot || resolvedWs === homeRoot)
      ) {
        return candidateRoot;
      }
    }
  }
  return workspaceDir;
}

export function formatStageName(rawName) {
  if (!rawName || typeof rawName !== 'string') {
    throw new TypeError('CRITICAL: rawName is required and must be a string');
  }
  return rawName
    .split(/[-_]+/)
    .filter(Boolean)
    .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Detects whether a given root directory is executing inside a git worktree.
 * @param {string} rootDir
 * @param {string|null} [explicitWorktreeName=null]
 * @returns {{ isWorktree: boolean, worktreeName: string|null }}
 */
export function detectWorktreeInfo(rootDir, explicitWorktreeName = null) {
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new TypeError('CRITICAL: rootDir is required and must be a non-empty string');
  }
  if (explicitWorktreeName !== null && explicitWorktreeName !== undefined && typeof explicitWorktreeName !== 'string') {
    throw new TypeError('CRITICAL: explicitWorktreeName must be a string or null');
  }

  if (explicitWorktreeName && explicitWorktreeName.trim()) {
    return { isWorktree: true, worktreeName: explicitWorktreeName.trim() };
  }

  const dotGitPath = join(rootDir, '.git');
  try {
    if (existsSync(dotGitPath) && statSync(dotGitPath).isFile()) {
      const content = readFileSync(dotGitPath, 'utf8').trim();
      const match = content.match(/^gitdir:\s*(.+)$/im);
      if (match) {
        const gitDirRaw = match[1].trim().replace(/\\/g, '/').replace(/\/+$/, '');
        const wtMatch = gitDirRaw.match(/\/worktrees\/([^/]+)$/);
        if (wtMatch && wtMatch[1]) {
          return { isWorktree: true, worktreeName: wtMatch[1] };
        }
      }
      return { isWorktree: true, worktreeName: basename(rootDir) || 'worktree' };
    }
  } catch {
    // ignore unreadable .git metadata
  }

  return { isWorktree: false, worktreeName: null };
}

function scanContextParentDir(targetDir, worktreeInfo = { isWorktree: false, worktreeName: null }) {
  if (!targetDir || !existsSync(targetDir)) return [];
  const baseName = basename(targetDir);
  const isWorktree = Boolean(worktreeInfo && worktreeInfo.isWorktree);
  const worktree = (isWorktree && worktreeInfo.worktreeName) ? String(worktreeInfo.worktreeName) : null;
  return readdirSync(targetDir, { withFileTypes: true })
    .filter(d => {
      if (!isDirOrLinkedDir(targetDir, d)) return false;
      const fullPath = join(targetDir, d.name);
      try {
        const subEntries = readdirSync(fullPath, { withFileTypes: true });
        return subEntries.some(sub => (isDirOrLinkedDir(fullPath, sub) && STAGE_DIR_REGEX.test(sub.name)) || sub.name === 'weave.md' || sub.name === 'status.md' || (isDirOrLinkedDir(fullPath, sub) && sub.name === 'agents'));
      } catch {
        return false;
      }
    })
    .map(d => {
      const fullPath = join(targetDir, d.name).replace(/\\/g, '/');
      const dirLabel = `${baseName}/${d.name}`;
      return {
        id: d.name,
        name: d.name,
        path: fullPath,
        title: dirLabel,
        displayPath: dirLabel,
        mtime: statSync(fullPath).mtimeMs,
        isWorktree,
        worktree
      };
    });
}

function isExistingDirectory(dirPath) {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function collectWorkspaceCandidateRoots(workspaceDir) {
  const normalizeRootKey = (p) => {
    const resolved = resolvePath(p);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const mainWtInfo = detectWorktreeInfo(workspaceDir, null);
  const candidateRoots = [{ root: workspaceDir, worktreeInfo: mainWtInfo, isExternal: false }];
  const seenRoots = new Set([normalizeRootKey(workspaceDir)]);

  const addWorktreeCandidate = (wtPath, fallbackName, isExternal = false) => {
    if (!wtPath || !isExistingDirectory(wtPath)) return;
    const key = normalizeRootKey(wtPath);
    if (seenRoots.has(key)) return;
    seenRoots.add(key);
    candidateRoots.push({
      root: resolvePath(wtPath),
      worktreeInfo: detectWorktreeInfo(wtPath, fallbackName),
      isExternal
    });
  };

  for (const relParts of [['.solony', 'worktrees'], ['.worktrees'], ['.claude', 'worktrees'], ['worktrees']]) {
    const worktreesRoot = join(workspaceDir, ...relParts);
    if (!existsSync(worktreesRoot) || !isPathWithinRoot(worktreesRoot, workspaceDir, false)) continue;
    try {
      for (const wt of readdirSync(worktreesRoot, { withFileTypes: true })) {
        const wtCandidate = join(worktreesRoot, wt.name);
        if (isDirOrLinkedDir(worktreesRoot, wt) && isPathWithinRoot(wtCandidate, workspaceDir, false)) {
          addWorktreeCandidate(wtCandidate, wt.name, false);
        }
      }
    } catch {
      // ignore unreadable worktrees container
    }
  }

  const gitWorktreesMeta = join(workspaceDir, '.git', 'worktrees');
  if (existsSync(gitWorktreesMeta) && isPathWithinRoot(gitWorktreesMeta, workspaceDir, false)) {
    try {
      for (const wtMeta of readdirSync(gitWorktreesMeta, { withFileTypes: true })) {
        if (!wtMeta.isDirectory()) continue;
        const metaDir = join(gitWorktreesMeta, wtMeta.name);
        const gitdirFile = join(metaDir, 'gitdir');
        if (!existsSync(gitdirFile) || lstatSync(gitdirFile).isSymbolicLink()) continue;
        const rawTarget = readFileSync(gitdirFile, 'utf8').trim();
        if (!rawTarget) continue;
        const resolvedDotGit = resolvePath(metaDir, rawTarget);
        const wtRoot = basename(resolvedDotGit) === '.git' ? dirname(resolvedDotGit) : resolvedDotGit;
        const wtDotGit = join(wtRoot, '.git');
        if (!existsSync(wtDotGit) || lstatSync(wtDotGit).isSymbolicLink() || !statSync(wtDotGit).isFile()) continue;
        const backText = readFileSync(wtDotGit, 'utf8').trim();
        const backMatch = backText.match(/^gitdir:\s*(.+)$/im);
        if (!backMatch || !backMatch[1]) continue;
        const resolvedBackDir = resolvePath(wtRoot, backMatch[1].trim());
        if (!isPathWithinRoot(resolvedBackDir, gitWorktreesMeta, false)) continue;
        const isExt = !isPathWithinRoot(wtRoot, workspaceDir, true);
        addWorktreeCandidate(wtRoot, wtMeta.name, isExt);
      }
    } catch {
      // ignore unreadable .git/worktrees metadata
    }
  }

  return candidateRoots;
}

export function getVerifiedWorktreeRoots(workspaceDir) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('CRITICAL: Workspace directory is required and must be a string');
  }
  return collectWorkspaceCandidateRoots(workspaceDir)
    .slice(1)
    .map((entry) => entry.root);
}

export function getAllContextDirs(workspaceDir) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('CRITICAL: Workspace directory is required and must be a string');
  }
  const candidateRoots = collectWorkspaceCandidateRoots(workspaceDir);

  const seenKeys = new Set();
  const entries = [];
  for (const { root, worktreeInfo } of candidateRoots) {
    const runsDir = join(root, 'runs');
    const outputDir = join(root, 'output');
    const targetDirs = [runsDir, outputDir].filter(d => existsSync(d));
    for (const targetDir of targetDirs) {
      for (const item of scanContextParentDir(targetDir, worktreeInfo)) {
        const dedupeKey = `${item.isWorktree ? `wt:${item.worktree}` : 'main'}:${item.id}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
          entries.push(item);
        }
      }
    }
  }

  entries.sort((a, b) => b.mtime - a.mtime);
  return entries;
}

export const getAllShowDirs = getAllContextDirs;

export function getActiveContextDir(workspaceDir) {
  const all = getAllContextDirs(workspaceDir);
  return all.length > 0 ? all[0].path : null;
}

export const getActiveShowDir = getActiveContextDir;

export function resolveRequestedContextDir(workspaceDir, data, preloadedContexts = null) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    throw new Error('CRITICAL: Workspace directory is required and must be a string');
  }
  const wsResolved = resolvePath(workspaceDir);
  let cachedContexts = Array.isArray(preloadedContexts) ? preloadedContexts : null;
  let cachedWtRoots = null;

  const getContexts = () => {
    if (!cachedContexts) cachedContexts = getAllContextDirs(wsResolved);
    return cachedContexts;
  };
  const getWtRoots = () => {
    if (!cachedWtRoots) cachedWtRoots = getVerifiedWorktreeRoots(wsResolved);
    return cachedWtRoots;
  };
  const isAuthorizedContextCandidate = (candidatePath) => {
    if (!isExistingDirectory(candidatePath)) return false;
    if (isPathWithinRoot(candidatePath, wsResolved, false)) return true;
    if (getWtRoots().some((wtRoot) => isPathWithinRoot(candidatePath, wtRoot, false))) return true;
    return getContexts().some((item) => item?.path && resolvePath(item.path) === candidatePath);
  };

  for (const rawKey of ['contextDir', 'showDir']) {
    const rawVal = data && typeof data[rawKey] === 'string' ? data[rawKey].trim() : '';
    if (!rawVal) continue;
    const candidate = resolvePath(wsResolved, rawVal);
    if (isAuthorizedContextCandidate(candidate)) {
      return candidate;
    }
  }

  if (data && (data.contextId || data.showId)) {
    const id = String(data.contextId || data.showId);
    const runsRoot = join(wsResolved, 'runs');
    const runsCandidate = join(runsRoot, id);
    if (isPathWithinRoot(runsCandidate, runsRoot, false) && isExistingDirectory(runsCandidate)) {
      return runsCandidate;
    }
    const outputRoot = join(wsResolved, 'output');
    const outputCandidate = join(outputRoot, id);
    if (isPathWithinRoot(outputCandidate, outputRoot, false) && isExistingDirectory(outputCandidate)) {
      return outputCandidate;
    }
    const found = getContexts().find((s) => s.id === id);
    if (found && found.path && isExistingDirectory(found.path)) {
      return found.path;
    }
  }

  const contexts = getContexts();
  return contexts.length > 0 ? contexts[0].path : null;
}

function isSafeFileWithinShow(filePath, showDir, rejectDirectSymlink = false) {
  try {
    if (rejectDirectSymlink && lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      return false;
    }
    if (!isPathWithinRoot(filePath, showDir, false)) {
      return false;
    }
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function extractContextTitle(showDir) {
  if (!showDir) return 'WeaveMX Pipeline';

  // 1. Check direct deliverables at context root
  const directCandidates = [
    join(showDir, '02_final_article.md'),
    join(showDir, '01_verified_draft.md'),
    join(showDir, 'final_article.md'),
    join(showDir, '02_concept.md'),
    join(showDir, '01_setup.md'),
    join(showDir, 'concept.md'),
    join(showDir, 'setup.md')
  ];
  for (const cand of directCandidates) {
    if (isSafeFileWithinShow(cand, showDir, false)) {
      const text = readFileSync(cand, 'utf8');
      const h1Match = text.match(/^#\s+(?:(?:Show\s+)?Concept:\s*|(?:Director\s+)?Setup(?:\s*&\s*Guidelines)?:\s*|Article:\s*)?(.+)$/m);
      if (h1Match) return h1Match[1].trim();
    }
  }

  // 2. Check stage subfolders
  const stageCandidates = [
    join(showDir, 'stage02_concept', 'concept.md'),
    join(showDir, 'stage01_setup', 'setup.md'),
    join(showDir, 'stage01_setup', 'agents', 'director', 'setup.md'),
    join(showDir, 'stage01_drafting', 'agents', 'writer', 'draft.md')
  ];
  for (const s of stageCandidates) {
    if (isSafeFileWithinShow(s, showDir, false)) {
      const text = readFileSync(s, 'utf8');
      const topicMatch = text.match(/\*\s+\*\*Topic\*\*:\s*(.+)/i);
      if (topicMatch) return topicMatch[1].trim();
      const h1Match = text.match(/^#\s+(?:(?:Show\s+)?Concept:\s*|(?:Director\s+)?Setup(?:\s*&\s*Guidelines)?:\s*|Article:\s*)?(.+)$/m);
      if (h1Match) return h1Match[1].trim();
    }
  }

  // 3. Check weave.md (or legacy status.md)
  for (const statusName of ['weave.md', 'status.md']) {
    const statusPath = join(showDir, statusName);
    if (isSafeFileWithinShow(statusPath, showDir, true)) {
      const text = readFileSync(statusPath, 'utf8');
      const topicMatch = text.match(/topic:\s*"?([^"\r\n]+)"?/i);
      if (topicMatch) return topicMatch[1].trim();
    }
  }

  const base = basename(showDir);
  const slugWithDateMatch = base.match(/^[a-z]+_\d{2,4}[-_]\d{2}[-_]\d{2,4}_(.+)$/i);
  if (slugWithDateMatch) {
    return slugWithDateMatch[1].split(/[-_]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  const prefixMatch = base.match(/^[a-z]+_(.+)$/i);
  if (prefixMatch) {
    return prefixMatch[1].split(/[-_]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  }
  return base || 'WeaveMX Pipeline';
}

export const extractShowTitle = extractContextTitle;

/**
 * Parses the orchestrator's status file (weave.md, state.md, or status.md) in showDir.
 * Canonical status grammar: `[<stage>/]<state>[/<detail>]` (legacy `<state>/<stage>` is still read).
 * @param {string} showDir
 * @returns {{ rawStatus: string, stageSlug: string|null, baseStatus: string, subStatus: string, stageNum: number|null, isInProgress: boolean, isAwaitingReview: boolean, isCompleted: boolean, isBlocked: boolean, isWaiting: boolean, isNotStarted: boolean }|null}
 */
export function parseOrchestratorState(showDir) {
  if (!showDir || typeof showDir !== 'string') {
    throw new Error('CRITICAL: Show directory is required and must be a string');
  }
  const candidates = [join(showDir, 'weave.md'), join(showDir, 'state.md'), join(showDir, 'status.md')];
  for (const c of candidates) {
    if (isSafeFileWithinShow(c, showDir, true)) {
      const rawText = readFileSync(c, 'utf8');
      const { frontmatter } = parseFrontmatter(rawText);
      let rawStatus = '';
      if (frontmatter && typeof frontmatter.status === 'string') {
        rawStatus = frontmatter.status.trim();
      } else if (!frontmatter || Object.keys(frontmatter).length === 0) {
        const legacyMatch = rawText.replace(/^\uFEFF/, '').match(/^\s*status:\s*(.+?)\s*$/im);
        if (legacyMatch) {
          rawStatus = legacyMatch[1].trim().replace(/^["']|["']$/g, '').trim();
        }
      }
      if (rawStatus) {
        const lower = rawStatus.toLowerCase();
        const { stageSlug, baseStatus, subStatus } = splitOrchestratorStatus(rawStatus);
        const stageNumMatch = stageSlug ? stageSlug.match(STAGE_SEGMENT_NUM_REGEX) : null;
        const stageNum = stageNumMatch ? parseInt(stageNumMatch[1], 10) : null;
        const isAwaitingReview =
          baseStatus === 'awaiting_review' ||
          baseStatus === 'awaiting_user_review' ||
          (baseStatus === 'waiting' && /(?:^|[_-])(?:review|approval)(?:$|[_-])/.test(subStatus));
        const isInProgress = baseStatus === 'in_progress' || baseStatus === 'running' || baseStatus === 'revising';
        const isCompleted = baseStatus === 'completed' || lower === 'done';
        const isBlocked = baseStatus === 'blocked' || baseStatus === 'error' || baseStatus === 'failed';
        const isWaiting = baseStatus === 'waiting' && !isAwaitingReview;
        const isNotStarted = baseStatus === 'not_started' || baseStatus === 'initialized' || baseStatus === 'pending';
        return {
          rawStatus,
          stageSlug,
          baseStatus,
          subStatus,
          stageNum,
          isInProgress,
          isAwaitingReview,
          isCompleted,
          isBlocked,
          isWaiting,
          isNotStarted
        };
      }
    }
  }
  return null;
}

/**
 * Evaluates pipeline stage directories and derives each stage's current lifecycle status.
 * @param {string} showDir
 * @returns {{ showTitle: string, contextTitle: string, showDir: string, contextDir: string, activeStageNum: number|null, stages: Record<number, Record<string, unknown>>, stageList: Array<Record<string, unknown>> }}
 */
export function evaluatePipelineStages(showDir) {
  if (!showDir || typeof showDir !== 'string') {
    throw new Error('CRITICAL: Show directory is required and must be a string');
  }
  if (!existsSync(showDir)) {
    throw new Error(`CRITICAL: Show directory not found: ${showDir}`);
  }

  const subDirs = readdirSync(showDir, { withFileTypes: true })
    .filter(d => isDirOrLinkedDir(showDir, d) && STAGE_DIR_REGEX.test(d.name))
    .map(d => {
      const match = d.name.match(STAGE_DIR_REGEX);
      const num = parseInt(match[1], 10);
      const rawName = match[2];
      const name = formatStageName(rawName);
      return { dirName: d.name, num, rawName, name };
    });

  subDirs.sort((a, b) => a.num - b.num);

  const isInactiveBaseState = (rawStatusStr) => {
    const base = String(rawStatusStr || '').trim().toLowerCase().split('/')[0];
    return !base || base === 'initialized' || base === 'not_started' || base === 'pending';
  };

  const hasStartedAgentsActivity = (agentsRoot, depth = 0) => {
    if (depth > 6 || !existsSync(agentsRoot)) return false;
    let ents;
    try {
      ents = readdirSync(agentsRoot, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const ent of ents) {
      const full = join(agentsRoot, ent.name);
      if (ent.isFile()) {
        if (ent.name === 'weave.md' || ent.name === 'status.md') {
          if (isSafeFileWithinShow(full, showDir, true)) {
            const { frontmatter } = parseFrontmatter(readFileSync(full, 'utf8'));
            if (frontmatter && typeof frontmatter.status === 'string' && !isInactiveBaseState(frontmatter.status)) {
              return true;
            }
          }
        } else {
          return true;
        }
      } else if (ent.isDirectory()) {
        if (hasStartedAgentsActivity(full, depth + 1)) return true;
      }
    }
    return false;
  };

  const stageHasStartedActivity = (stagePath) => {
    let entries;
    try {
      entries = readdirSync(stagePath, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const ent of entries) {
      if (ent.isFile() && ent.name.endsWith('.md')) {
        if (ent.name === 'weave.md' || ent.name === 'status.md') {
          const full = join(stagePath, ent.name);
          if (isSafeFileWithinShow(full, showDir, true)) {
            const { frontmatter } = parseFrontmatter(readFileSync(full, 'utf8'));
            if (frontmatter && typeof frontmatter.status === 'string' && !isInactiveBaseState(frontmatter.status)) {
              return true;
            }
          }
        } else {
          return true;
        }
      } else if (ent.isDirectory() && ent.name === 'agents') {
        if (hasStartedAgentsActivity(join(stagePath, 'agents'), 0)) {
          return true;
        }
      }
    }
    return false;
  };

  const orchState = parseOrchestratorState(showDir);
  let effectiveStageNum = orchState ? orchState.stageNum : null;
  // When no stage is named (bare state, stageless-style status, or a non-stage detail such as a stray
  // subagent task slug 'in_progress/03_research'), infer the active stage from on-disk agent activity.
  const isActiveWithoutStage = orchState && effectiveStageNum === null &&
    (orchState.isInProgress || orchState.isAwaitingReview || orchState.isBlocked || orchState.isWaiting);
  if (isActiveWithoutStage && subDirs.length > 0) {
    let inferredStageNum = subDirs[0].num;
    for (const d of subDirs) {
      if (stageHasStartedActivity(join(showDir, d.dirName))) {
        inferredStageNum = d.num;
      }
    }
    effectiveStageNum = inferredStageNum;
  }

  const stages = {};
  let previousCompleted = true;
  let activeStageNum = null;

  for (const s of subDirs) {
    const stagePath = join(showDir, s.dirName);
    let isCompleted = false;
    let status = 'pending';
    let tag = `STAGE ${s.num}: PENDING`;

    if (orchState && orchState.isCompleted && effectiveStageNum === null) {
      isCompleted = true;
      status = 'completed';
      tag = `STAGE ${s.num}: COMPLETED`;
    } else if (orchState && orchState.isNotStarted && effectiveStageNum === null) {
      isCompleted = false;
      status = 'pending';
      tag = `STAGE ${s.num}: PENDING`;
    } else if (orchState && effectiveStageNum !== null) {
      // Orchestrator status file is the source of truth
      if (s.num < effectiveStageNum) {
        isCompleted = true;
        status = 'completed';
        tag = `STAGE ${s.num}: COMPLETED`;
      } else if (s.num === effectiveStageNum) {
        activeStageNum = s.num;
        if (orchState.isCompleted) {
          isCompleted = true;
          status = 'completed';
          tag = `STAGE ${s.num}: COMPLETED`;
        } else if (orchState.isAwaitingReview) {
          isCompleted = false;
          status = 'awaiting_review';
          tag = `STAGE ${s.num}: AWAITING REVIEW`;
        } else if (orchState.isBlocked) {
          isCompleted = false;
          status = 'blocked';
          tag = `STAGE ${s.num}: BLOCKED`;
        } else if (orchState.isInProgress || orchState.isWaiting) {
          isCompleted = false;
          status = 'in_progress';
          tag = `STAGE ${s.num}: IN PROGRESS`;
        } else {
          isCompleted = false;
          status = 'pending';
          tag = `STAGE ${s.num}: PENDING`;
        }
      } else {
        isCompleted = false;
        status = 'pending';
        tag = `STAGE ${s.num}: PENDING`;
      }
    } else {
      // Heuristic fallback when orchestrator weave file is absent
      let isAwaitingStageReview = false;
      let isStageBlocked = false;
      let isStageInProgress = false;
      let hasExplicitStageStatus = false;
      for (const statusName of ['weave.md', 'status.md']) {
        const stageStatusPath = join(stagePath, statusName);
        if (isSafeFileWithinShow(stageStatusPath, showDir, true)) {
          const text = readFileSync(stageStatusPath, 'utf8');
          const { frontmatter } = parseFrontmatter(text);
          let stageRaw = '';
          if (frontmatter && typeof frontmatter.status === 'string') {
            stageRaw = frontmatter.status.trim().toLowerCase();
          } else if (!frontmatter || Object.keys(frontmatter).length === 0) {
            const sm = text.replace(/^\uFEFF/, '').match(/^\s*status:\s*"?([^"\r\n]+)"?/im);
            if (sm) stageRaw = sm[1].trim().toLowerCase();
          }
          if (stageRaw) {
            hasExplicitStageStatus = true;
            const [stageBase] = stageRaw.split('/');
            if (stageBase === 'completed' || stageRaw === 'done') isCompleted = true;
            else if (stageBase === 'awaiting_review' || stageBase === 'awaiting_user_review') isAwaitingStageReview = true;
            else if (stageBase === 'blocked' || stageBase === 'error' || stageBase === 'failed') isStageBlocked = true;
            else if (stageBase === 'in_progress' || stageBase === 'running' || stageBase === 'revising' || stageBase === 'waiting') isStageInProgress = true;
            break;
          }
        }
      }

      if (!hasExplicitStageStatus && !isCompleted && !isAwaitingStageReview) {
        const filesInStage = readdirSync(stagePath, { withFileTypes: true })
          .filter(f => f.isFile() && f.name.endsWith('.md') && f.name !== 'weave.md' && f.name !== 'status.md');
        if (filesInStage.length > 0) isCompleted = true;
      }

      if (isCompleted) {
        status = 'completed';
        tag = `STAGE ${s.num}: COMPLETED`;
      } else if (isAwaitingStageReview) {
        status = 'awaiting_review';
        tag = `STAGE ${s.num}: AWAITING REVIEW`;
        if (activeStageNum === null) activeStageNum = s.num;
        previousCompleted = false;
      } else if (isStageBlocked) {
        status = 'blocked';
        tag = `STAGE ${s.num}: BLOCKED`;
        if (activeStageNum === null) activeStageNum = s.num;
        previousCompleted = false;
      } else if (isStageInProgress || previousCompleted) {
        status = 'in_progress';
        tag = `STAGE ${s.num}: IN PROGRESS`;
        if (activeStageNum === null) activeStageNum = s.num;
        previousCompleted = false;
      } else {
        previousCompleted = false;
      }
    }

    stages[s.num] = {
      num: s.num,
      name: s.name,
      title: `Stage ${s.num}: ${s.name}`,
      folder: `${s.dirName}/`,
      status,
      isCompleted,
      isAwaitingReview: status === 'awaiting_review',
      tag,
      dirName: s.dirName
    };
  }

  const stageList = Object.values(stages);
  if (activeStageNum === null && stageList.length > 0) {
    const firstActive = stageList.find(s => s.status === 'awaiting_review' || s.status === 'in_progress' || s.status === 'blocked');
    activeStageNum = firstActive ? firstActive.num : stageList[0].num;
  }

  return {
    showTitle: extractShowTitle(showDir),
    contextTitle: extractContextTitle(showDir),
    showDir,
    contextDir: showDir,
    activeStageNum,
    stages,
    stageList
  };
}
