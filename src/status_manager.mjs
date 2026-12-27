import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { parseFrontmatter, serializeStatus, ALLOWED_FRONTMATTER_KEYS } from './frontmatter.mjs';
import { discoverAgents, scanForAgents, readFrontmatterChunk } from './agent_discovery.mjs';
import { parseWeaveStatus, STAGE_DIR_REGEX, LIFECYCLE_STATES, PROVISIONED_STATES } from './status_grammar.mjs';
import {
  parseInputEntry,
  inferLookupRoots,
  isPathWithinRoot,
  expandPathPattern,
  substitutePathVariables,
  resolveInputEntry,
  normalizeOutputs,
  mergeOutputDeclarations,
  verifyOutputFiles,
  mirrorOutputFiles
} from './path_resolver.mjs';

export {
  parseFrontmatter,
  serializeStatus,
  ALLOWED_FRONTMATTER_KEYS,
  discoverAgents,
  parseInputEntry,
  inferLookupRoots,
  isPathWithinRoot,
  expandPathPattern,
  substitutePathVariables,
  resolveInputEntry,
  mergeOutputDeclarations,
  mirrorOutputFiles,
  parseWeaveStatus,
  STAGE_DIR_REGEX,
  LIFECYCLE_STATES,
  PROVISIONED_STATES
};

const VALID_NODE_TYPES = ['agent', 'orchestrator'];

/**
 * Lists stage directory names (`stageNN_<slug>`) directly inside a run directory.
 * @param {string} runDir
 * @returns {string[]}
 */
function listStageDirs(runDir) {
  if (!fs.existsSync(runDir)) return [];
  return fs.readdirSync(runDir, { withFileTypes: true })
    .filter(d => d.isDirectory() && STAGE_DIR_REGEX.test(d.name))
    .map(d => d.name)
    .sort();
}

/**
 * Validates a status string against the target weave.md node type and pipeline layout.
 * - agent: no stage prefix allowed.
 * - orchestrator (staged run, i.e. `stageNN_*` dirs exist): stage prefix required and must name an existing stage dir.
 * - orchestrator (stageless run): stage prefix not allowed.
 * - orchestrator (any): legacy `<state>/<stage>` order is rejected.
 * @param {string} resolvedDir
 * @param {'agent'|'orchestrator'} nodeType
 * @param {string} status
 * @returns {import('./status_grammar.mjs').ParsedWeaveStatus}
 */
export function assertStatusMatchesTarget(resolvedDir, nodeType, status) {
  if (typeof resolvedDir !== 'string' || !resolvedDir.trim()) {
    throw new TypeError('CRITICAL: resolvedDir must be a non-empty string.');
  }
  if (!VALID_NODE_TYPES.includes(nodeType)) {
    throw new TypeError(`CRITICAL: nodeType must be one of: ${VALID_NODE_TYPES.join(', ')}.`);
  }
  const parsed = parseWeaveStatus(status);

  if (nodeType === 'agent') {
    if (parsed.stage) {
      throw new Error(`CRITICAL: Agent weave.md status '${status}' must not carry a stage prefix. Use '<state>[/<detail>]' (e.g. 'in_progress/01_research').`);
    }
    return parsed;
  }

  if (parsed.detail && STAGE_DIR_REGEX.test(parsed.detail.split('/')[0])) {
    throw new Error(`CRITICAL: Orchestrator status '${status}' uses the legacy '<state>/<stage>' order. Use '<stage>/<state>[/<detail>]' (e.g. '${parsed.detail.split('/')[0]}/${parsed.state}').`);
  }

  const stageDirs = listStageDirs(resolvedDir);
  if (stageDirs.length > 0) {
    if (!parsed.stage) {
      throw new Error(`CRITICAL: Staged orchestrator status '${status}' must use '<stage>/<state>[/<detail>]' with <stage> one of: ${stageDirs.join(', ')}. If you are a subagent, pass your own assigned working directory instead of the run directory.`);
    }
    if (!stageDirs.includes(parsed.stage)) {
      throw new Error(`CRITICAL: Unknown stage '${parsed.stage}' in orchestrator status '${status}'. Existing stage directories: ${stageDirs.join(', ')}.`);
    }
  } else if (parsed.stage) {
    throw new Error(`CRITICAL: Stageless orchestrator status '${status}' must not carry a stage prefix (no stageNN_* directories exist in ${resolvedDir}).`);
  }
  return parsed;
}

/**
 * Validates and normalizes an optional inputs array.
 * @param {unknown} inputs 
 * @returns {string[] | null}
 */
function validateInputsArray(inputs) {
  if (inputs === null || inputs === undefined) return null;
  if (!Array.isArray(inputs)) {
    throw new TypeError('CRITICAL: inputs must be an array of non-empty file path strings.');
  }
  const normalized = [];
  for (const item of inputs) {
    if (typeof item !== 'string' || !item.trim()) {
      throw new TypeError('CRITICAL: Each entry in inputs must be a non-empty string.');
    }
    const trimmed = item.trim();
    if (/[\r\n]/.test(trimmed)) {
      throw new TypeError('CRITICAL: Input path entries must not contain newlines.');
    }
    normalized.push(trimmed);
  }
  return normalized;
}

/**
 * Validates and normalizes a worker or stage subagent conversation_id string.
 * @param {unknown} conversationId
 * @returns {string}
 */
export function validateConversationId(conversationId) {
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    throw new TypeError('CRITICAL: conversation_id must be a non-empty string.');
  }
  const trimmed = conversationId.trim();
  if (/[\r\n"]/.test(trimmed)) {
    throw new TypeError('CRITICAL: conversation_id must not contain newlines or double quotes.');
  }
  return trimmed;
}

/**
 * Throws a CRITICAL error if statusPath is a symbolic link (including broken/dangling symlinks).
 * @param {string} statusPath
 */
function assertNotSymlinkStatusFile(statusPath) {
  if (fs.lstatSync(statusPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`CRITICAL: Refusing to access symlinked weave.md: ${statusPath}`);
  }
}

/**
 * Atomically writes serialized weave.md content via a sibling temporary file and rename,
 * refusing to overwrite symlinked status files and preventing partial/empty O_TRUNC reads.
 * @param {string} statusPath
 * @param {string} content
 */
