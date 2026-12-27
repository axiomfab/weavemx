import fs from 'node:fs';
import path from 'node:path';

const WILDCARD_REGEX_FLAGS = (process.platform === 'win32' || process.platform === 'darwin') ? 'i' : '';

/**
 * Parses an input entry string into an optional logical name and raw path pattern.
 * Supports "- Draft: ../writer/draft.md" -> { name: "Draft", rawPath: "../writer/draft.md" }
 * as well as colons in `<local>` / `<Name>` (e.g. "C:/ws/a.md: C:/ws/b.md" or "Part 1:2: ../a.md")
 * while preserving standalone Windows drive paths like "C:/..." or "C:\\..." as rawPath.
 * @param {string} entry
 * @returns {{ name: string | null, rawPath: string }}
 */
export function parseInputEntry(entry) {
  if (typeof entry !== 'string' || !entry.trim()) {
    throw new TypeError('CRITICAL: Input entry must be a non-empty string.');
  }
  const trimmed = entry.trim();
  if (/^:\s*/.test(trimmed)) {
    throw new Error(`CRITICAL: Invalid named input entry '${entry}'. Expected '<Name>: <path>'.`);
  }
  // Split on the first ':<whitespace>' separator so colons without trailing whitespace
  // (such as Windows drive letters 'C:/foo' or labels like 'Part 1:2') remain intact.
  const match = trimmed.match(/^(.+?):\s+(.+)$/);
  if (match) {
    const name = match[1].trim();
    const rawPath = match[2].trim();
    if (!name || !rawPath) {
      throw new Error(`CRITICAL: Invalid named input entry '${entry}'. Expected '<Name>: <path>'.`);
    }
    return { name, rawPath };
  }
  return { name: null, rawPath: trimmed };
}

/**
 * Infers the path variable roots from an agent's absolute working directory:
 * 1. agentDir (${AGENT_DIR} — CWD of the agent)
 * 2. contextDir (${RUN_DIR} — runs/<context_slug>/ or legacy output/<context_slug>/)
 * 3. workspaceRoot (${PROJECT_DIR} — parent of runs/ or output/)
 * @param {string} agentDir
 * @returns {{ agentDir: string, contextDir: string | null, workspaceRoot: string | null }}
 */
export function inferLookupRoots(agentDir) {
  if (!agentDir || typeof agentDir !== 'string' || !path.isAbsolute(agentDir)) {
    throw new Error(`CRITICAL: agentDir must be an absolute path string (received: "${agentDir}").`);
  }
  const resolvedAgentDir = path.resolve(agentDir);
  const parts = resolvedAgentDir.split(path.sep);
  const fsRoot = path.parse(resolvedAgentDir).root;

  // Locate structural 'runs' or legacy 'output' segment (<workspaceRoot>/runs/<context_slug>/...)
  // scanning outer-to-inner so:
  // 1. An ancestor directory named 'agents' above the workspace never truncates search;
  // 2. A <context_slug> named 'runs' or 'output' (e.g. /ws/runs/runs/stage01_x/...) never shadows
  //    the enclosing 'runs'/'output' container;
  // 3. Any 'runs' or 'output' segment beneath an already-matched structural run's 'agents/'
  //    directory (e.g. .../output/show_49/stage01_setup/agents/output/sub_a) is ignored.
  let structuralIdx = -1;
  let fallbackRunsIdx = -1;
  let fallbackOutputIdx = -1;

  for (let i = 1; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (seg !== 'runs' && seg !== 'output') continue;
    const nextSeg = parts[i + 2] || '';
    const candidateCtx = parts.slice(0, i + 2).join(path.sep) || fsRoot;
    if (
      nextSeg === 'agents' ||
      /^stage\d{2}_/i.test(nextSeg) ||
      fs.existsSync(path.join(candidateCtx, 'weave.md'))
    ) {
      structuralIdx = i;
      break;
    }
    // Avoid treating '.../agents/runs' or consecutive '.../runs/runs' slug as fallback container
    if (parts[i - 1] !== 'agents') {
      if (seg === 'runs' && (fallbackRunsIdx === -1 || parts[i - 1] !== 'runs')) {
        fallbackRunsIdx = i;
      } else if (seg === 'output' && (fallbackOutputIdx === -1 || parts[i - 1] !== 'output')) {
        fallbackOutputIdx = i;
      }
    }
  }

  const runsIdx = structuralIdx !== -1
    ? structuralIdx
    : (fallbackRunsIdx !== -1 ? fallbackRunsIdx : fallbackOutputIdx);

  if (runsIdx > 0 && runsIdx + 1 < parts.length) {
    const rawWorkspaceRoot = parts.slice(0, runsIdx).join(path.sep);
    const workspaceRoot = rawWorkspaceRoot || fsRoot;
    const contextDir = parts.slice(0, runsIdx + 2).join(path.sep) || path.join(workspaceRoot, parts[runsIdx], parts[runsIdx + 1]);
    return { agentDir: resolvedAgentDir, contextDir, workspaceRoot };
  }

  return { agentDir: resolvedAgentDir, contextDir: null, workspaceRoot: null };
}

