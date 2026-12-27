import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseFrontmatter } from './frontmatter.mjs';
import { inferLookupRoots } from './path_resolver.mjs';
import { STAGE_DIR_REGEX } from './status_grammar.mjs';

/**
 * Reads up to the first 1,024 bytes (1KB) of a file with UTF-8 boundary safety.
 * @param {string} filePath 
 * @returns {string}
 */
export function readFirst1KB(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buffer, 0, 1024, 0);
    return new StringDecoder('utf8').write(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Reads a weave.md file in 4KB chunks until the closing YAML frontmatter delimiter (`---`)
 * is captured (up to `maxBytes`), preventing >1KB multi-input frontmatter truncation while
 * avoiding full reads of large markdown status logs.
 * @param {string} filePath
 * @param {number} [maxBytes=262144]
 * @returns {string}
 */
export function readFrontmatterChunk(filePath, maxBytes = 262144) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunkSize = 4096;
    let totalRead = 0;
    const decoder = new StringDecoder('utf8');
    let text = '';

    while (totalRead < maxBytes) {
      const toRead = Math.min(chunkSize, maxBytes - totalRead);
      const buf = Buffer.alloc(toRead);
      const bytesRead = fs.readSync(fd, buf, 0, toRead, totalRead);
      if (bytesRead <= 0) break;
      totalRead += bytesRead;
      text += decoder.write(buf.subarray(0, bytesRead));

      const clean = text.replace(/^\uFEFF/, '').trimStart();
      if (clean.length >= 3 && !clean.startsWith('---')) {
        break;
      }
      const closePattern = bytesRead < toRead
        ? /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*(?:\r?\n|$)/
        : /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??---[ \t]*\r?\n/;
      if (closePattern.test(clean)) {
        break;
      }
    }
    text += decoder.end();
    return text;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Recursively scans directory for agent weave.md files located under agents/ subdirectories.
 * @param {string} baseDir 
 * @returns {Array<{ agent_id: string, dir: string, statusFile: string }>}
 */
export function scanForAgents(baseDir) {
  const found = [];

  function scanInsideAgents(agentsDir, relPrefix = '') {
    if (!fs.existsSync(agentsDir)) return;
    const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const fullPath = path.join(agentsDir, ent.name);
      if (ent.isDirectory()) {
        const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        const statusFile = path.join(fullPath, 'weave.md');
        if (fs.existsSync(statusFile) && fs.statSync(statusFile).isFile()) {
          found.push({
            agent_id: nextRel,
            dir: fullPath,
            statusFile
          });
        } else {
          scanInsideAgents(fullPath, nextRel);
        }
      }
    }
  }

  function walk(current, stagePrefix = '') {
    if (!fs.existsSync(current)) return;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name === '.git') continue;
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'agents') {
          scanInsideAgents(full, stagePrefix);
        } else {
          const nextStagePrefix = STAGE_DIR_REGEX.test(ent.name)
            ? (stagePrefix ? `${stagePrefix}/${ent.name}` : ent.name)
            : stagePrefix;
          walk(full, nextStagePrefix);
        }
      }
    }
  }

  const resolvedBase = path.resolve(baseDir);
  const baseParts = resolvedBase.split(path.sep);
  const roots = inferLookupRoots(resolvedBase);
  const minSearchIdx = roots.contextDir ? roots.contextDir.split(path.sep).length : 0;

  let hasChildAgentsOrStages = false;
  if (fs.existsSync(resolvedBase)) {
    try {
      const topEntries = fs.readdirSync(resolvedBase, { withFileTypes: true });
      hasChildAgentsOrStages = topEntries.some(
        (ent) => ent.isDirectory() && (ent.name === 'agents' || ent.name === 'runs' || ent.name === 'output' || STAGE_DIR_REGEX.test(ent.name))
      );
    } catch {
      hasChildAgentsOrStages = false;
    }
  }

  let agentsIdx = -1;
  if (!hasChildAgentsOrStages) {
    for (let i = baseParts.length - 1; i >= minSearchIdx; i--) {
      if (baseParts[i] === 'agents') {
        const tailParts = baseParts.slice(i + 1);
        if (!tailParts.includes('runs') && !tailParts.includes('output')) {
          agentsIdx = i;
        }
        break;
      }
    }
  }

  if (agentsIdx !== -1) {
    const initialPrefix = baseParts.slice(agentsIdx + 1).join('/');
    scanInsideAgents(baseDir, initialPrefix);
  } else {
    walk(baseDir, '');
  }

  return found;
}

/**
 * Discovers initialized or matching agent workspaces in a stage or context directory.
 * @param {string} directory 
 * @param {string|null} [filterStatus='initialized'] 
 * @param {number} [limit] 
 * @returns {{ total_matching: number, returned_count: number, remaining_count: number, agents: Array<Record<string, unknown>> }}
 */
export function discoverAgents(directory, filterStatus = 'initialized', limit = undefined) {
  if (!directory || typeof directory !== 'string') {
    throw new TypeError('CRITICAL: Directory must be a non-empty string.');
  }
  if (!path.isAbsolute(directory)) {
    throw new Error(`CRITICAL: Directory must be an absolute path (received relative path: "${directory}"). Provide the full workspace path.`);
  }

  const resolvedDir = path.resolve(directory);
  if (!fs.existsSync(resolvedDir)) {
    throw new Error(`CRITICAL: Directory does not exist on disk: ${resolvedDir}`);
  }
  if (!fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`CRITICAL: Path is not a directory: ${resolvedDir}`);
  }

  if (filterStatus !== null && filterStatus !== undefined && typeof filterStatus !== 'string') {
    throw new TypeError('CRITICAL: filter_status must be a string or null.');
  }

  if (limit !== undefined && limit !== null) {
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
      throw new TypeError('CRITICAL: limit must be a non-negative integer.');
    }
  }

  let normalizedFilter = null;
  if (typeof filterStatus === 'string') {
    const trimmed = filterStatus.trim();
    if (trimmed !== '' && trimmed !== '*') {
      normalizedFilter = trimmed.replace(/\/+$/, '');
    }
  }

  const items = scanForAgents(resolvedDir);
  const matching = [];

  for (const item of items) {
    const chunk = readFrontmatterChunk(item.statusFile);
    const { frontmatter } = parseFrontmatter(chunk);
    if (frontmatter.type === 'orchestrator') {
      continue;
    }
    const status = typeof frontmatter.status === 'string' ? frontmatter.status : '';

    if (
      normalizedFilter !== null &&
      status !== normalizedFilter &&
      !status.startsWith(`${normalizedFilter}/`)
    ) {
      continue;
    }

    const conversationId = typeof frontmatter.conversation_id === 'string' && frontmatter.conversation_id.trim()
      ? frontmatter.conversation_id.trim()
      : null;

    matching.push({
      agent_id: item.agent_id,
      dir: item.dir,
      instructions_file: typeof frontmatter.instructions_file === 'string' ? frontmatter.instructions_file : null,
      inputs: Array.isArray(frontmatter.inputs) ? frontmatter.inputs.map(String) : [],
      outputs: Array.isArray(frontmatter.outputs) ? frontmatter.outputs.map(String) : [],
      conversation_id: conversationId,
      status
    });
  }

  matching.sort((a, b) => a.agent_id.localeCompare(b.agent_id));

  const totalMatching = matching.length;
  const returnedAgents = (limit !== undefined && limit !== null)
    ? matching.slice(0, limit)
    : matching;

  return {
    total_matching: totalMatching,
    returned_count: returnedAgents.length,
    remaining_count: totalMatching - returnedAgents.length,
    agents: returnedAgents
  };
}