export function writeStatusFileAtomic(statusPath, content) {
  if (typeof statusPath !== 'string' || !statusPath.trim()) {
    throw new TypeError('CRITICAL: statusPath must be a non-empty string.');
  }
  if (typeof content !== 'string') {
    throw new TypeError('CRITICAL: content must be a string.');
  }
  assertNotSymlinkStatusFile(statusPath);
  const dir = path.dirname(statusPath);
  const tmpPath = path.join(
    dir,
    `.weave.md.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  );
  try {
    fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', flag: 'wx' });
    assertNotSymlinkStatusFile(statusPath);
    fs.renameSync(tmpPath, statusPath);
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

/**
 * Initializes a new weave.md in target directory, or resets an existing agent workspace when `reset: true`.
 * @param {string} targetDir
 * @param {string | Record<string, unknown>} [type='agent']
 * @param {string} [initialStatus='not_started']
 * @param {string | null} [instructionsFile=null]
 * @param {string[] | null} [inputs=null]
 * @param {string | string[] | null} [outputs=null]
 * @param {string} [conversationId=undefined]
 * @param {boolean} [reset=false]
 * @returns {{ success: boolean, message: string, path: string }}
 */
export function weaveInit(targetDir, type = undefined, initialStatus = undefined, instructionsFile = undefined, inputs = undefined, outputs = undefined, conversationId = undefined, reset = undefined) {
  if (!targetDir || typeof targetDir !== 'string') {
    throw new TypeError('CRITICAL: Target directory must be a non-empty string.');
  }
  if (!path.isAbsolute(targetDir)) {
    throw new Error(`CRITICAL: Target directory must be an absolute path (received relative path: "${targetDir}"). Provide the full workspace path.`);
  }

  let hasExplicitType = false;
  let hasExplicitStatus = false;
  let hasExplicitInstructions = false;
  let hasExplicitInputs = false;
  let hasExplicitOutputs = false;
  let hasExplicitConversationId = false;

  let explicitType = undefined;
  let explicitStatus = undefined;
  let explicitInstructions = undefined;
  let explicitInputs = undefined;
  let explicitOutputs = undefined;
  let explicitConversationId = undefined;
  let resolvedReset = false;

  if (typeof type === 'object' && type !== null) {
    if (Array.isArray(type)) {
      throw new TypeError('CRITICAL: Type must be either "agent" or "orchestrator".');
    }
    if (type.type !== undefined) {
      hasExplicitType = true;
      explicitType = type.type;
    }
    if (type.status !== undefined) {
      hasExplicitStatus = true;
      explicitStatus = type.status;
    }
    if (type.instructions_file !== undefined || type.instructionsFile !== undefined) {
      hasExplicitInstructions = true;
      explicitInstructions = type.instructions_file !== undefined ? type.instructions_file : type.instructionsFile;
    }
    if (type.inputs !== undefined) {
      hasExplicitInputs = true;
      explicitInputs = type.inputs;
    }
    if (type.outputs !== undefined) {
      hasExplicitOutputs = true;
      explicitOutputs = type.outputs;
    }
    if (type.conversation_id !== undefined || type.conversationId !== undefined) {
      hasExplicitConversationId = true;
      explicitConversationId = type.conversation_id !== undefined ? type.conversation_id : type.conversationId;
    }
    if (type.reset !== undefined) {
      resolvedReset = type.reset;
    }
  } else {
    if (type !== undefined) {
      hasExplicitType = true;
      explicitType = type;
    }
    if (initialStatus !== undefined) {
      hasExplicitStatus = true;
      explicitStatus = initialStatus;
    }
    if (instructionsFile !== undefined) {
      hasExplicitInstructions = true;
      explicitInstructions = instructionsFile;
    }
    if (inputs !== undefined) {
      hasExplicitInputs = true;
      explicitInputs = inputs;
    }
    if (outputs !== undefined) {
      hasExplicitOutputs = true;
      explicitOutputs = outputs;
    }
    if (conversationId !== undefined) {
      hasExplicitConversationId = true;
      explicitConversationId = conversationId;
    }
    if (reset !== undefined) {
      resolvedReset = reset;
    }
  }

  if (typeof resolvedReset !== 'boolean') {
    throw new TypeError('CRITICAL: reset must be a boolean.');
  }

  const resolvedDir = path.resolve(targetDir);
  if (fs.existsSync(resolvedDir) && !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`CRITICAL: Target path exists and is not a directory: ${resolvedDir}`);
  }
  const statusPath = path.join(resolvedDir, 'weave.md');

  let snapType = 'agent';
  let snapInstructions = null;
  let snapInputs = null;
  let snapOutputs = null;

  if (resolvedReset) {
    const cleanRawTarget = targetDir.replace(/[\\/]+$/, '') || targetDir;
    const osTmpRoot = path.resolve(os.tmpdir());
    let ancestorCur = cleanRawTarget;
    while (ancestorCur && ancestorCur !== path.dirname(ancestorCur) && path.resolve(ancestorCur) !== osTmpRoot) {
      if (fs.existsSync(ancestorCur) && fs.lstatSync(ancestorCur).isSymbolicLink()) {
        throw new Error(`CRITICAL: Refusing to reset symlinked directory: ${resolvedDir}`);
      }
      ancestorCur = path.dirname(ancestorCur);
    }
    assertNotSymlinkStatusFile(statusPath);
    if (!fs.existsSync(statusPath) || !fs.statSync(statusPath).isFile()) {
      throw new Error(`CRITICAL: Refusing to reset directory without existing weave.md: ${resolvedDir}`);
    }
    if (fs.lstatSync(resolvedDir).isSymbolicLink()) {
      throw new Error(`CRITICAL: Refusing to reset symlinked directory: ${resolvedDir}`);
    }
    if (resolvedDir === path.parse(resolvedDir).root || fs.existsSync(path.join(resolvedDir, '.git'))) {
      throw new Error(`CRITICAL: Refusing to reset repository or filesystem root directory: ${resolvedDir}`);
    }
    const existingContent = fs.readFileSync(statusPath, 'utf-8');
    const { frontmatter: existingFm } = parseFrontmatter(existingContent);

    if (existingFm.type === 'orchestrator' || (hasExplicitType && explicitType === 'orchestrator')) {
      throw new Error(`CRITICAL: Refusing to reset orchestrator weave.md in ${resolvedDir}; reset: true is restricted to agent workspaces.`);
    }
    if (
      typeof existingFm.status !== 'string' ||
      !existingFm.status.trim() ||
      (existingFm.type !== undefined && existingFm.type !== 'agent')
    ) {
      throw new Error(`CRITICAL: Refusing to reset non-agent weave.md in ${resolvedDir}; existing weave.md must be a valid WeaveMX agent manifest.`);
    }

    // Refuse reset if directory contains stage subtrees, an agents/ container, or nested .git / child weave.md files
    const hasProtectedSubtree = (dirToScan, isRoot = false) => {
      const entries = fs.readdirSync(dirToScan, { withFileTypes: true });
      for (const ent of entries) {
        if (ent.name === '.git') return true;
        if (!isRoot && ent.name.toLowerCase() === 'weave.md') return true;
        if (isRoot && (ent.name === 'agents' || STAGE_DIR_REGEX.test(ent.name)) && ent.isDirectory()) {
          return true;
        }
        if (ent.isDirectory()) {
          if (hasProtectedSubtree(path.join(dirToScan, ent.name), false)) return true;
        }
      }
      return false;
    };
    if (hasProtectedSubtree(resolvedDir, true)) {
      throw new Error(`CRITICAL: Refusing to reset non-leaf or repository-containing directory: ${resolvedDir}`);
    }

    if (existingFm.type === 'agent') {
      snapType = 'agent';
    }
    if (existingFm.instructions_file !== undefined && existingFm.instructions_file !== null) {
      snapInstructions = String(existingFm.instructions_file);
    }
    if (Array.isArray(existingFm.inputs)) {
      snapInputs = existingFm.inputs.map(String);
    }
    const rawExistingOutputs = existingFm.outputs !== undefined ? existingFm.outputs : existingFm.deliverable;
    if (Array.isArray(rawExistingOutputs)) {
      snapOutputs = rawExistingOutputs.map(String);
    } else if (rawExistingOutputs !== undefined && rawExistingOutputs !== null && String(rawExistingOutputs).trim()) {
      snapOutputs = [String(rawExistingOutputs)];
    }
  }

  const resolvedType = hasExplicitType ? explicitType : snapType;
  const resolvedStatus = hasExplicitStatus ? explicitStatus : (resolvedReset ? 'initialized' : 'not_started');
  const resolvedInstructions = hasExplicitInstructions ? explicitInstructions : snapInstructions;
  const resolvedInputs = hasExplicitInputs ? explicitInputs : snapInputs;
  const resolvedOutputs = hasExplicitOutputs ? explicitOutputs : snapOutputs;
  const resolvedConversationId = hasExplicitConversationId ? explicitConversationId : undefined;

  const validTypes = ['agent', 'orchestrator'];
  if (!validTypes.includes(resolvedType)) {
    throw new TypeError('CRITICAL: Type must be either "agent" or "orchestrator".');
  }
  if (typeof resolvedStatus !== 'string' || !resolvedStatus) {
    throw new TypeError('CRITICAL: Initial status must be a non-empty string.');
  }
  if (/[\r\n]/.test(resolvedStatus)) {
    throw new TypeError('CRITICAL: Initial status must not contain newlines.');
  }
  let normalizedInstructions = null;
  if (resolvedInstructions !== null && resolvedInstructions !== undefined) {
    if (typeof resolvedInstructions !== 'string' || !resolvedInstructions.trim()) {
      throw new TypeError('CRITICAL: instructions_file must be a non-empty string.');
    }
    normalizedInstructions = resolvedInstructions.trim();
    if (/[\r\n]/.test(normalizedInstructions)) {
      throw new TypeError('CRITICAL: instructions_file must not contain newlines.');
    }
  }
  const validatedInputs = validateInputsArray(resolvedInputs);
  const validatedOutputs = normalizeOutputs(resolvedOutputs);
  const validatedConversationId = resolvedConversationId !== undefined
    ? validateConversationId(resolvedConversationId)
    : null;

  if (resolvedType === 'orchestrator') {
    assertStatusMatchesTarget(resolvedDir, 'orchestrator', resolvedStatus);
  } else if (resolvedStatus !== 'initialized') {
    assertStatusMatchesTarget(resolvedDir, 'agent', resolvedStatus);
  }

  if (resolvedReset) {
    fs.rmSync(resolvedDir, { recursive: true, force: true });
    fs.mkdirSync(resolvedDir, { recursive: true });
  } else {
    assertNotSymlinkStatusFile(statusPath);
    if (!fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
  }

  const now = new Date().toISOString();

  const frontmatter = {
    type: resolvedType,
    status: resolvedStatus,
    ...(normalizedInstructions ? { instructions_file: normalizedInstructions } : {}),
    ...(validatedInputs !== null ? { inputs: validatedInputs } : {}),
    outputs: validatedOutputs !== null ? validatedOutputs : [],
    ...(validatedConversationId !== null ? { conversation_id: validatedConversationId } : {}),
    updated_at: now
  };

  const agentName = path.basename(resolvedDir);
  const initialBody = resolvedType === 'orchestrator'
    ? `# Pipeline Status\n\n- ${now}: \`${resolvedStatus}\` - Pipeline execution ${resolvedReset ? 'reset' : 'initialized'}\n`
    : `# ${agentName} Status\n\n- ${now}: \`${resolvedStatus}\` - ${resolvedReset ? 'Reset and initialized status' : 'Initialized status'}\n`;

  writeStatusFileAtomic(statusPath, serializeStatus(frontmatter, initialBody));

  return {
    success: true,
    message: resolvedReset
      ? `WEAVE_INIT_OK: Reset and initialized ${resolvedType} weave at ${statusPath}`
      : `WEAVE_INIT_OK: Initialized ${resolvedType} weave at ${statusPath}`,
    path: statusPath
  };
}

/**
 * Updates weave.md in target directory with new status, optional progress note, optional outputs,
 * and/or optional persisted `conversation_id`.
 * Status grammar: `[<stage>/]<state>[/<detail>]` (see status_grammar.mjs).
 * Writes to a `type: orchestrator` weave.md require `options.type === 'orchestrator'`.
 * When `status` is `null` or `undefined` and `options.conversationId` is supplied, persists
 * `conversation_id` without modifying the existing `status`.
 * @param {string} targetDir
 * @param {string | null | undefined} status
 * @param {string | null} [progress=null]
 * @param {string | string[] | null} [outputs=null]
 * @param {{ type?: 'agent' | 'orchestrator', mirrorTo?: string, conversationId?: string, conversation_id?: string }} [options={}]
 * @returns {{ success: boolean, message: string, status: string, conversation_id?: string, mirrored_files?: string[] }}
 */
export function weaveUpdate(targetDir, status, progress = null, outputs = null, options = {}) {
  if (!targetDir || typeof targetDir !== 'string') {
    throw new TypeError('CRITICAL: Target directory must be a non-empty string.');
  }
  if (!path.isAbsolute(targetDir)) {
    throw new Error(`CRITICAL: Target directory must be an absolute path (received relative path: "${targetDir}"). Provide the full workspace path.`);
  }
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('CRITICAL: options must be a plain object.');
  }
  if (options.type !== undefined && !VALID_NODE_TYPES.includes(options.type)) {
    throw new TypeError(`CRITICAL: options.type must be one of: ${VALID_NODE_TYPES.join(', ')}.`);
  }
  if (options.mirrorTo !== undefined) {
    if (typeof options.mirrorTo !== 'string' || !options.mirrorTo.trim()) {
      throw new TypeError('CRITICAL: mirror_to must be a non-empty string.');
    }
    if (!path.isAbsolute(options.mirrorTo.trim())) {
      throw new Error(`CRITICAL: mirror_to must be an absolute path (received relative path: "${options.mirrorTo.trim()}"). Provide the full destination path.`);
    }
  }

  const rawConversationId = options.conversationId !== undefined
    ? options.conversationId
    : options.conversation_id;
  const hasConversationId = rawConversationId !== undefined;
  const validatedConversationId = hasConversationId
    ? validateConversationId(rawConversationId)
    : null;

  const isStatusOmitted = status === undefined || status === null;
  if (isStatusOmitted && !hasConversationId) {
    throw new TypeError('CRITICAL: Status must be a non-empty string (unless recording conversation_id).');
  }
  if (!isStatusOmitted && (!status || typeof status !== 'string')) {
    throw new TypeError('CRITICAL: Status must be a non-empty string.');
  }

  if (progress !== null && progress !== undefined && typeof progress !== 'string') {
    throw new TypeError('CRITICAL: progress must be a string or null.');
  }
  const sanitizedProgress = progress ? progress.replace(/\s*\r?\n\s*/g, ' ').trim() : null;

  // Syntax check first (independent of target file)
  if (!isStatusOmitted) {
    parseWeaveStatus(status);
  }

  const resolvedDir = path.resolve(targetDir);
  if (fs.existsSync(resolvedDir) && !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`CRITICAL: Target path is not a directory: ${resolvedDir}`);
  }
  const statusPath = path.join(resolvedDir, 'weave.md');
  assertNotSymlinkStatusFile(statusPath);
  if (!fs.existsSync(statusPath)) {
    throw new Error(`CRITICAL: weave.md not found in directory: ${resolvedDir}`);
  }

  const fileContent = fs.readFileSync(statusPath, 'utf-8');
  const { frontmatter, body } = parseFrontmatter(fileContent);
  // Legacy weave.md files without `type` are agent nodes (matches weaveRead semantics).
  const nodeType = frontmatter.type === undefined ? 'agent' : String(frontmatter.type);
  if (!VALID_NODE_TYPES.includes(nodeType)) {
    throw new Error(`CRITICAL: weave.md in ${resolvedDir} has unsupported type '${nodeType}'.`);
  }
  if (nodeType === 'orchestrator' && options.type !== 'orchestrator') {
    throw new Error(`CRITICAL: Refusing to update orchestrator weave.md in ${resolvedDir} without type: "orchestrator". If you are a subagent, pass your own assigned working directory instead of the run directory.`);
  }
  if (options.type !== undefined && options.type !== nodeType) {
    throw new Error(`CRITICAL: Type mismatch. Expected '${options.type}' weave.md, but ${resolvedDir} contains a '${nodeType}' weave.md.`);
  }
  if (nodeType === 'agent' && options.mirrorTo !== undefined) {
    throw new Error('CRITICAL: mirror_to in weave_update is restricted to orchestrator manifests (type: "orchestrator"). Subagents must write strictly inside their assigned working directory.');
  }

  const now = new Date().toISOString();

  if (frontmatter.deliverable !== undefined) {
    if (frontmatter.outputs === undefined) {
      const legacyDeliv = frontmatter.deliverable;
      frontmatter.outputs = Array.isArray(legacyDeliv)
        ? legacyDeliv.map(String)
        : (legacyDeliv ? [String(legacyDeliv)] : []);
    }
    delete frontmatter.deliverable;
  }

  if (isStatusOmitted) {
    if ((outputs !== null && outputs !== undefined) || options.mirrorTo !== undefined) {
      throw new Error("CRITICAL: 'status' argument is required when updating 'outputs' or 'mirror_to'.");
    }
    const existingStatus = String(frontmatter.status ?? '');
    frontmatter.conversation_id = validatedConversationId;
    frontmatter.updated_at = now;

    let updatedBody = body ? body.trim() : '';
    if (sanitizedProgress) {
      const logEntry = `- ${now}: \`${existingStatus}\` - ${sanitizedProgress}`;
      updatedBody = updatedBody ? `${updatedBody}\n${logEntry}` : `# Status Log\n\n${logEntry}`;
    }

    writeStatusFileAtomic(statusPath, serializeStatus(frontmatter, updatedBody));
    return {
      success: true,
      message: `WEAVE_UPDATE_OK: conversation_id -> ${validatedConversationId} (status unchanged: ${existingStatus})`,
      status: existingStatus,
      conversation_id: validatedConversationId
    };
  }

  const parsedStatus = assertStatusMatchesTarget(resolvedDir, nodeType, status);

  const normalizedOutputs = normalizeOutputs(outputs);

  const rawExisting = frontmatter.outputs;
  const existingOutputs = Array.isArray(rawExisting)
    ? rawExisting.map(String)
    : (rawExisting ? [String(rawExisting)] : []);

  if (nodeType === 'agent' && normalizedOutputs !== null) {
    for (const upd of normalizedOutputs) {
      if (parseInputEntry(upd).name !== null && !existingOutputs.includes(upd)) {
        throw new Error(
          `CRITICAL: Agent weave_update cannot declare or modify promoted '<local>: <target>' output bindings ('${upd}'). Declare output promotions during weave_init and pass only local output filename(s) to weave_update.`
        );
      }
    }
  }

  const mergedOutputs = mergeOutputDeclarations(existingOutputs, normalizedOutputs);
  const mapAgainstMerged = (subset) => subset.map((upd) => {
    if (parseInputEntry(upd).name !== null) return upd;
    const bound = mergedOutputs.find((m) => parseInputEntry(m).name === upd);
    return bound || upd;
  });

  let verifiedPaths = null;
  if (parsedStatus.state === 'completed') {
    if (mergedOutputs.length > 0) {
      verifiedPaths = verifyOutputFiles(resolvedDir, mergedOutputs);
    }
    frontmatter.outputs = mergedOutputs;
  } else if (parsedStatus.state === 'awaiting_review') {
    if (normalizedOutputs !== null && normalizedOutputs.length > 0) {
      verifiedPaths = verifyOutputFiles(resolvedDir, mapAgainstMerged(normalizedOutputs));
    } else if (mergedOutputs.length > 0 && nodeType === 'agent') {
      verifiedPaths = verifyOutputFiles(resolvedDir, mergedOutputs);
    }
    frontmatter.outputs = mergedOutputs;
  } else {
    frontmatter.outputs = mergedOutputs;
  }

  let mirroredFiles = null;
  if (options.mirrorTo !== undefined) {
    if (verifiedPaths === null) {
      const toVerify = (normalizedOutputs !== null && normalizedOutputs.length > 0)
        ? mapAgainstMerged(normalizedOutputs)
        : mergedOutputs;
      verifiedPaths = verifyOutputFiles(resolvedDir, toVerify);
    }
    mirroredFiles = mirrorOutputFiles(verifiedPaths, options.mirrorTo);
  }

  frontmatter.status = status;
  if (validatedConversationId !== null) {
    frontmatter.conversation_id = validatedConversationId;
  }
  frontmatter.updated_at = now;

  let updatedBody = body ? body.trim() : '';
  const progressLine = sanitizedProgress ? ` - ${sanitizedProgress}` : '';
  const logEntry = `- ${now}: \`${status}\`${progressLine}`;

  if (updatedBody) {
    updatedBody = `${updatedBody}\n${logEntry}`;
  } else {
    updatedBody = `# Status Log\n\n${logEntry}`;
  }

  writeStatusFileAtomic(statusPath, serializeStatus(frontmatter, updatedBody));
  const conversationSuffix = validatedConversationId !== null ? ` | conversation_id -> ${validatedConversationId}` : '';
  const mirrorSuffix = mirroredFiles ? ` | Mirrored: ${JSON.stringify(mirroredFiles)}` : '';
  return {
    success: true,
    message: `WEAVE_UPDATE_OK: status -> ${status}${conversationSuffix}${mirrorSuffix}`,
    status,
    ...(validatedConversationId !== null ? { conversation_id: validatedConversationId } : {}),
    ...(mirroredFiles ? { mirrored_files: mirroredFiles } : {})
  };
}