/**
 * Checks whether candidatePath resolves within (or equal to) rootDir, enforcing symlink-safe
 * containment against both existing targets and the nearest existing ancestor directory.
 * @param {string} candidatePath
 * @param {string} rootDir
 * @param {boolean} [allowEqual=true]
 * @returns {boolean}
 */
export function isPathWithinRoot(candidatePath, rootDir, allowEqual = true) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  if (typeof rootDir !== 'string' || !rootDir.trim()) return false;

  const normalizeCase = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(resolvedRoot, candidatePath);

  const rel = path.relative(normalizeCase(resolvedRoot), normalizeCase(resolvedCandidate));
  if (rel === '') {
    if (!allowEqual) return false;
  } else if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  if (fs.existsSync(resolvedRoot)) {
    try {
      const realRoot = fs.realpathSync(resolvedRoot);
      const rawRel = path.relative(resolvedRoot, resolvedCandidate);
      const segments = rawRel ? rawRel.split(/[\\/]+/).filter(Boolean) : [];
      let current = realRoot;
      let currentExists = true;
      let hops = 0;
      const MAX_SYMLINK_HOPS = 32;

      while (segments.length > 0) {
        const seg = segments.shift();
        if (!seg || seg === '.') continue;
        if (seg === '..') {
          if (!currentExists) return false;
          current = path.dirname(current);
          continue;
        }

        const nextPath = path.join(current, seg);
        if (!currentExists) {
          current = nextPath;
          continue;
        }

        const st = fs.lstatSync(nextPath, { throwIfNoEntry: false });
        if (!st) {
          current = nextPath;
          currentExists = false;
          continue;
        }

        if (st.isSymbolicLink()) {
          hops += 1;
          if (hops > MAX_SYMLINK_HOPS) {
            return false;
          }
          const rawLink = fs.readlinkSync(nextPath).replace(/^\\\\\?\\/, '');
          if (!rawLink) {
            return false;
          }
          if (path.isAbsolute(rawLink)) {
            const parsedLink = path.parse(rawLink);
            const linkRoot = (parsedLink.root === '\\' || parsedLink.root === '/')
              ? path.parse(current).root
              : parsedLink.root;
            current = fs.realpathSync(linkRoot);
            currentExists = true;
            const linkSegs = rawLink.slice(parsedLink.root.length).split(/[\\/]+/).filter(Boolean);
            segments.unshift(...linkSegs);
          } else {
            const linkSegs = rawLink.split(/[\\/]+/).filter(Boolean);
            segments.unshift(...linkSegs);
          }
          continue;
        }

        if (!st.isDirectory() && segments.length > 0) {
          return false;
        }
        current = nextPath;
      }

      const realRel = path.relative(normalizeCase(realRoot), normalizeCase(current));
      if (realRel === '') return allowEqual;
      if (realRel.startsWith('..') || path.isAbsolute(realRel)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Converts a segment containing '*' wildcards into a RegExp.
 * @param {string} pattern
 * @returns {RegExp}
 */
function wildcardToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, WILDCARD_REGEX_FLAGS);
}

/**
 * Expands a relative or absolute path (which may contain '*' wildcards in any path segment)
 * starting from baseDir. Returns an array of matching absolute file paths on disk.
 * @param {string} baseDir
 * @param {string} targetPattern
 * @returns {string[]}
 */
export function expandPathPattern(baseDir, targetPattern) {
  if (!baseDir || typeof baseDir !== 'string') {
    throw new TypeError('CRITICAL: baseDir must be a non-empty string.');
  }
  if (!targetPattern || typeof targetPattern !== 'string') {
    throw new TypeError('CRITICAL: targetPattern must be a non-empty string.');
  }

  const normalizedPattern = targetPattern.replace(/\\/g, '/');
  if (!normalizedPattern.includes('*')) {
    const candidate = path.isAbsolute(targetPattern)
      ? path.resolve(targetPattern)
      : path.resolve(baseDir, targetPattern);
    return fs.existsSync(candidate) ? [candidate] : [];
  }

  let startDir = baseDir;
  let relativeSegments = normalizedPattern.split('/').filter(Boolean);

  if (path.isAbsolute(targetPattern)) {
    const parsed = path.parse(targetPattern);
    startDir = parsed.root;
    const withoutRoot = targetPattern.slice(parsed.root.length).replace(/\\/g, '/');
    relativeSegments = withoutRoot.split('/').filter(Boolean);
  }

  let currentDirs = [path.resolve(startDir)];

  for (let i = 0; i < relativeSegments.length; i++) {
    const seg = relativeSegments[i];
    const isLast = i === relativeSegments.length - 1;
    const nextDirs = [];

    for (const dir of currentDirs) {
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;

      if (seg === '.' || seg === '..') {
        const stepped = path.resolve(dir, seg);
        if (fs.existsSync(stepped)) nextDirs.push(stepped);
        continue;
      }

      if (!seg.includes('*')) {
        const joined = path.join(dir, seg);
        if (fs.existsSync(joined)) {
          nextDirs.push(joined);
        }
        continue;
      }

      const regex = wildcardToRegExp(seg);
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        if (regex.test(ent.name)) {
          const full = path.join(dir, ent.name);
          if (isLast || ent.isDirectory()) {
            nextDirs.push(full);
          }
        }
      }
    }
    currentDirs = nextDirs;
  }

  return currentDirs.sort();
}

