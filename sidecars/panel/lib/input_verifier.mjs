import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseInputEntry, inferLookupRoots, expandPathPattern, substitutePathVariables, isPathWithinRoot } from '../../../src/path_resolver.mjs';

export { isPathWithinRoot };

export const MAX_TEXT_OUTPUT_PREVIEW_BYTES = 256 * 1024;
export const MAX_INLINE_MEDIA_BYTES = 64 * 1024 * 1024;

/**
 * Checks existence and wildcard match count for an agent's declared inputs.
 * @param {string} agentDir - Working directory of the agent
 * @param {string[]} inputs - Array of input paths/patterns
 * @param {string} workspaceRoot - Pipeline workspace root
 * @param {string} showDir - Relative or absolute show/context dir
 * @returns {Array<{ raw: string, isWildcard: boolean, exists: boolean, count: number }>}
 */
export function checkAgentInputs(agentDir, inputs, workspaceRoot, showDir) {
  if (!agentDir || typeof agentDir !== 'string') {
    throw new TypeError('CRITICAL: agentDir must be a non-empty string');
  }
  if (!Array.isArray(inputs)) return [];

  const resolvedAgentDir = path.resolve(agentDir);
  const { contextDir, workspaceRoot: inferredRoot } = path.isAbsolute(agentDir)
    ? inferLookupRoots(resolvedAgentDir)
    : { contextDir: null, workspaceRoot: null };
  const effectiveWs = workspaceRoot ? path.resolve(workspaceRoot) : inferredRoot;
  const effectiveContext = (showDir && effectiveWs)
    ? (path.isAbsolute(showDir)
        ? path.resolve(showDir)
        : (fs.existsSync(path.join(effectiveWs, 'runs', showDir))
            ? path.join(effectiveWs, 'runs', showDir)
            : path.join(effectiveWs, 'output', showDir)))
    : contextDir;
  const allowedRoots = [effectiveWs, effectiveContext, resolvedAgentDir].filter(Boolean);
  const isAllowedInput = (candidatePath) => allowedRoots.some(root => isPathWithinRoot(candidatePath, root, false));

  return inputs.map(rawInput => {
    if (typeof rawInput !== 'string' || !rawInput.trim()) {
      return { raw: String(rawInput ?? ''), isWildcard: false, exists: false, count: 0 };
    }
    try {
      const { rawPath } = parseInputEntry(rawInput);
      const substitutedPath = substitutePathVariables(rawPath, {
        agentDir: resolvedAgentDir,
        contextDir: effectiveContext,
        workspaceRoot: effectiveWs
      });
      const isWildcard = substitutedPath.includes('*');
      const matches = expandPathPattern(resolvedAgentDir, substitutedPath).filter((m) => {
        if (!isAllowedInput(m)) return false;
        try {
          return fs.existsSync(m);
        } catch {
          return false;
        }
      });
      const matchCount = matches.length;

      return {
        raw: rawInput,
        isWildcard,
        exists: matchCount > 0,
        count: matchCount
      };
    } catch {
      return {
        raw: rawInput,
        isWildcard: rawInput.includes('*'),
        exists: false,
        count: 0
      };
    }
  });
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg']);
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac']);
const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.avi', '.mkv']);
const BINARY_EXTS = new Set([
  '.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg',
  '.mp4', '.mov', '.webm', '.avi', '.mkv', '.zip', '.tar', '.gz', '.pdf'
]);

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska'
};

/**
 * Classifies a file path into 'image', 'audio', 'video', or null.
 * @param {string} filePath
 * @returns {'image' | 'audio' | 'video' | null}
 */
export function getMediaType(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TypeError('CRITICAL: filePath must be a non-empty string');
  }
  const ext = path.extname(filePath.trim()).toLowerCase();
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return null;
}

/**
 * Returns the MIME type for a supported media file path, or null if unsupported.
 * @param {string} filePath
 * @returns {string | null}
 */
export function getMediaMimeType(filePath) {
  if (!filePath || typeof filePath !== 'string') {
    throw new TypeError('CRITICAL: filePath must be a non-empty string');
  }
  const ext = path.extname(filePath.trim()).toLowerCase();
  return MIME_BY_EXT[ext] || null;
}

/**
 * Resolves a media file request strictly inside workspaceRoot (and optional contextDir under workspaceRoot).
 * Throws an Error with `code = 'FORBIDDEN_PATH'` if rawPath attempts to escape workspaceRoot.
 * @param {string} rawPath
 * @param {string} workspaceRoot
 * @param {string | null} [contextDir=null]
 * @returns {string | null}
 */