/**
 * Verifies that the agent weave.md exists, matches expectations, and all declared inputs exist on disk.
 */
export function weaveVerify(targetDir, expectedId = null) {
  if (!targetDir || typeof targetDir !== 'string') {
    throw new TypeError('CRITICAL: Target directory must be a non-empty string.');
  }
  if (!path.isAbsolute(targetDir)) {
    throw new Error(`CRITICAL: Target directory must be an absolute path (received relative path: "${targetDir}"). Provide the full workspace path.`);
  }
  if (expectedId !== null && expectedId !== undefined) {
    if (typeof expectedId !== 'string' || !expectedId.trim()) {
      throw new TypeError('CRITICAL: Expected agent identifier must be a non-empty string.');
    }
  }
  const resolvedDir = path.resolve(targetDir);
  if (fs.existsSync(resolvedDir) && !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`CRITICAL: Target path is not a directory: ${resolvedDir}`);
  }
  const statusPath = path.join(resolvedDir, 'weave.md');
  assertNotSymlinkStatusFile(statusPath);
  if (!fs.existsSync(statusPath)) {
    throw new Error(`CRITICAL: weave.md not found in directory: ${resolvedDir}`);
  }
  const fileContent = readFrontmatterChunk(statusPath);
  const { frontmatter } = parseFrontmatter(fileContent);
  const agentId = deriveBatchAgentId(resolvedDir);
  const dirBasename = path.basename(resolvedDir);

  if (frontmatter.type === 'orchestrator') {
    throw new Error(`CRITICAL: ${resolvedDir} contains the orchestrator weave.md, not an agent workspace. Subagents must pass their own assigned working directory.`);
  }

  if (expectedId !== null && expectedId !== undefined) {
    const trimmedExpected = expectedId.trim();
    const normalizedExpected = trimmedExpected.replace(/\\/g, '/').replace(/\.md$/i, '');
    const normalizedDir = resolvedDir.replace(/\\/g, '/');
    const instrNorm = frontmatter.instructions_file
      ? String(frontmatter.instructions_file).trim().replace(/\\/g, '/')
      : '';
    const instrStem = instrNorm ? path.posix.basename(instrNorm, '.md') : '';
    const instrBase = instrNorm ? path.posix.basename(instrNorm) : '';
    const matches = agentId === normalizedExpected ||
      dirBasename === trimmedExpected ||
      normalizedDir.endsWith(`/${normalizedExpected}`) ||
      (instrStem !== '' && (
        instrStem === normalizedExpected ||
        instrBase === trimmedExpected ||
        instrNorm === trimmedExpected ||
        instrStem.endsWith(`_${normalizedExpected}`)
      ));

    if (!matches) {
      throw new Error(`CRITICAL: Identity mismatch. Expected '${expectedId}', but working directory is '${agentId}'.`);
    }
  }

  const rawInputs = Array.isArray(frontmatter.inputs) ? frontmatter.inputs : [];
  /** @type {Record<string, string | string[]>} */
  const resolvedInputs = {};
  const pendingInputs = [];

  for (const inputEntry of rawInputs) {
    try {
      const resolved = resolveInputEntry(resolvedDir, inputEntry);
      const key = resolved.name || resolved.pattern;
      Object.defineProperty(resolvedInputs, key, {
        value: resolved.matches.length === 1 ? resolved.matches[0] : resolved.matches,
        writable: true,
        enumerable: true,
        configurable: true
      });
    } catch (err) {
      if (err instanceof Error && err.message.includes('Input file does not exist on disk:')) {
        pendingInputs.push(inputEntry);
      } else {
        throw err;
      }
    }
  }

  return {
    success: true,
    agent_id: agentId,
    status: String(frontmatter.status ?? ''),
    inputs: rawInputs,
    resolved_inputs: resolvedInputs,
    pending_inputs: pendingInputs
  };
}