/**
 * Substitutes ${PROJECT_DIR}, ${RUN_DIR}, ${AGENT_DIR} (and $PROJECT_DIR$, $RUN_DIR$, $AGENT_DIR$)
 * in targetPath using provided lookup roots.
 * @param {string} targetPath
 * @param {{ agentDir?: string, contextDir?: string | null, workspaceRoot?: string | null }} roots
 * @returns {string}
 */
export function substitutePathVariables(targetPath, roots) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new TypeError('CRITICAL: targetPath must be a non-empty string.');
  }
  if (!roots || typeof roots !== 'object') {
    throw new TypeError('CRITICAL: roots must be a non-null object.');
  }
  const { workspaceRoot, contextDir, agentDir } = roots;

  const PATH_VAR_REGEX = /\$\{(PROJECT_DIR|RUN_DIR|AGENT_DIR)\}|\$(PROJECT_DIR|RUN_DIR|AGENT_DIR)\$/g;
  return targetPath.replace(PATH_VAR_REGEX, (_match, bracedName, delimitedName) => {
    const varName = bracedName || delimitedName;
    if (varName === 'PROJECT_DIR') {
      if (!workspaceRoot) {
        throw new Error('CRITICAL: Unable to resolve ${PROJECT_DIR}; could not infer workspace root.');
      }
      return workspaceRoot;
    }
    if (varName === 'RUN_DIR') {
      if (!contextDir) {
        throw new Error('CRITICAL: Unable to resolve ${RUN_DIR}; could not infer run context directory.');
      }
      return contextDir;
    }
    if (!agentDir) {
      throw new Error('CRITICAL: Unable to resolve ${AGENT_DIR}; could not infer agent directory.');
    }
    return agentDir;
  });
}

/**
 * Resolves a single input entry strictly relative to agentDir after substituting
 * explicit ${PROJECT_DIR}, ${RUN_DIR}, and ${AGENT_DIR} path variables.
 * Throws a CRITICAL error if no matching file exists on disk.
 * @param {string} agentDir
 * @param {string} entry
 * @returns {{ raw: string, name: string | null, pattern: string, matches: string[] }}
 */
export function resolveInputEntry(agentDir, entry) {
  const { name, rawPath } = parseInputEntry(entry);
  const roots = inferLookupRoots(agentDir);
  const substitutedPath = substitutePathVariables(rawPath, roots);
  const matches = expandPathPattern(agentDir, substitutedPath);

  if (matches.length > 0) {
    return { raw: entry, name, pattern: substitutedPath, matches };
  }

  const tried = path.isAbsolute(substitutedPath)
    ? substitutedPath
    : path.resolve(agentDir, substitutedPath);
  throw new Error(`CRITICAL: Input file does not exist on disk: ${tried} (declared as "${entry}")`);
}