export function resolveSafeMediaPath(rawPath, workspaceRoot, contextDir = null) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new TypeError('CRITICAL: rawPath must be a non-empty string');
  }
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    throw new TypeError('CRITICAL: workspaceRoot must be a non-empty string');
  }

  const trimmed = rawPath.trim();
  const wsResolved = path.resolve(workspaceRoot);
  const safeContextDir = (typeof contextDir === 'string' && contextDir.trim() && isPathWithinRoot(contextDir, wsResolved))
    ? path.resolve(contextDir)
    : null;

  const rejectForbidden = () => {
    const err = new Error(`CRITICAL: Media path '${trimmed}' resolves outside workspace boundary.`);
    err.code = 'FORBIDDEN_PATH';
    throw err;
  };

  const isLexicallyWithinWs = (candPath) => {
    const normWs = process.platform === 'win32' ? wsResolved.toLowerCase() : wsResolved;
    const normCand = process.platform === 'win32' ? path.resolve(candPath).toLowerCase() : path.resolve(candPath);
    const rel = path.relative(normWs, normCand);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  if (path.isAbsolute(trimmed)) {
    if (!isPathWithinRoot(trimmed, wsResolved, false)) {
      rejectForbidden();
    }
    const resolvedAbs = path.resolve(trimmed);
    return (fs.existsSync(resolvedAbs) && fs.statSync(resolvedAbs).isFile()) ? resolvedAbs : null;
  }

  const primaryAnchor = safeContextDir || wsResolved;
  if (!isPathWithinRoot(path.resolve(primaryAnchor, trimmed), wsResolved, false)) {
    rejectForbidden();
  }

  const candidateBases = [safeContextDir, wsResolved].filter(Boolean);
  for (const base of candidateBases) {
    const cand = path.resolve(base, trimmed);
    if (!isPathWithinRoot(cand, wsResolved, false)) {
      if (isLexicallyWithinWs(cand)) {
        rejectForbidden();
      }
      continue;
    }
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      return cand;
    }
  }

  if (safeContextDir && fs.existsSync(safeContextDir)) {
    const findInDir = (dir, depth = 0) => {
      if (depth > 5) return null;
      const direct = path.resolve(dir, trimmed);
      if (isPathWithinRoot(direct, wsResolved, false)) {
        if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
      } else if (isLexicallyWithinWs(direct)) {
        rejectForbidden();
      }
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return null;
      }
      for (const ent of entries) {
        if (ent.isDirectory()) {
          const subDir = path.join(dir, ent.name);
          if (!isPathWithinRoot(subDir, wsResolved, false)) continue;
          const found = findInDir(subDir, depth + 1);
          if (found) return found;
        }
      }
      return null;
    };
    return findInDir(safeContextDir);
  }

  return null;
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readSingleOutputFile(filePath, displayName) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return null;
    const ext = path.extname(filePath).toLowerCase();
    if (BINARY_EXTS.has(ext)) {
      return `[Media/Binary file: ${displayName} • ${formatFileSize(stat.size)}]`;
    }
    if (stat.size <= MAX_TEXT_OUTPUT_PREVIEW_BYTES) {
      return fs.readFileSync(filePath, 'utf-8');
    }
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(MAX_TEXT_OUTPUT_PREVIEW_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, MAX_TEXT_OUTPUT_PREVIEW_BYTES, 0);
      const decoder = new StringDecoder('utf8');
      const preview = decoder.write(buf.subarray(0, bytesRead));
      return `${preview}\n\n[Truncated output preview (${formatFileSize(bytesRead)} of ${formatFileSize(stat.size)})]`;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Asynchronously reads a bounded slice (or full small payload) of a verified media file with HTTP Range support,
 * avoiding synchronous event-loop stalls and >2 GiB ERR_FS_FILE_TOO_LARGE crashes.
 * @param {string} resolvedPath
 * @param {string | null | undefined} [rangeHeader]
 * @param {number} [maxChunkBytes=MAX_INLINE_MEDIA_BYTES]
 * @returns {Promise<{ status: number, buffer: Buffer, headers: Record<string, string> }>}
 */
