import fs from 'node:fs';
import path from 'node:path';
import { parseFrontmatter, serializeStatus } from '../../../src/frontmatter.mjs';
import { checkAgentInputs, resolveAgentOutputs, isPathWithinRoot } from './input_verifier.mjs';

const FORBIDDEN_FM_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_FM_KEY_REGEX = /^[A-Za-z0-9_-]+$/;

function writeStatusFileAtomic(filePath, content) {
  if (fs.lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`CRITICAL: Refusing to write symlinked weave.md: ${filePath}`);
  }
  const dir = path.dirname(filePath);
  const tmpPath = path.join(
    dir,
    `.weave.md.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
    if (fs.lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`CRITICAL: Refusing to write symlinked weave.md: ${filePath}`);
    }
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.lstatSync(tmpPath, { throwIfNoEntry: false })) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // best-effort temp cleanup
    }
    throw err;
  }
}

export function executeStatusUpdate(params, workspaceRoot) {
  if (!params || typeof params !== 'object') throw new TypeError('CRITICAL: params must be a non-null object');
  const { show, stage, agent, status, metadata, content, mode = 'append' } = params;
  if (!show || typeof show !== 'string') throw new TypeError('CRITICAL: show parameter is required and must be a string');
  if (!stage || typeof stage !== 'string') throw new TypeError('CRITICAL: stage parameter is required and must be a string');
  if (!agent || typeof agent !== 'string') throw new TypeError('CRITICAL: agent parameter is required and must be a string');
  if (mode !== 'append' && mode !== 'overwrite') throw new TypeError(`CRITICAL: mode must be 'append' or 'overwrite', got '${mode}'`);
  if (!workspaceRoot || typeof workspaceRoot !== 'string') throw new TypeError('CRITICAL: workspaceRoot parameter is required and must be a string');

  const runsCandidateRoot = path.resolve(workspaceRoot, 'runs');
  const outputCandidateRoot = path.resolve(workspaceRoot, 'output');
  let baseDir;
  if (
    isPathWithinRoot(path.resolve(runsCandidateRoot, show), runsCandidateRoot, false) &&
    fs.existsSync(path.resolve(runsCandidateRoot, show))
  ) {
    baseDir = 'runs';
  } else if (
    isPathWithinRoot(path.resolve(outputCandidateRoot, show), outputCandidateRoot, false) &&
    fs.existsSync(path.resolve(outputCandidateRoot, show))
  ) {
    baseDir = 'output';
  } else {
    baseDir = fs.existsSync(runsCandidateRoot) ? 'runs' : 'output';
  }
  const baseRoot = path.resolve(workspaceRoot, baseDir);
  const showRoot = path.resolve(baseRoot, show);
  if (!isPathWithinRoot(showRoot, baseRoot, false)) {
    throw new Error(`CRITICAL: Path traversal detected in show parameter '${show}'`);
  }
  const stageRoot = path.resolve(showRoot, stage);
  if (!isPathWithinRoot(stageRoot, showRoot, false)) {
    throw new Error(`CRITICAL: Path traversal detected in stage parameter '${stage}'`);
  }
  const agentsDir = path.join(stageRoot, 'agents');
  if (!isPathWithinRoot(agentsDir, stageRoot, false)) {
    throw new Error(`CRITICAL: Path traversal detected in agents directory for stage '${stage}'`);
  }
  const agentDir = path.resolve(agentsDir, agent);
  if (!isPathWithinRoot(agentDir, agentsDir, false)) {
    throw new Error(`CRITICAL: Path traversal detected in agent parameter '${agent}'`);
  }
  if (!fs.existsSync(agentDir)) fs.mkdirSync(agentDir, { recursive: true });

  const filePath = path.join(agentDir, 'weave.md');
  if (
    fs.lstatSync(filePath, { throwIfNoEntry: false })?.isSymbolicLink() ||
    !isPathWithinRoot(filePath, agentsDir, false)
  ) {
    throw new Error(`CRITICAL: Refusing to access symlinked or out-of-root weave.md: ${filePath}`);
  }

  let currentFm = {}, currentBody = '';
  if (fs.existsSync(filePath)) {
    const parsed = parseFrontmatter(fs.readFileSync(filePath, 'utf-8'));
    currentFm = parsed.frontmatter;
    currentBody = parsed.body.trim();
  } else {
    const legacyStatusPath = path.join(agentDir, 'status.md');
    const legacyFlatPath = path.join(agentsDir, `${agent}.md`);
    if (fs.lstatSync(legacyStatusPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`CRITICAL: Refusing to access symlinked status.md: ${legacyStatusPath}`);
    }
    if (fs.lstatSync(legacyFlatPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error(`CRITICAL: Refusing to access symlinked legacy status file: ${legacyFlatPath}`);
    }
    if (fs.existsSync(legacyStatusPath) && isPathWithinRoot(legacyStatusPath, agentsDir, false)) {
      const parsed = parseFrontmatter(fs.readFileSync(legacyStatusPath, 'utf-8'));
      currentFm = parsed.frontmatter;
      currentBody = parsed.body.trim();
    } else if (fs.existsSync(legacyFlatPath) && isPathWithinRoot(legacyFlatPath, agentsDir, false)) {
      const parsed = parseFrontmatter(fs.readFileSync(legacyFlatPath, 'utf-8'));
      currentFm = parsed.frontmatter;
      currentBody = parsed.body.trim();
    }
  }

  if (status !== undefined) {
    if (typeof status !== 'string' || !status.trim()) {
      throw new TypeError('CRITICAL: status must be a non-empty string if provided');
    }
    if (/[\r\n]/.test(status)) throw new TypeError('CRITICAL: status must not contain newlines');
    currentFm.status = status.trim();
  } else if (!currentFm.status) {
    currentFm.status = 'in_progress';
  }
  const isValidMetaScalar = (v) =>
    v === null ||
    typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isFinite(v)) ||
    (typeof v === 'string' && !/[\r\n]/.test(v));
  if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
    for (const [metaKey, metaVal] of Object.entries(metadata)) {
      if (!SAFE_FM_KEY_REGEX.test(metaKey) || FORBIDDEN_FM_KEYS.has(metaKey)) {
        throw new Error(`CRITICAL: Invalid metadata key '${metaKey}'`);
      }
      if (!isValidMetaScalar(metaVal) && !(Array.isArray(metaVal) && metaVal.every(isValidMetaScalar))) {
        throw new TypeError(`CRITICAL: Invalid metadata value for key '${metaKey}'; expected primitive or array of primitives`);
      }
      currentFm[metaKey] = metaVal;
    }
  }

  const nowIso = new Date().toISOString();
  currentFm.updated_at = nowIso;
  let finalBody = currentBody;
  if (mode === 'overwrite') {
    finalBody = (content || '').trim();
  } else if (content && typeof content === 'string' && content.trim()) {
    const utcTimestamp = nowIso.replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
    const newEntry = `### ⏱️ Update — ${utcTimestamp}\n\n${content.trim()}`;
    finalBody = currentBody ? `${currentBody}\n\n${newEntry}` : newEntry;
  }

  writeStatusFileAtomic(filePath, serializeStatus(currentFm, finalBody, { allowExtraKeys: true }));
  return { filePath, frontmatter: currentFm, body: finalBody };
}