/**
 * Validates and normalizes outputs argument (string or string[]) into a string[] (or null if omitted).
 * @param {unknown} outputs
 * @returns {string[] | null}
 */
export function normalizeOutputs(outputs) {
  if (outputs === null || outputs === undefined) return null;
  if (typeof outputs === 'string') {
    const trimmed = outputs.trim();
    if (!trimmed) {
      throw new TypeError('CRITICAL: Outputs string must be non-empty.');
    }
    if (/[\r\n]/.test(trimmed)) {
      throw new TypeError('CRITICAL: Output path entries must not contain newlines.');
    }
    return [trimmed];
  }
  if (Array.isArray(outputs)) {
    return outputs.map(item => {
      if (typeof item !== 'string' || !item.trim()) {
        throw new TypeError('CRITICAL: Each entry in outputs array must be a non-empty string.');
      }
      const trimmed = item.trim();
      if (/[\r\n]/.test(trimmed)) {
        throw new TypeError('CRITICAL: Output path entries must not contain newlines.');
      }
      return trimmed;
    });
  }
  throw new TypeError('CRITICAL: Outputs must be a non-empty string or array of strings.');
}

/**
 * Merges pre-initialized outputs bindings from weave.md (e.g. ["script.md: ${RUN_DIR}/02_script.md"])
 * with outputs passed to weave_update (e.g. ["script.md"]) so target mappings are preserved.
 * @param {string[]} existingOutputs
 * @param {string[] | null} updatedOutputs
 * @returns {string[]}
 */
export function mergeOutputDeclarations(existingOutputs, updatedOutputs) {
  const existing = Array.isArray(existingOutputs) ? existingOutputs : [];
  if (updatedOutputs === null || updatedOutputs === undefined) return existing;
  if (updatedOutputs.length === 0) return existing.length > 0 ? existing : [];
  if (existing.length === 0) return updatedOutputs;

  const result = [...existing];
  const localIndexMap = new Map();
  existing.forEach((entry, idx) => {
    const { name, rawPath } = parseInputEntry(entry);
    localIndexMap.set(name || rawPath, idx);
  });

  for (const upd of updatedOutputs) {
    const { name, rawPath } = parseInputEntry(upd);
    const localKey = name || rawPath;
    if (localIndexMap.has(localKey)) {
      if (name !== null) {
        result[localIndexMap.get(localKey)] = upd;
      }
    } else {
      localIndexMap.set(localKey, result.length);
      result.push(upd);
    }
  }
  return result;
}

/**
 * Verifies that every output entry exists on disk relative to resolvedDir, and promotes
 * any "<local>: <target>" bindings to their resolved destination.
 * @param {string} resolvedDir
 * @param {string | string[] | null} outputs
 * @returns {string[]}
 */