/**
 * @typedef {Object} BatchAgentSummaryRow
 * @property {string} agent_id
 * @property {string} status
 * @property {string | null} verdict
 * @property {string | null} conversation_id
 * @property {string[]} outputs
 * @property {string[]} missing_outputs
 */

/**
 * @typedef {Object} BatchWeaveReadResult
 * @property {boolean} all_completed
 * @property {boolean} verified
 * @property {number} total_agents
 * @property {number} completed_count
 * @property {string} [expected_status]
 * @property {string[]} status_mismatches
 * @property {string[]} missing_outputs
 * @property {string[]} [outputs_mismatches]
 * @property {BatchAgentSummaryRow[]} agents
 */

const VERDICT_DETAIL_REGEX = /^(revision_required|needs_revision|approved|rejected|pass|fail)(?:$|[/_:\s-])/i;
const PASS_ITERATION_DETAIL_REGEX = /^pass[-_]\d+(?:$|[/_:\s-])/i;
const NON_TERMINAL_VERDICT_STATES = new Set(['initialized', 'not_started', 'in_progress', 'waiting']);
const TIMESTAMPED_LOG_BULLET_REGEX = /^-\s+\d{4}-\d{2}-\d{2}T\S*/;
const VERDICT_LOG_REGEX = /\bverdict(?:\*\*)?\s*[:=](?:\*\*)?\s*\**(pass|fail|approved|rejected|revision_required|needs_revision|n\/a)\b/i;
const VERDICT_DOC_REGEX = /(?:^|\r?\n)\s*(?:[-*>]\s*)?(?:\*\*|#+\s*)?verdict(?:\*\*)?\s*[:=-](?:\*\*)?\s*\**(pass|fail|approved|rejected|revision_required|needs_revision|n\/a)\b/i;

/**
 * Reads up to the first 2,048 bytes (2KB) of a text file for fast header/verdict inspection.
 * @param {string} filePath
 * @returns {string}
 */
function readFirst2KB(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(2048);
    const bytesRead = fs.readSync(fd, buffer, 0, 2048, 0);
    return new StringDecoder('utf8').write(buffer.subarray(0, bytesRead));
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Normalizes a matched verdict token to canonical uppercase.
 * @param {string} rawToken
 * @returns {string}
 */
function normalizeVerdictToken(rawToken) {
  return rawToken.toLowerCase() === 'n/a' ? 'N/A' : rawToken.toUpperCase();
}

/**
 * Extracts a structured verdict token (e.g. PASS, FAIL, APPROVED, REJECTED, REVISION_REQUIRED)
 * from an agent's status detail, its latest weave.md log entry, or the header of local .md/.txt outputs.
 * Preserves the closed 7-key weave.md frontmatter schema without adding extra keys.
 * @param {string} status
 * @param {string} body
 * @param {string[]} [localTextFiles=[]]
 * @returns {string | null}
 */
export function extractAgentVerdict(status, body, localTextFiles = []) {
  if (typeof status !== 'string') {
    throw new TypeError('CRITICAL: status must be a string.');
  }
  if (typeof body !== 'string') {
    throw new TypeError('CRITICAL: body must be a string.');
  }
  if (!Array.isArray(localTextFiles)) {
    throw new TypeError('CRITICAL: localTextFiles must be an array of file paths.');
  }

  const trimmedStatus = status.trim();
  const segments = trimmedStatus.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }
  const hasStagePrefix = STAGE_DIR_REGEX.test(segments[0]) && segments.length > 1;
  const baseState = (hasStagePrefix ? segments[1] : segments[0]).toLowerCase();
  if (NON_TERMINAL_VERDICT_STATES.has(baseState)) {
    return null;
  }

  const detail = (hasStagePrefix ? segments.slice(2) : segments.slice(1)).join('/').trim();
  if (detail && !PASS_ITERATION_DETAIL_REGEX.test(detail)) {
    const detailMatch = detail.match(VERDICT_DETAIL_REGEX);
    if (detailMatch) {
      return normalizeVerdictToken(detailMatch[1]);
    }
  }

  const lines = body.split(/\r?\n/);
  let latestEntryStart = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (TIMESTAMPED_LOG_BULLET_REGEX.test(trimmed)) {
      latestEntryStart = i;
      break;
    }
  }
  if (latestEntryStart === -1) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim().startsWith('- ')) {
        latestEntryStart = i;
        break;
      }
    }
  }
  if (latestEntryStart !== -1) {
    const entryLines = [];
    for (let j = latestEntryStart; j < lines.length; j++) {
      const t = lines[j].trim();
      if (j > latestEntryStart && t.startsWith('#')) break;
      if (t) entryLines.push(t);
    }
    const combinedLatestEntry = entryLines.join(' ');
    const logMatch = combinedLatestEntry.match(VERDICT_LOG_REGEX);
    if (logMatch) {
      return normalizeVerdictToken(logMatch[1]);
    }
  }

  for (const filePath of localTextFiles) {
    if (typeof filePath !== 'string' || !/\.(md|txt)$/i.test(filePath)) continue;
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
    const snippet = readFirst2KB(filePath);
    const docMatch = snippet.match(VERDICT_DOC_REGEX);
    if (docMatch) {
      return normalizeVerdictToken(docMatch[1]);
    }
  }

  return null;
}

