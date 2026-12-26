import fs from 'node:fs';
import path from 'node:path';
import { buildAdapters } from './adapter_builder.mjs';

export const CURSOR_MCP_SERVER_NAME = 'weavemx_weave';

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`CRITICAL: '${label}' must be a non-null plain object.`);
  }
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`CRITICAL: '${label}' must be a non-empty string.`);
  }
  return value.trim();
}

function isPathInsideDir(parentRealDir, candidateRealPath) {
  const rel = path.relative(parentRealDir, candidateRealPath);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function assertContainedInProject(candidatePath, absTargetDir, realTargetDir) {
  let lstat;
  try {
    lstat = fs.lstatSync(candidatePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return null;
    }
    throw err;
  }

  if (lstat.isSymbolicLink()) {
    let resolvedTarget;
    if (fs.existsSync(candidatePath)) {
      resolvedTarget = fs.realpathSync(candidatePath);
    } else {
      const parentDir = path.dirname(candidatePath);
      const realParent = fs.existsSync(parentDir) ? fs.realpathSync(parentDir) : realTargetDir;
      resolvedTarget = path.resolve(realParent, fs.readlinkSync(candidatePath));
    }
    if (!isPathInsideDir(realTargetDir, resolvedTarget)) {
      throw new Error(
        `CRITICAL: Symlink '${candidatePath}' escapes target project directory '${absTargetDir}'.`
      );
    }
  } else if (fs.existsSync(candidatePath)) {
    const realCandidate = fs.realpathSync(candidatePath);
    if (!isPathInsideDir(realTargetDir, realCandidate)) {
      throw new Error(
        `CRITICAL: Path '${candidatePath}' escapes target project directory '${absTargetDir}'.`
      );
    }
  }

  return lstat;
}

function writeFileAtomicSync(targetPath, content) {
  const parentDir = path.dirname(targetPath);
  fs.mkdirSync(parentDir, { recursive: true });
  const tmpPath = path.join(
    parentDir,
    `.${path.basename(targetPath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 10)}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Preserve original write/rename failure
    }
    throw err;
  }
}

/**
 * Normalizes a filesystem path to forward slashes for cross-platform JSON config portability.
 * @param {string} targetPath
 * @returns {string}
 */
export function normalizePosixPath(targetPath) {
  const trimmed = assertNonEmptyString(targetPath, 'targetPath');
  return path.resolve(trimmed).replace(/\\/g, '/');
}

/**
 * Constructs the `.cursor/mcp.json` server entry for `weavemx_weave`.
 * @param {string} serverScriptPath
 * @returns {{ command: string, args: string[] }}
 */
export function buildCursorMcpServerEntry(serverScriptPath) {
  const trimmed = assertNonEmptyString(serverScriptPath, 'serverScriptPath');
  return {
    command: 'node',
    args: [normalizePosixPath(trimmed)]
  };
}

/**
 * Non-destructively merges the `weavemx_weave` MCP server entry into an existing
 * `.cursor/mcp.json` object without clobbering sibling top-level keys or other MCP servers.
 *
 * @param {Record<string, any> | null | undefined} existingConfig
 * @param {string} serverScriptPath
 * @returns {Record<string, any>}
 */
export function mergeCursorMcpConfig(existingConfig, serverScriptPath) {
  const trimmedServerPath = assertNonEmptyString(serverScriptPath, 'serverScriptPath');

  let base = {};
  if (existingConfig !== undefined && existingConfig !== null) {
    assertPlainObject(existingConfig, 'existingConfig');
    base = { ...existingConfig };
  }

  let existingServers = {};
  if (base.mcpServers !== undefined) {
    assertPlainObject(base.mcpServers, 'mcpServers');
    existingServers = { ...base.mcpServers };
  }

  return {
    ...base,
    mcpServers: {
      ...existingServers,
      [CURSOR_MCP_SERVER_NAME]: buildCursorMcpServerEntry(trimmedServerPath)
    }
  };
}

/**
 * Installs the generated WeaveMX Cursor adapter (`.cursor/rules/*.mdc`, `.cursor/agents/*.md`)
 * and registers `weavemx_weave` in `<targetDir>/.cursor/mcp.json`.
 *
 * @param {{
 *   repoRoot: string,
 *   targetDir: string,
 *   serverScriptPath?: string,
 *   dryRun?: boolean
 * }} [options={}]
 * @returns {{
 *   harnessId: 'cursor',
 *   targetDir: string,
 *   dryRun: boolean,
 *   adapterFiles: string[],
 *   mcpJsonPath: string,
 *   mcpStatus: 'created' | 'updated' | 'unchanged',
 *   mcpServer: { command: string, args: string[] }
 * }}
 */
export function installCursorAdapter(options = {}) {
  assertPlainObject(options, 'options');
  const { repoRoot, targetDir, serverScriptPath, dryRun = false } = options;

  const trimmedRepoRoot = assertNonEmptyString(repoRoot, 'repoRoot');
  const trimmedTargetDir = assertNonEmptyString(targetDir, 'targetDir');

  const absRepoRoot = path.resolve(trimmedRepoRoot);
  const absTargetDir = path.resolve(trimmedTargetDir);

  if (!fs.existsSync(absTargetDir)) {
    throw new Error(`CRITICAL: Target project directory does not exist: '${absTargetDir}'.`);
  }
  if (!fs.statSync(absTargetDir).isDirectory()) {
    throw new Error(`CRITICAL: Target path is not a directory: '${absTargetDir}'.`);
  }

  const trimmedServerScript =
    serverScriptPath !== undefined && serverScriptPath !== null
      ? assertNonEmptyString(serverScriptPath, 'serverScriptPath')
      : path.join(absRepoRoot, 'src', 'mcp_server.mjs');
  const absServerScript = path.resolve(trimmedServerScript);

  if (!fs.existsSync(absServerScript)) {
    throw new Error(`CRITICAL: MCP server script does not exist: '${absServerScript}'.`);
  }
  if (!fs.statSync(absServerScript).isFile()) {
    throw new Error(`CRITICAL: MCP server script path is not a file: '${absServerScript}'.`);
  }

  const realTargetDir = fs.realpathSync(absTargetDir);
  const cursorDir = path.join(absTargetDir, '.cursor');
  const mcpJsonPath = path.join(cursorDir, 'mcp.json');

  const cursorLstat = assertContainedInProject(cursorDir, absTargetDir, realTargetDir);
  if (cursorLstat && fs.existsSync(cursorDir) && !fs.statSync(cursorDir).isDirectory()) {
    throw new Error(`CRITICAL: Existing '${cursorDir}' is not a directory.`);
  }

  const mcpLstat = assertContainedInProject(mcpJsonPath, absTargetDir, realTargetDir);
  let existingRaw = null;
  let existingObj = null;

  if (mcpLstat && fs.existsSync(mcpJsonPath)) {
    if (!fs.statSync(mcpJsonPath).isFile()) {
      throw new Error(`CRITICAL: Existing '${mcpJsonPath}' is not a file.`);
    }
    existingRaw = fs.readFileSync(mcpJsonPath, 'utf8');
    const strippedRaw = existingRaw.replace(/^\uFEFF/, '');
    try {
      existingObj = JSON.parse(strippedRaw);
    } catch (err) {
      throw new Error(
        `CRITICAL: Existing '${mcpJsonPath}' contains invalid JSON: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const mergedConfig = mergeCursorMcpConfig(existingObj, absServerScript);
  const nextRaw = `${JSON.stringify(mergedConfig, null, 2)}\n`;

  let mcpStatus;
  if (existingRaw === null) {
    mcpStatus = 'created';
  } else if (existingRaw.replace(/\r\n/g, '\n') === nextRaw) {
    mcpStatus = 'unchanged';
  } else {
    mcpStatus = 'updated';
  }

  const buildResult = buildAdapters({
    repoRoot: absRepoRoot,
    harnessId: 'cursor',
    outDir: absTargetDir,
    checkOnly: Boolean(dryRun),
    eol: '\n'
  });
  const cursorHarness = buildResult.harnesses[0];

  if (!dryRun && mcpStatus !== 'unchanged') {
    writeFileAtomicSync(mcpJsonPath, nextRaw);
  }

  return {
    harnessId: 'cursor',
    targetDir: absTargetDir,
    dryRun: Boolean(dryRun),
    adapterFiles: cursorHarness.files,
    mcpJsonPath,
    mcpStatus,
    mcpServer: mergedConfig.mcpServers[CURSOR_MCP_SERVER_NAME]
  };
}