export function verifyOutputFiles(resolvedDir, outputs) {
  const normalized = normalizeOutputs(outputs);
  if (!normalized || normalized.length === 0) {
    return [];
  }
  const canonicalAgentDir = path.resolve(resolvedDir);
  const roots = inferLookupRoots(canonicalAgentDir);
  const nonRootWorkspace = (roots.workspaceRoot && path.resolve(roots.workspaceRoot) !== path.parse(path.resolve(roots.workspaceRoot)).root)
    ? roots.workspaceRoot
    : null;
  const allowedTargetRoots = [roots.contextDir, nonRootWorkspace, canonicalAgentDir].filter(Boolean);
  const isAllowedTargetDir = (cand) => allowedTargetRoots.some(root => isPathWithinRoot(cand, root, true));
  const isAllowedTargetFile = (cand) => allowedTargetRoots.some(root => isPathWithinRoot(cand, root, false));
  const allMatches = [];

  for (const item of normalized) {
    const { name: localPart, rawPath: targetPart } = parseInputEntry(item);
    if (localPart !== null) {
      const subLocal = substitutePathVariables(localPart, roots);
      const subTarget = substitutePathVariables(targetPart, roots);
      const isTargetDir = subTarget.endsWith('/') || subTarget.endsWith('\\');
      if (isTargetDir && subTarget.includes('*')) {
        throw new Error(`CRITICAL: Promoted output target directory '${targetPart}' cannot contain '*' wildcards.`);
      }
      if (!isTargetDir && path.dirname(subTarget).includes('*')) {
        throw new Error(`CRITICAL: Promoted output target '${targetPart}' cannot contain '*' wildcards in directory segments.`);
      }
      if (!subLocal.includes('*') && subTarget.includes('*')) {
        throw new Error(`CRITICAL: Non-wildcard local output '${localPart}' cannot map to wildcard target '${targetPart}'.`);
      }
      const absTarget = path.isAbsolute(subTarget) ? path.resolve(subTarget) : path.resolve(canonicalAgentDir, subTarget);

      const probeLocal = path.isAbsolute(subLocal)
        ? path.resolve(subLocal)
        : path.resolve(canonicalAgentDir, subLocal.replace(/\*/g, '_wildcard_'));
      if (!isPathWithinRoot(probeLocal, canonicalAgentDir, false)) {
        throw new Error(`CRITICAL: Local output '${localPart}' resolves outside agent working directory: ${canonicalAgentDir}`);
      }
      if (isTargetDir ? !isAllowedTargetDir(absTarget) : !isAllowedTargetFile(absTarget)) {
        throw new Error(`CRITICAL: Promoted output target '${targetPart}' resolves outside run/workspace sandbox boundary.`);
      }

      const isWeaveManifestPath = (p) => path.basename(p).toLowerCase() === 'weave.md';
      if (!isTargetDir && isWeaveManifestPath(absTarget)) {
        throw new Error(`CRITICAL: Promoted output target '${targetPart}' cannot overwrite a WeaveMX weave.md manifest.`);
      }
      if (isWeaveManifestPath(subLocal)) {
        throw new Error(`CRITICAL: Local output '${localPart}' cannot reference weave.md.`);
      }

      const localMatches = expandPathPattern(canonicalAgentDir, subLocal).filter((m) => !isWeaveManifestPath(m));
      for (const src of localMatches) {
        if (!isPathWithinRoot(src, canonicalAgentDir, false)) {
          throw new Error(`CRITICAL: Local output '${localPart}' resolves outside agent working directory: ${canonicalAgentDir}`);
        }
      }

      if (localMatches.length === 0) {
        const directProbe = isTargetDir ? path.join(absTarget, path.basename(subLocal)) : subTarget;
        const directMatches = expandPathPattern(canonicalAgentDir, directProbe).filter(
          (m) => !isWeaveManifestPath(m) && (!isTargetDir || path.resolve(m) !== path.resolve(absTarget))
        );
        if (directMatches.length > 0) {
          for (const dm of directMatches) {
            if (!isAllowedTargetFile(dm)) {
              throw new Error(`CRITICAL: Promoted output target '${targetPart}' resolves outside run/workspace sandbox boundary.`);
            }
          }
          allMatches.push(...directMatches);
          continue;
        }
        throw new Error(`CRITICAL: Output file does not exist on disk: ${path.join(canonicalAgentDir, subLocal)}`);
      }

      if (subLocal.includes('*')) {
        const seenDestinations = new Map();
        if (isTargetDir) {
          fs.mkdirSync(absTarget, { recursive: true });
          for (const src of localMatches) {
            const dest = path.join(absTarget, path.basename(src));
            if (isWeaveManifestPath(dest)) {
              throw new Error(`CRITICAL: Promoted output target '${targetPart}' cannot overwrite a WeaveMX weave.md manifest.`);
            }
            if (!isAllowedTargetFile(dest)) {
              throw new Error(`CRITICAL: Promoted output target '${targetPart}' resolves outside run/workspace sandbox boundary.`);
            }
            const resolvedDest = path.resolve(dest);
            const resolvedSrc = path.resolve(src);
            if (seenDestinations.has(resolvedDest) && seenDestinations.get(resolvedDest) !== resolvedSrc) {
              throw new Error(`CRITICAL: Wildcard output promotion collision: multiple local files ('${seenDestinations.get(resolvedDest)}' and '${resolvedSrc}') map to the same target path '${dest}'.`);
            }
            seenDestinations.set(resolvedDest, resolvedSrc);
            if (resolvedSrc !== resolvedDest) {
              fs.cpSync(src, dest, { recursive: true, force: true });
            }
            allMatches.push(dest);
          }
        } else if (path.basename(subTarget).includes('*') && path.basename(subLocal).includes('*')) {
          const localStarCount = (path.basename(subLocal).match(/\*/g) || []).length;
          const targetStarCount = (path.basename(subTarget).match(/\*/g) || []).length;
          if (localStarCount !== targetStarCount) {
            throw new Error(`CRITICAL: Wildcard count mismatch between local output '${localPart}' (${localStarCount} '*') and target '${targetPart}' (${targetStarCount} '*').`);
          }
          const escapedBase = path.basename(subLocal)
            .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
            .replace(/\*/g, '(.*)');
          const captureRegex = new RegExp(`^${escapedBase}$`, WILDCARD_REGEX_FLAGS);
          const targetDir = path.dirname(absTarget);
          const targetBasePattern = path.basename(subTarget);
          fs.mkdirSync(targetDir, { recursive: true });
          for (const src of localMatches) {
            const m = path.basename(src).match(captureRegex);
            let groupIdx = 1;
            const destBase = targetBasePattern.replace(/\*/g, () =>
              m && m[groupIdx] !== undefined ? m[groupIdx++] : ''
            );
            const dest = path.join(targetDir, destBase);
            if (isWeaveManifestPath(dest)) {
              throw new Error(`CRITICAL: Promoted output target '${targetPart}' cannot overwrite a WeaveMX weave.md manifest.`);
            }
            if (!isAllowedTargetFile(dest)) {
              throw new Error(`CRITICAL: Promoted output target '${targetPart}' resolves outside run/workspace sandbox boundary.`);
            }
            const resolvedDest = path.resolve(dest);
            const resolvedSrc = path.resolve(src);
            if (seenDestinations.has(resolvedDest) && seenDestinations.get(resolvedDest) !== resolvedSrc) {
              throw new Error(`CRITICAL: Wildcard output promotion collision: multiple local files ('${seenDestinations.get(resolvedDest)}' and '${resolvedSrc}') map to the same target path '${dest}'.`);
            }
            seenDestinations.set(resolvedDest, resolvedSrc);
            if (resolvedSrc !== resolvedDest) {
              fs.cpSync(src, dest, { recursive: true, force: true });
            }
            allMatches.push(dest);
          }
        } else {
          throw new Error(`CRITICAL: Wildcard output '${localPart}' cannot map to a single file target '${targetPart}'; target must be a directory ending in '/' or contain a matching '*' pattern.`);
        }
      } else {
        const src = localMatches[0];
        const dest = isTargetDir ? path.join(absTarget, path.basename(src)) : absTarget;
        if (isWeaveManifestPath(dest)) {
          throw new Error(`CRITICAL: Promoted output target '${targetPart}' cannot overwrite a WeaveMX weave.md manifest.`);
        }
        if (!isAllowedTargetFile(dest)) {
          throw new Error(`CRITICAL: Promoted output target '${targetPart}' resolves outside run/workspace sandbox boundary.`);
        }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        if (path.resolve(src) !== path.resolve(dest)) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        }
        allMatches.push(dest);
      }
    } else {
      const isWeaveManifestPath = (p) => path.basename(p).toLowerCase() === 'weave.md';
      const substituted = substitutePathVariables(targetPart, roots);
      if (isWeaveManifestPath(substituted)) {
        throw new Error(`CRITICAL: Output path '${targetPart}' cannot reference a WeaveMX weave.md manifest.`);
      }
      const probeBare = path.isAbsolute(substituted)
        ? path.resolve(substituted)
        : path.resolve(canonicalAgentDir, substituted.replace(/\*/g, '_wildcard_'));
      if (!isAllowedTargetFile(probeBare)) {
        throw new Error(`CRITICAL: Output path '${targetPart}' resolves outside workspace sandbox boundary.`);
      }
      const matches = expandPathPattern(canonicalAgentDir, substituted).filter((m) => !isWeaveManifestPath(m));
      if (matches.length === 0) {
        const targetPath = path.isAbsolute(substituted) ? substituted : path.join(canonicalAgentDir, substituted);
        throw new Error(`CRITICAL: Output file does not exist on disk: ${targetPath}`);
      }
      for (const m of matches) {
        if (!isAllowedTargetFile(m)) {
          throw new Error(`CRITICAL: Output path '${targetPart}' resolves outside workspace sandbox boundary.`);
        }
      }
      allMatches.push(...matches);
    }
  }
  return allMatches;
}