/**
 * Derives a deterministic agent_id (and enclosing stage slug if present) from an absolute agent workspace directory.
 * @param {string} resolvedDir
 * @returns {{ baseId: string, stageSlug: string | null }}
 */
function deriveBatchAgentIdentity(resolvedDir) {
  const canonical = path.resolve(resolvedDir);
  const parts = canonical.split(path.sep);
  const roots = inferLookupRoots(canonical);
  const minSearchIdx = roots.contextDir ? roots.contextDir.split(path.sep).length : 0;
  for (let i = parts.length - 1; i >= minSearchIdx; i--) {
    if (parts[i] === 'agents' && i + 1 < parts.length) {
      const tailParts = parts.slice(i + 1);
      if (!tailParts.includes('runs') && !tailParts.includes('output')) {
        let stageSlug = null;
        for (let j = i - 1; j >= minSearchIdx; j--) {
          if (STAGE_DIR_REGEX.test(parts[j])) {
            stageSlug = parts[j];
            break;
          }
        }
        return { baseId: tailParts.join('/'), stageSlug };
      }
      break;
    }
  }
  return { baseId: path.basename(canonical), stageSlug: null };
}

function deriveBatchAgentId(resolvedDir) {
  return deriveBatchAgentIdentity(resolvedDir).baseId;
}