export async function readMediaSlice(resolvedPath, rangeHeader = null, maxChunkBytes = MAX_INLINE_MEDIA_BYTES) {
  const stat = await fs.promises.stat(resolvedPath);
  const totalSize = stat.size;
  const baseHeaders = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:"
  };

  if (typeof rangeHeader === 'string' && rangeHeader.trim().toLowerCase().startsWith('bytes=')) {
    const spec = rangeHeader.trim().slice(6).split(',')[0].trim();
    const m = spec.match(/^(\d*)-(\d*)$/);
    if (!m || (m[1] === '' && m[2] === '') || totalSize === 0) {
      return {
        status: 416,
        buffer: Buffer.alloc(0),
        headers: { ...baseHeaders, 'Content-Range': `bytes */${totalSize}`, 'Content-Length': '0' }
      };
    }
    let start = 0;
    let end = totalSize - 1;
    if (m[1] === '') {
      const suffixLen = Number(m[2]);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        return {
          status: 416,
          buffer: Buffer.alloc(0),
          headers: { ...baseHeaders, 'Content-Range': `bytes */${totalSize}`, 'Content-Length': '0' }
        };
      }
      start = Math.max(0, totalSize - suffixLen);
    } else {
      start = Number(m[1]);
      end = m[2] !== '' ? Math.min(totalSize - 1, Number(m[2])) : Math.min(totalSize - 1, start + maxChunkBytes - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
      return {
        status: 416,
        buffer: Buffer.alloc(0),
        headers: { ...baseHeaders, 'Content-Range': `bytes */${totalSize}`, 'Content-Length': '0' }
      };
    }
    const cappedEnd = Math.min(end, start + maxChunkBytes - 1);
    const sliceLen = cappedEnd - start + 1;
    const fh = await fs.promises.open(resolvedPath, 'r');
    try {
      const buf = Buffer.alloc(sliceLen);
      const { bytesRead } = await fh.read(buf, 0, sliceLen, start);
      const outBuf = bytesRead === sliceLen ? buf : buf.subarray(0, bytesRead);
      return {
        status: 206,
        buffer: outBuf,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${start}-${start + outBuf.length - 1}/${totalSize}`,
          'Content-Length': String(outBuf.length)
        }
      };
    } finally {
      await fh.close();
    }
  }

  if (totalSize > maxChunkBytes) {
    const fh = await fs.promises.open(resolvedPath, 'r');
    try {
      const buf = Buffer.alloc(maxChunkBytes);
      const { bytesRead } = await fh.read(buf, 0, maxChunkBytes, 0);
      const outBuf = bytesRead === maxChunkBytes ? buf : buf.subarray(0, bytesRead);
      return {
        status: 206,
        buffer: outBuf,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes 0-${outBuf.length - 1}/${totalSize}`,
          'Content-Length': String(outBuf.length)
        }
      };
    } finally {
      await fh.close();
    }
  }

  const buffer = await fs.promises.readFile(resolvedPath);
  return {
    status: 200,
    buffer,
    headers: {
      ...baseHeaders,
      'Content-Length': String(buffer.length)
    }
  };
}

/**
 * Resolves an agent's outputs (single string, array of strings, or wildcards) and loads their contents.
 * @param {string} dir
 * @param {unknown} rawOutputs
 * @param {string} workspaceRoot
 * @param {string} showDir
 * @param {string | null} stageName
 * @returns {{ deliverableContent: string | null, outputItems: Array<{ name: string, content: string | null, exists: boolean, mediaType: 'image' | 'audio' | 'video' | null, filePath: string | null }> }}
 */