/**
 * Copies verified output file(s) directly in Node.js to an external absolute destination
 * file or directory path so zero deliverable bytes pass through LLM context.
 * @param {string[]} sourcePaths - Resolved absolute paths of verified output files.
 * @param {string} mirrorTo - Absolute destination file path (for a single source) or directory path.
 * @returns {string[]} Resolved absolute destination paths written/verified.
 */
export function mirrorOutputFiles(sourcePaths, mirrorTo) {
  if (typeof mirrorTo !== 'string' || !mirrorTo.trim()) {
    throw new TypeError('CRITICAL: mirror_to must be a non-empty string.');
  }
  const trimmedTarget = mirrorTo.trim();
  if (!path.isAbsolute(trimmedTarget)) {
    throw new Error(`CRITICAL: mirror_to must be an absolute path (received relative path: "${trimmedTarget}"). Provide the full destination path.`);
  }
  if (!Array.isArray(sourcePaths) || sourcePaths.length === 0) {
    throw new Error('CRITICAL: mirror_to requires at least one verified output file to copy.');
  }

  const endsWithSep = trimmedTarget.endsWith('/') || trimmedTarget.endsWith('\\');
  const cleanRawTarget = trimmedTarget.replace(/[\\/]+$/, '') || trimmedTarget;
  const absMirror = path.resolve(trimmedTarget);
  if (
    fs.lstatSync(cleanRawTarget, { throwIfNoEntry: false })?.isSymbolicLink() ||
    fs.lstatSync(absMirror, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    throw new Error(`CRITICAL: Refusing to mirror output to symlinked destination path: ${absMirror}`);
  }
  const existsAsDir = fs.existsSync(absMirror) && fs.statSync(absMirror).isDirectory();
  const isTargetDir = endsWithSep || existsAsDir;

  if (!isTargetDir && sourcePaths.length > 1) {
    throw new Error(`CRITICAL: mirror_to target '${trimmedTarget}' must be a directory (ending in '/' or an existing directory) when mirroring ${sourcePaths.length} output files.`);
  }

  const mirrored = [];
  if (isTargetDir) {
    const seenDestinations = new Map();
    const copyPlan = [];
    for (const src of sourcePaths) {
      if (typeof src !== 'string' || !fs.existsSync(src)) {
        throw new Error(`CRITICAL: Source output file does not exist on disk: ${src}`);
      }
      const dest = path.join(absMirror, path.basename(src));
      if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error(`CRITICAL: Refusing to mirror output to symlinked destination path: ${dest}`);
      }
      const resolvedDest = path.resolve(dest);
      const resolvedSrc = path.resolve(src);
      if (seenDestinations.has(resolvedDest) && seenDestinations.get(resolvedDest) !== resolvedSrc) {
        throw new Error(`CRITICAL: Output mirror collision: multiple source files ('${seenDestinations.get(resolvedDest)}' and '${resolvedSrc}') map to the same destination path '${dest}'.`);
      }
      seenDestinations.set(resolvedDest, resolvedSrc);
      copyPlan.push({ src, dest, resolvedSrc, resolvedDest });
    }
    fs.mkdirSync(absMirror, { recursive: true });
    for (const { src, dest, resolvedSrc, resolvedDest } of copyPlan) {
      if (resolvedSrc !== resolvedDest) {
        if (fs.statSync(src).isDirectory()) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        } else {
          fs.copyFileSync(src, dest);
        }
      }
      mirrored.push(dest);
    }
  } else {
    const src = sourcePaths[0];
    if (typeof src !== 'string' || !fs.existsSync(src)) {
      throw new Error(`CRITICAL: Source output file does not exist on disk: ${src}`);
    }
    fs.mkdirSync(path.dirname(absMirror), { recursive: true });
    if (path.resolve(src) !== path.resolve(absMirror)) {
      if (fs.statSync(src).isDirectory()) {
        fs.cpSync(src, absMirror, { recursive: true, force: true });
      } else {
        fs.copyFileSync(src, absMirror);
      }
    }
    mirrored.push(absMirror);
  }

  return mirrored;
}

export {
  normalizeOutputs as normalizeDeliverable,
  verifyOutputFiles as verifyDeliverableFiles
};