/**
 * Checks whether `actualStatus` equals `expectedStatus` or extends it at a `/` segment boundary
 * (so `in_progress/iter_1` matches `in_progress/iter_1` and `in_progress/iter_1/sub`,
 * but never false-matches `in_progress/iter_10`).
 * @param {string} actualStatus
 * @param {string} expectedStatus
 * @returns {boolean}
 */
function statusMatchesExpected(actualStatus, expectedStatus) {
  const cleanExpected = expectedStatus.replace(/\/+$/, '');
  if (!cleanExpected) return actualStatus === expectedStatus;
  return actualStatus === cleanExpected || actualStatus.startsWith(`${cleanExpected}/`);
}

/**
 * Checks whether declared outputs match expectedList using single-dir weaveRead port semantics.
 * @param {string[]} outputs
 * @param {string[]} expectedList
 * @returns {boolean}
 */
function singleOutputEntryMatches(outEntry, expVal) {
  if (expVal === outEntry) return true;
  const parsedOut = parseInputEntry(outEntry);
  const parsedExp = parseInputEntry(expVal);
  if (parsedOut.name !== null && parsedExp.name !== null) {
    return parsedOut.name === parsedExp.name && parsedOut.rawPath === parsedExp.rawPath;
  }
  if (parsedExp.name !== null && parsedOut.name === null) {
    return false;
  }
  const outLocal = parsedOut.name || parsedOut.rawPath;
  return expVal === outLocal || expVal === parsedOut.rawPath;
}

function outputsMatchExpected(outputs, expectedList) {
  if (expectedList.length !== outputs.length) return false;
  if (expectedList.every((val, idx) => singleOutputEntryMatches(outputs[idx], val))) {
    return true;
  }
  const remaining = outputs.slice();
  for (const val of expectedList) {
    const matchIdx = remaining.findIndex((cand) => singleOutputEntryMatches(cand, val));
    if (matchIdx === -1) return false;
    remaining.splice(matchIdx, 1);
  }
  return true;
}

/**
 * Inspects declared output entries for a single agent in batch mode, optionally promoting
 * completed `<local>: <target>` bindings and recording any missing files without aborting the batch.
 * @param {string} resolvedDir
 * @param {string[]} outputsToCheck
 * @param {boolean} requireOnDisk
 * @param {boolean} shouldPromote
 * @returns {{ missingOutputs: string[], localTextFiles: string[] }}
 */
function inspectAgentOutputsForBatch(resolvedDir, outputsToCheck, requireOnDisk, shouldPromote) {
  const normalized = normalizeOutputs(outputsToCheck) || [];
  if (normalized.length === 0) {
    return { missingOutputs: [], localTextFiles: [] };
  }
  const roots = inferLookupRoots(resolvedDir);
  const missingOutputs = [];
  const localTextFiles = [];

  const canonicalDir = path.resolve(resolvedDir);
  const ownWeaveLower = path.join(canonicalDir, 'weave.md').toLowerCase();

  for (const item of normalized) {
    const { name: localPart, rawPath: targetPart } = parseInputEntry(item);
    const displayLabel = localPart || targetPart;
    const localPattern = substitutePathVariables(localPart !== null ? localPart : targetPart, roots);
    const localMatches = expandPathPattern(resolvedDir, localPattern).filter(
      (m) => path.resolve(m).toLowerCase() !== ownWeaveLower && path.basename(m).toLowerCase() !== 'weave.md'
    );

    for (const m of localMatches) {
      if (/\.(md|txt)$/i.test(m) && fs.existsSync(m) && fs.statSync(m).isFile()) {
        localTextFiles.push(m);
      }
    }

    if (shouldPromote) {
      try {
        verifyOutputFiles(resolvedDir, [item]);
      } catch (err) {
        if (err instanceof Error && err.message.includes('Output file does not exist on disk:')) {
          if (requireOnDisk) {
            missingOutputs.push(displayLabel);
          }
        } else {
          throw err;
        }
      }
    } else if (requireOnDisk) {
      if (localMatches.length === 0) {
        let directTargetMatches = [];
        if (localPart !== null) {
          const subTarget = substitutePathVariables(targetPart, roots);
          const isTargetDir = subTarget.endsWith('/') || subTarget.endsWith('\\');
          const absTarget = path.isAbsolute(subTarget) ? path.resolve(subTarget) : path.resolve(resolvedDir, subTarget);
          const directProbe = isTargetDir ? path.join(absTarget, path.basename(localPattern)) : subTarget;
          directTargetMatches = expandPathPattern(resolvedDir, directProbe).filter(
            (m) => path.basename(m).toLowerCase() !== 'weave.md' && (!isTargetDir || path.resolve(m) !== path.resolve(absTarget))
          );
        }
        if (directTargetMatches.length === 0) {
          missingOutputs.push(displayLabel);
        }
      }
    }
  }

  return { missingOutputs, localTextFiles };
}

/**
 * Batch-reads and verifies multiple WeaveMX workspaces via `dirs` (explicit absolute directory list)
 * or `stage_dir` / `stageDir` (stage or context directory containing `agents/` workspaces).
 * Returns a compact summary with `all_completed`, `verified`, per-agent status/verdict, and missing outputs.
 * @param {{
 *   dirs?: string[],
 *   stage_dir?: string,
 *   stageDir?: string,
 *   dir?: unknown,
 *   expected_outputs?: string | string[] | null,
 *   expectedOutputs?: string | string[] | null,
 *   expected_status?: string | null,
 *   expectedStatus?: string | null,
 *   mirror_to?: unknown,
 *   mirrorTo?: unknown
 * } | string[]} batchConfig
 * @returns {BatchWeaveReadResult}
 */