const MAX_AGENTS_SCAN_DEPTH = 12;

function isDirOrLinkedDirInRoot(parentDir, dirent, rootBound) {
  const full = path.join(parentDir, dirent.name);
  if (!isPathWithinRoot(full, rootBound, false)) return false;
  if (dirent.isDirectory()) return true;
  if (dirent.isSymbolicLink()) {
    try {
      return fs.statSync(full).isDirectory();
    } catch {
      return false;
    }
  }
  return false;
}

function scanAgentsDir(agentsDir, workspaceRoot, showDir, stageName, containmentRoot = null) {
  const resolvedAgentsDir = path.resolve(agentsDir);
  const effectiveRoot = containmentRoot ? path.resolve(containmentRoot) : resolvedAgentsDir;
  if (!isPathWithinRoot(resolvedAgentsDir, effectiveRoot, true)) {
    return {};
  }

  const activeRealAncestors = new Set();

  function isSafeStatusFile(candidateFile) {
    return !fs.lstatSync(candidateFile, { throwIfNoEntry: false })?.isSymbolicLink() &&
      isPathWithinRoot(candidateFile, resolvedAgentsDir, false) &&
      isPathWithinRoot(candidateFile, effectiveRoot, false) &&
      fs.existsSync(candidateFile) &&
      fs.statSync(candidateFile).isFile();
  }

  function getNodeTime(n) {
    if (!n) return 0;
    if (typeof n.createdAt === 'number' && n.createdAt > 0) return n.createdAt;
    if (n.type === 'group' && Array.isArray(n.children) && n.children.length > 0) {
      return Math.min(...n.children.map(getNodeTime));
    }
    return 0;
  }

  function scanDir(dir, rel = '', depth = 0) {
    if (depth > MAX_AGENTS_SCAN_DEPTH) return null;
    let realDir;
    try {
      realDir = fs.realpathSync(dir);
    } catch {
      return null;
    }
    if (activeRealAncestors.has(realDir)) return null;
    activeRealAncestors.add(realDir);

    try {
      const weaveFile = path.join(dir, 'weave.md');
      const legacyStatusFile = path.join(dir, 'status.md');
      const statusFile = isSafeStatusFile(weaveFile)
        ? weaveFile
        : (isSafeStatusFile(legacyStatusFile) ? legacyStatusFile : null);
      if (rel && statusFile) {
        const raw = fs.readFileSync(statusFile, 'utf-8');
        const parsed = parseFrontmatter(raw);
        const fm = parsed.frontmatter;
        if (fm && (!fm.type || fm.type === 'agent')) {
          const rawOut = fm.outputs !== undefined ? fm.outputs : fm.deliverable;
          const { deliverableContent, outputItems } = resolveAgentOutputs(dir, rawOut, workspaceRoot, showDir, stageName);
          const inputStatuses = Array.isArray(fm.inputs) ? checkAgentInputs(dir, fm.inputs, workspaceRoot, showDir) : [];
          let createdAt = 0;
          try {
            const stat = fs.statSync(statusFile);
            const dirStat = fs.statSync(dir);
            const candidates = [stat.birthtimeMs, dirStat.birthtimeMs, stat.ctimeMs, dirStat.ctimeMs].filter(t => typeof t === 'number' && t > 0);
            createdAt = candidates.length > 0 ? Math.min(...candidates) : 0;
          } catch {
            // fallback
          }
          return {
            type: 'agent',
            id: rel.replace(/\//g, '_'),
            relPath: rel,
            name: path.basename(dir),
            filename: path.basename(statusFile),
            frontmatter: fm,
            body: parsed.body.trim(),
            deliverableContent,
            outputItems,
            statusContent: raw,
            inputStatuses,
            createdAt
          };
        }
      }

      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const children = [];

      if (!rel) {
        for (const ent of entries) {
          if (ent.isFile() && ent.name.endsWith('.md') && ent.name !== 'weave.md' && ent.name !== 'status.md') {
            const filePath = path.join(dir, ent.name);
            if (!isSafeStatusFile(filePath)) continue;
            const raw = fs.readFileSync(filePath, 'utf-8');
            const parsed = parseFrontmatter(raw);
            const fm = parsed.frontmatter;
            if (fm && (fm.type === 'agent' || fm.status)) {
              const key = path.basename(ent.name, '.md');
              const rawOut = fm.outputs !== undefined ? fm.outputs : fm.deliverable;
              const { deliverableContent, outputItems } = resolveAgentOutputs(dir, rawOut, workspaceRoot, showDir, stageName);
              let createdAt = 0;
              try {
                const stat = fs.statSync(filePath);
                createdAt = stat.birthtimeMs || stat.ctimeMs || 0;
              } catch {
                // fallback
              }
              children.push({
                type: 'agent',
                id: key,
                relPath: key,
                name: key,
                filename: ent.name,
                frontmatter: fm,
                body: parsed.body.trim(),
                deliverableContent,
                outputItems,
                statusContent: raw,
                createdAt
              });
            }
          }
        }
      }

      for (const ent of entries) {
        if (isDirOrLinkedDirInRoot(dir, ent, effectiveRoot)) {
          const subDir = path.join(dir, ent.name);
          if (!isPathWithinRoot(subDir, resolvedAgentsDir, false)) {
            continue;
          }
          const subRel = rel ? `${rel}/${ent.name}` : ent.name;
          const child = scanDir(subDir, subRel, depth + 1);
          if (child) children.push(child);
        }
      }

      if (children.length === 0) return null;
      children.sort((a, b) => {
        const ta = getNodeTime(a);
        const tb = getNodeTime(b);
        if (ta && tb && ta !== tb) return ta - tb;
        return (a.name || a.id).localeCompare(b.name || b.id);
      });
      if (!rel) return children;

      return {
        type: 'group',
        id: rel.replace(/\//g, '_'),
        relPath: rel,
        name: path.basename(dir),
        children,
        createdAt: getNodeTime({ children })
      };
    } finally {
      activeRealAncestors.delete(realDir);
    }
  }

  const rootNodes = (scanDir(agentsDir, '', 0) || []).sort((a, b) => {
    const ta = getNodeTime(a);
    const tb = getNodeTime(b);
    if (ta && tb && ta !== tb) return ta - tb;
    return (a.name || a.id).localeCompare(b.name || b.id);
  });
  const map = {};
  function indexNode(node) {
    let key = node.id;
    if (Object.hasOwn(map, key) && map[key] !== node) {
      const altKey = node.relPath && !Object.hasOwn(map, node.relPath) ? node.relPath : null;
      if (altKey) {
        key = altKey;
      } else {
        let suffix = 2;
        while (Object.hasOwn(map, `${node.id}__${suffix}`)) suffix++;
        key = `${node.id}__${suffix}`;
      }
      node.id = key;
    }
    map[key] = node;
    if (node.type === 'group' && node.children) {
      node.children.forEach(indexNode);
    }
  }
  rootNodes.forEach(indexNode);
  map._nodes = rootNodes;
  return map;
}

function resolveShowFullPath(showDir, workspaceRoot) {
  if (path.isAbsolute(showDir) && fs.existsSync(showDir)) return showDir;
  const runsPath = path.join(workspaceRoot, 'runs', showDir);
  return fs.existsSync(runsPath) ? runsPath : path.join(workspaceRoot, 'output', showDir);
}

export function readStageAgents(showDir, stageName, workspaceRoot) {
  if (!showDir || !stageName || !workspaceRoot) {
    throw new TypeError('CRITICAL: showDir, stageName, and workspaceRoot are required strings');
  }
  const showFullPath = resolveShowFullPath(showDir, workspaceRoot);
  const containmentRoot = isPathWithinRoot(showFullPath, workspaceRoot, false)
    ? path.resolve(workspaceRoot)
    : path.resolve(showFullPath);
  let agentsDir = path.join(showFullPath, stageName, 'agents');
  if (!fs.existsSync(agentsDir)) {
    const altStage = stageName.startsWith('stage') ? stageName.replace(/^stage/, '') : `stage${stageName}`;
    const altDir = path.join(showFullPath, altStage, 'agents');
    if (fs.existsSync(altDir)) {
      agentsDir = altDir;
    } else {
      return {};
    }
  }
  return scanAgentsDir(agentsDir, workspaceRoot, showDir, stageName, containmentRoot);
}

export function readDirectAgents(showDir, workspaceRoot) {
  if (!showDir || typeof showDir !== 'string' || !workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new TypeError('CRITICAL: showDir and workspaceRoot are required strings');
  }
  const showFullPath = resolveShowFullPath(showDir, workspaceRoot);
  const containmentRoot = isPathWithinRoot(showFullPath, workspaceRoot, false)
    ? path.resolve(workspaceRoot)
    : path.resolve(showFullPath);
  const agentsDir = path.join(showFullPath, 'agents');
  if (!fs.existsSync(agentsDir)) {
    return {};
  }
  return scanAgentsDir(agentsDir, workspaceRoot, showDir, null, containmentRoot);
}

export function readAllStagesAgents(showDir, workspaceRoot) {
  if (!showDir || typeof showDir !== 'string' || !workspaceRoot || typeof workspaceRoot !== 'string') {
    throw new TypeError('CRITICAL: showDir and workspaceRoot are required strings');
  }
  const showFullPath = resolveShowFullPath(showDir, workspaceRoot);
  if (!fs.existsSync(showFullPath)) {
    return [];
  }
  const containmentRoot = isPathWithinRoot(showFullPath, workspaceRoot, false)
    ? path.resolve(workspaceRoot)
    : path.resolve(showFullPath);

  const STAGE_REGEX = /^stage(\d{2})_([^\s/\\]+)$/i;
  const entries = fs.readdirSync(showFullPath, { withFileTypes: true })
    .filter(d => isDirOrLinkedDirInRoot(showFullPath, d, containmentRoot) && STAGE_REGEX.test(d.name))
    .map(d => {
      const match = d.name.match(STAGE_REGEX);
      const num = parseInt(match[1], 10);
      const name = match[2]
        .split(/[-_]+/)
        .filter(Boolean)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ');
      return { num, name, stageDir: d.name };
    });

  entries.sort((a, b) => a.num - b.num);

  const list = [];
  for (const s of entries) {
    const agents = readStageAgents(showDir, s.stageDir, workspaceRoot);
    if (Object.keys(agents).length > 0) {
      list.push({ num: s.num, name: s.name, stageDir: s.stageDir, nodes: agents._nodes || Object.values(agents), agents });
    }
  }

  const directAgents = readDirectAgents(showDir, workspaceRoot);
  if (Object.keys(directAgents).length > 0) {
    const directNodes = directAgents._nodes || Object.values(directAgents);
    const directEntry = {
      num: null,
      name: 'Agents',
      stageDir: 'agents',
      nodes: directNodes,
      agents: directAgents
    };
    if (entries.length === 0) {
      list.push(directEntry);
    } else {
      list.unshift(directEntry);
    }
  }

  return list;
}