export function resolveAgentOutputs(dir, rawOutputs, workspaceRoot, showDir, stageName) {
  if (!dir || typeof dir !== 'string') {
    throw new TypeError('CRITICAL: dir must be a non-empty string');
  }
  const patterns = Array.isArray(rawOutputs)
    ? rawOutputs.map(s => String(s).trim()).filter(s => s && s !== 'null' && s !== 'None')
    : (typeof rawOutputs === 'string' && rawOutputs.trim() && rawOutputs !== 'null' && rawOutputs !== 'None' ? [rawOutputs.trim()] : []);

  if (patterns.length === 0) {
    return { deliverableContent: null, outputItems: [] };
  }

  const resolvedAgentDir = path.resolve(dir);
  const inferredRoots = path.isAbsolute(dir)
    ? inferLookupRoots(resolvedAgentDir)
    : { contextDir: null, workspaceRoot: null };
  const effectiveWs = workspaceRoot ? path.resolve(workspaceRoot) : inferredRoots.workspaceRoot;

  let showFullPath = inferredRoots.contextDir;
  if (showDir && effectiveWs) {
    if (path.isAbsolute(showDir) && fs.existsSync(showDir)) {
      showFullPath = path.resolve(showDir);
    } else if (fs.existsSync(path.join(effectiveWs, 'runs', showDir))) {
      showFullPath = path.join(effectiveWs, 'runs', showDir);
    } else if (fs.existsSync(path.join(effectiveWs, 'output', showDir))) {
      showFullPath = path.join(effectiveWs, 'output', showDir);
    } else if (!inferredRoots.contextDir) {
      showFullPath = path.join(effectiveWs, 'output', showDir);
    }
  }

  const subRoots = {
    agentDir: resolvedAgentDir,
    contextDir: showFullPath || inferredRoots.contextDir,
    workspaceRoot: effectiveWs || inferredRoots.workspaceRoot
  };
  const trySubstitute = (rawStr) => {
    try {
      return substitutePathVariables(rawStr, subRoots);
    } catch {
      return rawStr;
    }
  };

  const allowedRoots = [effectiveWs, showFullPath, inferredRoots.contextDir, resolvedAgentDir].filter(Boolean);
  const isAllowedOutput = (candidatePath) => allowedRoots.some(root => isPathWithinRoot(candidatePath, root, false));

  const candidateRoots = [
    resolvedAgentDir,
    (stageName && showFullPath) ? path.join(showFullPath, stageName) : null,
    showFullPath
  ].filter(Boolean);

  const outputItems = [];
  for (const rawPat of patterns) {
    const parsedOut = parseInputEntry(rawPat);
    const displayLabel = parsedOut.name || path.basename(parsedOut.rawPath) || parsedOut.rawPath;
    const rawPrimary = parsedOut.name || parsedOut.rawPath;
    const subPrimary = trySubstitute(rawPrimary);
    const subFallback = parsedOut.name !== null ? trySubstitute(parsedOut.rawPath) : null;

    if (subPrimary.includes('*') || (subFallback && subFallback.includes('*'))) {
      let matchedFiles = [];
      let matchedRoot = resolvedAgentDir;
      const wildcardCandidates = [subPrimary, subFallback].filter((p) => p && p.includes('*'));
      for (const globPat of wildcardCandidates) {
        for (const root of candidateRoots) {
          const matches = expandPathPattern(root, globPat).filter(f => {
            if (!isAllowedOutput(f) || path.basename(f).toLowerCase() === 'weave.md') return false;
            try { return fs.statSync(f).isFile(); } catch { return false; }
          });
          if (matches.length > 0) {
            matchedFiles = matches;
            matchedRoot = path.isAbsolute(globPat) ? (showFullPath || resolvedAgentDir) : root;
            break;
          }
        }
        if (matchedFiles.length > 0) break;
      }
      if (matchedFiles.length > 0) {
        for (const fPath of matchedFiles) {
          const relName = isPathWithinRoot(fPath, matchedRoot, false)
            ? path.relative(matchedRoot, fPath).replace(/\\/g, '/')
            : path.basename(fPath);
          const content = readSingleOutputFile(fPath, relName);
          const exists = content !== null;
          let mtimeMs = null;
          if (exists) {
            try { mtimeMs = fs.statSync(fPath).mtimeMs; } catch { mtimeMs = null; }
          }
          outputItems.push({
            name: relName,
            content,
            exists,
            mediaType: getMediaType(relName),
            filePath: exists ? fPath.replace(/\\/g, '/') : null,
            mtimeMs
          });
        }
      } else {
        outputItems.push({ name: rawPrimary, content: null, exists: false, mediaType: getMediaType(rawPrimary), filePath: null, mtimeMs: null });
      }
    } else {
      let foundContent = null;
      let foundPath = null;
      let foundMtimeMs = null;
      const probePatterns = [subPrimary];
      if (subFallback) {
        const isDirTarget = subFallback.endsWith('/') || subFallback.endsWith('\\');
        probePatterns.push(isDirTarget ? path.join(subFallback, path.basename(subPrimary)) : subFallback);
      }
      const itemName = parsedOut.name !== null ? parsedOut.name : (rawPrimary.includes('${') || rawPrimary.includes('$') ? displayLabel : rawPrimary);

      for (const probePat of probePatterns) {
        for (const root of candidateRoots) {
          const cand = path.isAbsolute(probePat) ? path.resolve(probePat) : path.resolve(root, probePat);
          if (!isAllowedOutput(cand) || path.basename(cand).toLowerCase() === 'weave.md') continue;
          if (fs.existsSync(cand)) {
            foundContent = readSingleOutputFile(cand, itemName);
            if (foundContent !== null) {
              foundPath = cand.replace(/\\/g, '/');
              try { foundMtimeMs = fs.statSync(cand).mtimeMs; } catch { foundMtimeMs = null; }
              break;
            }
          }
        }
        if (foundContent !== null) break;
      }
      const mediaProbe = foundPath || subFallback || subPrimary;
      outputItems.push({
        name: itemName,
        content: foundContent,
        exists: foundContent !== null,
        mediaType: getMediaType(mediaProbe),
        filePath: foundPath,
        mtimeMs: foundMtimeMs
      });
    }
  }

  if (outputItems.length === 1) {
    return {
      deliverableContent: outputItems[0].exists ? outputItems[0].content : null,
      outputItems
    };
  }

  const anyExists = outputItems.some(it => it.exists);
  if (!anyExists) {
    return { deliverableContent: null, outputItems };
  }

  const combined = outputItems.map(it => {
    const body = (it.exists && it.content.trim() !== '')
      ? it.content
      : (it.exists ? 'Output file is empty.' : `Output (${it.name}) has not been generated yet.`);
    return `── 📄 ${it.name} ──\n${body}`;
  }).join('\n\n');

  return { deliverableContent: combined, outputItems };
}