export function weaveReadBatch(batchConfig) {
  const normalizedConfig = Array.isArray(batchConfig) ? { dirs: batchConfig } : batchConfig;
  if (normalizedConfig === null || typeof normalizedConfig !== 'object' || Array.isArray(normalizedConfig)) {
    throw new TypeError('CRITICAL: batchConfig must be a plain object or non-empty array of directory paths.');
  }

  const hasDir = normalizedConfig.dir !== undefined;
  const rawDirs = normalizedConfig.dirs;
  const rawStageDir = normalizedConfig.stage_dir !== undefined ? normalizedConfig.stage_dir : normalizedConfig.stageDir;
  const hasDirs = rawDirs !== undefined;
  const hasStageDir = rawStageDir !== undefined;
  const rawMirrorTo = normalizedConfig.mirror_to !== undefined ? normalizedConfig.mirror_to : normalizedConfig.mirrorTo;

  if (rawMirrorTo !== undefined) {
    throw new Error("CRITICAL: 'mirror_to' is only supported for single-directory weave_read ('dir'), not batch mode ('dirs' or 'stage_dir').");
  }
  if (Number(hasDir) + Number(hasDirs) + Number(hasStageDir) > 1) {
    throw new Error("CRITICAL: Provide exactly one of 'dir', 'dirs', or 'stage_dir' to weave_read.");
  }
  if (!hasDirs && !hasStageDir) {
    throw new TypeError("CRITICAL: Batch weave_read requires either 'dirs' (non-empty string[]) or 'stage_dir' (absolute path string).");
  }

  const resolvedExpectedStatus = normalizedConfig.expected_status !== undefined
    ? normalizedConfig.expected_status
    : normalizedConfig.expectedStatus;
  if (resolvedExpectedStatus !== undefined && resolvedExpectedStatus !== null) {
    if (typeof resolvedExpectedStatus !== 'string' || !resolvedExpectedStatus.trim()) {
      throw new TypeError('CRITICAL: Expected status must be a non-empty string.');
    }
  }

  const resolvedExpectedOutputs = normalizedConfig.expected_outputs !== undefined
    ? normalizedConfig.expected_outputs
    : normalizedConfig.expectedOutputs;
  const expectsEmptyOutputs = resolvedExpectedOutputs === null ||
    (Array.isArray(resolvedExpectedOutputs) && resolvedExpectedOutputs.length === 0);
  const expectedOutputsList = (resolvedExpectedOutputs !== undefined && !expectsEmptyOutputs)
    ? normalizeOutputs(resolvedExpectedOutputs)
    : null;

  /** @type {Array<{ agent_id: string, resolvedDir: string }>} */
  const targets = [];

  if (hasDirs) {
    if (!Array.isArray(rawDirs) || rawDirs.length === 0) {
      throw new TypeError("CRITICAL: 'dirs' must be a non-empty array of absolute directory paths.");
    }
    const rawIdentities = [];
    for (const entry of rawDirs) {
      if (typeof entry !== 'string' || !entry.trim()) {
        throw new TypeError("CRITICAL: Each entry in 'dirs' must be a non-empty string.");
      }
      if (!path.isAbsolute(entry)) {
        throw new Error(`CRITICAL: Each entry in 'dirs' must be an absolute path (received relative path: "${entry}"). Provide the full workspace path.`);
      }
      const resolved = path.resolve(entry);
      if (fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory()) {
        throw new Error(`CRITICAL: Target path in 'dirs' is not a directory: ${resolved}`);
      }
      rawIdentities.push({ ...deriveBatchAgentIdentity(resolved), resolvedDir: resolved });
    }
    const distinctStages = new Set(rawIdentities.map((r) => r.stageSlug).filter(Boolean));
    const baseIdCounts = new Map();
    for (const r of rawIdentities) {
      baseIdCounts.set(r.baseId, (baseIdCounts.get(r.baseId) || 0) + 1);
    }
    const useStagePrefix = distinctStages.size > 1;
    for (const r of rawIdentities) {
      const needsStagePrefix = r.stageSlug && (useStagePrefix || (baseIdCounts.get(r.baseId) || 0) > 1);
      targets.push({
        agent_id: needsStagePrefix ? `${r.stageSlug}/${r.baseId}` : r.baseId,
        resolvedDir: r.resolvedDir
      });
    }
  } else {
    if (typeof rawStageDir !== 'string' || !rawStageDir.trim()) {
      throw new TypeError("CRITICAL: 'stage_dir' must be a non-empty string.");
    }
    if (!path.isAbsolute(rawStageDir)) {
      throw new Error(`CRITICAL: 'stage_dir' must be an absolute path (received relative path: "${rawStageDir}"). Provide the full workspace path.`);
    }
    const resolvedStageDir = path.resolve(rawStageDir);
    if (!fs.existsSync(resolvedStageDir)) {
      throw new Error(`CRITICAL: stage_dir does not exist on disk: ${resolvedStageDir}`);
    }
    if (!fs.statSync(resolvedStageDir).isDirectory()) {
      throw new Error(`CRITICAL: stage_dir is not a directory: ${resolvedStageDir}`);
    }
    const discovered = scanForAgents(resolvedStageDir);
    for (const item of discovered) {
      const resolved = path.resolve(item.dir);
      const itemStatusPath = path.join(resolved, 'weave.md');
      assertNotSymlinkStatusFile(itemStatusPath);
      const { frontmatter: itemFm } = parseFrontmatter(fs.readFileSync(itemStatusPath, 'utf-8'));
      if (itemFm.type === 'orchestrator') {
        continue;
      }
      targets.push({
        agent_id: item.agent_id,
        resolvedDir: resolved
      });
    }
    if (targets.length === 0) {
      throw new Error(`CRITICAL: No agent weave.md workspaces found in stage_dir: ${resolvedStageDir}`);
    }
    targets.sort((a, b) => a.agent_id.localeCompare(b.agent_id));
  }

  /** @type {BatchAgentSummaryRow[]} */
  const agentRows = [];
  /** @type {string[]} */
  const statusMismatches = [];
  /** @type {string[]} */
  const outputsMismatches = [];
  /** @type {string[]} */
  const allMissingOutputs = [];
  let completedCount = 0;

  for (const target of targets) {
    const statusPath = path.join(target.resolvedDir, 'weave.md');
    assertNotSymlinkStatusFile(statusPath);
    if (!fs.existsSync(statusPath)) {
      throw new Error(`CRITICAL: weave.md not found in directory: ${target.resolvedDir}`);
    }
    const fileContent = fs.readFileSync(statusPath, 'utf-8');
    const { frontmatter, body } = parseFrontmatter(fileContent);
    if (frontmatter.type === 'orchestrator') {
      throw new Error(`CRITICAL: Batch weave_read ('dirs') is restricted to agent workspaces, not orchestrator manifest: ${target.resolvedDir}`);
    }

    const status = String(frontmatter.status ?? '');
    const rawOutputs = frontmatter.outputs !== undefined ? frontmatter.outputs : frontmatter.deliverable;
    const outputs = Array.isArray(rawOutputs)
      ? rawOutputs.map(String)
      : (rawOutputs ? [String(rawOutputs)] : []);

    const isCompletedState = status === 'completed' || status.startsWith('completed/');
    const isAwaitingReview = status === 'awaiting_review' || status.startsWith('awaiting_review/');
    const expectsOnDiskFromStatus = typeof resolvedExpectedStatus === 'string' &&
      (statusMatchesExpected(resolvedExpectedStatus, 'completed') || statusMatchesExpected(resolvedExpectedStatus, 'awaiting_review'));
    const requireOutputsOnDisk = isCompletedState || isAwaitingReview || expectsOnDiskFromStatus || expectedOutputsList !== null;

    if (resolvedExpectedStatus !== undefined && resolvedExpectedStatus !== null) {
      if (!statusMatchesExpected(status, resolvedExpectedStatus)) {
        statusMismatches.push(`${target.agent_id} (${status || 'empty'})`);
      }
    }

    if (resolvedExpectedOutputs !== undefined) {
      if (expectsEmptyOutputs) {
        if (outputs.length > 0) {
          outputsMismatches.push(`${target.agent_id}: expected [], got ${JSON.stringify(outputs)}`);
        }
      } else if (expectedOutputsList !== null && !outputsMatchExpected(outputs, expectedOutputsList)) {
        outputsMismatches.push(`${target.agent_id}: expected ${JSON.stringify(expectedOutputsList)}, got ${JSON.stringify(outputs)}`);
      }
    }

    const outputsToInspect = outputs.length > 0
      ? outputs
      : (expectedOutputsList !== null ? expectedOutputsList : []);
    const { missingOutputs, localTextFiles } = inspectAgentOutputsForBatch(
      target.resolvedDir,
      outputsToInspect,
      requireOutputsOnDisk,
      isCompletedState || isAwaitingReview
    );

    for (const missing of missingOutputs) {
      allMissingOutputs.push(`${target.agent_id}: ${missing}`);
    }

    if (isCompletedState && missingOutputs.length === 0) {
      completedCount += 1;
    }

    const verdict = extractAgentVerdict(status, body, localTextFiles);
    const conversationId = typeof frontmatter.conversation_id === 'string' && frontmatter.conversation_id.trim()
      ? frontmatter.conversation_id.trim()
      : null;
    agentRows.push({
      agent_id: target.agent_id,
      status,
      verdict,
      conversation_id: conversationId,
      outputs,
      missing_outputs: missingOutputs
    });
  }

  const allCompleted = agentRows.length > 0 && completedCount === agentRows.length;
  const verified = agentRows.length > 0 &&
    statusMismatches.length === 0 &&
    outputsMismatches.length === 0 &&
    allMissingOutputs.length === 0 &&
    (resolvedExpectedStatus !== undefined && resolvedExpectedStatus !== null ? true : allCompleted);

  return {
    all_completed: allCompleted,
    verified,
    total_agents: agentRows.length,
    completed_count: completedCount,
    ...(resolvedExpectedStatus !== undefined && resolvedExpectedStatus !== null
      ? { expected_status: resolvedExpectedStatus }
      : {}),
    status_mismatches: statusMismatches,
    missing_outputs: allMissingOutputs,
    ...(outputsMismatches.length > 0 ? { outputs_mismatches: outputsMismatches } : {}),
    agents: agentRows
  };
}

/**
 * Reads weave.md from targetDir (or batch-verifies when passed `dirs` array / batch config object),
 * parses frontmatter, optionally verifies expected outputs/status, optionally mirrors verified output
 * files in Node.js (zero-token copy), and returns status metadata.
 * @param {string | string[] | Record<string, unknown>} targetDir
 * @param {string | string[] | null} [expectedOutputs]
 * @param {string} [expectedStatus]
 * @param {{ mirrorTo?: string }} [options={}]
 */
export function weaveRead(targetDir, expectedOutputs = undefined, expectedStatus = undefined, options = {}) {
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('CRITICAL: options must be a plain object.');
  }
  if (Array.isArray(targetDir)) {
    return weaveReadBatch({
      dirs: targetDir,
      ...(expectedOutputs !== undefined ? { expectedOutputs } : {}),
      ...(expectedStatus !== undefined ? { expectedStatus } : {}),
      ...(options.mirrorTo !== undefined ? { mirrorTo: options.mirrorTo } : {})
    });
  }
  if (targetDir !== null && typeof targetDir === 'object') {
    if (targetDir.dirs !== undefined || targetDir.stage_dir !== undefined || targetDir.stageDir !== undefined) {
      return weaveReadBatch(targetDir);
    }
    if (targetDir.dir !== undefined) {
      const nestedExpectedOutputs = targetDir.expected_outputs !== undefined
        ? targetDir.expected_outputs
        : (targetDir.expectedOutputs !== undefined ? targetDir.expectedOutputs : expectedOutputs);
      const nestedExpectedStatus = targetDir.expected_status !== undefined
        ? targetDir.expected_status
        : (targetDir.expectedStatus !== undefined ? targetDir.expectedStatus : expectedStatus);
      const nestedMirror = targetDir.mirror_to !== undefined
        ? targetDir.mirror_to
        : (targetDir.mirrorTo !== undefined ? targetDir.mirrorTo : options.mirrorTo);
      return weaveRead(
        targetDir.dir,
        nestedExpectedOutputs,
        nestedExpectedStatus,
        nestedMirror !== undefined ? { mirrorTo: nestedMirror } : options
      );
    }
  }
  if (!targetDir || typeof targetDir !== 'string') {
    throw new TypeError('CRITICAL: Target directory must be a non-empty string.');
  }
  if (!path.isAbsolute(targetDir)) {
    throw new Error(`CRITICAL: Target directory must be an absolute path (received relative path: "${targetDir}"). Provide the full workspace path.`);
  }
  if (options.mirrorTo !== undefined) {
    if (typeof options.mirrorTo !== 'string' || !options.mirrorTo.trim()) {
      throw new TypeError('CRITICAL: mirror_to must be a non-empty string.');
    }
    if (!path.isAbsolute(options.mirrorTo.trim())) {
      throw new Error(`CRITICAL: mirror_to must be an absolute path (received relative path: "${options.mirrorTo.trim()}"). Provide the full destination path.`);
    }
  }
  const resolvedDir = path.resolve(targetDir);
  if (fs.existsSync(resolvedDir) && !fs.statSync(resolvedDir).isDirectory()) {
    throw new Error(`CRITICAL: Target path is not a directory: ${resolvedDir}`);
  }
  const statusPath = path.join(resolvedDir, 'weave.md');
  assertNotSymlinkStatusFile(statusPath);
  if (!fs.existsSync(statusPath)) {
    throw new Error(`CRITICAL: weave.md not found in directory: ${resolvedDir}`);
  }
  const fileContent = readFrontmatterChunk(statusPath);
  const { frontmatter } = parseFrontmatter(fileContent);

  const status = String(frontmatter.status ?? '');
  const type = String(frontmatter.type ?? 'agent');
  const instructionsFile = frontmatter.instructions_file ? String(frontmatter.instructions_file) : null;
  const inputs = Array.isArray(frontmatter.inputs) ? frontmatter.inputs.map(String) : [];
  const rawOutputs = frontmatter.outputs !== undefined ? frontmatter.outputs : frontmatter.deliverable;
  const outputs = Array.isArray(rawOutputs)
    ? rawOutputs.map(String)
    : (rawOutputs ? [String(rawOutputs)] : []);
  const conversationId = typeof frontmatter.conversation_id === 'string' && frontmatter.conversation_id.trim()
    ? frontmatter.conversation_id.trim()
    : null;
  const updatedAt = frontmatter.updated_at ? String(frontmatter.updated_at) : null;

  if (options.mirrorTo !== undefined && type !== 'orchestrator') {
    throw new Error('CRITICAL: mirror_to in weave_read is restricted to orchestrator manifests (type: "orchestrator").');
  }

  if (expectedStatus !== undefined && expectedStatus !== null) {
    if (typeof expectedStatus !== 'string' || !expectedStatus) {
      throw new TypeError('CRITICAL: Expected status must be a non-empty string.');
    }
    if (!statusMatchesExpected(status, expectedStatus)) {
      throw new Error(`CRITICAL: Status mismatch. Expected status '${expectedStatus}', but weave.md defines '${status}'.`);
    }
  }

  let verifiedPaths = null;
  if (expectedOutputs !== undefined) {
    if (expectedOutputs === null || (Array.isArray(expectedOutputs) && expectedOutputs.length === 0)) {
      if (outputs.length > 0) {
        throw new Error(`CRITICAL: Outputs mismatch. Expected empty outputs, but weave.md defines '${JSON.stringify(outputs)}'.`);
      }
    } else {
      const expectedList = normalizeOutputs(expectedOutputs);
      const matches = outputsMatchExpected(outputs, expectedList);
      if (!matches) {
        throw new Error(`CRITICAL: Outputs mismatch. Expected '${JSON.stringify(expectedList)}', but weave.md defines '${JSON.stringify(outputs)}'.`);
      }
      verifiedPaths = verifyOutputFiles(resolvedDir, outputs);
    }
  } else if (expectedStatus !== undefined && expectedStatus !== null && outputs.length > 0) {
    let parsedActualState = null;
    try {
      parsedActualState = parseWeaveStatus(status).state;
    } catch {
      parsedActualState = null;
    }
    if (parsedActualState === 'completed' || (parsedActualState === 'awaiting_review' && type === 'agent')) {
      verifiedPaths = verifyOutputFiles(resolvedDir, outputs);
    }
  }

  let mirroredFiles = null;
  if (options.mirrorTo !== undefined) {
    if (verifiedPaths === null) {
      verifiedPaths = verifyOutputFiles(resolvedDir, outputs);
    }
    mirroredFiles = mirrorOutputFiles(verifiedPaths, options.mirrorTo);
  }

  return {
    status,
    instructions_file: instructionsFile,
    inputs,
    outputs,
    type,
    conversation_id: conversationId,
    updated_at: updatedAt,
    ...(mirroredFiles ? { mirrored_files: mirroredFiles } : {})
  };
}

export {
  weaveInit as statusInit,
  weaveUpdate as statusUpdate,
  weaveVerify as statusVerify,
  weaveRead as statusRead,
  weaveReadBatch as statusReadBatch
};
