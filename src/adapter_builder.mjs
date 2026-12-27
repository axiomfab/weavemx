import fs from 'node:fs';
import path from 'node:path';
import {
  COMPACT_TOOL_SIGNATURES,
  verifyInlineToolSignatures,
  verifyStageOrchestratorContract
} from './tool_schemas.mjs';

/**
 * Closed top-level and nested key sets for per-harness adapter configuration files.
 */
export const ALLOWED_TOP_KEYS = Object.freeze(
  new Set([
    '$schema',
    'id',
    'displayName',
    'outputRoot',
    'targets',
    'models',
    'tools',
    'mcp',
    'revision',
    'agentFrontmatter',
    'uiTrackerLink',
    'supportsNestedSubagents'
  ])
);

const ALLOWED_TARGET_KEYS = new Set([
  'protocolsDir',
  'protocolFormat',
  'agentsDir',
  'agentFormat',
  'mirrorAgentsDirs',
  'workerAgentsDir'
]);

const ALLOWED_MODEL_KEYS = new Set(['fast', 'inherit']);

const ALLOWED_TOOL_KEYS = new Set([
  'read',
  'readAlt',
  'write',
  'writeAlt',
  'shell',
  'shellNote',
  'subagent',
  'wait',
  'resume',
  'manageSubagents'
]);

const ALLOWED_MCP_KEYS = new Set([
  'style',
  'serverName',
  'wrapperTool',
  'toolPrefix',
  'schemaGlob'
]);

const ALLOWED_REVISION_KEYS = new Set(['mode', 'handleKey']);
const ALLOWED_AGENT_FM_KEYS = new Set(['agyFlags']);
const ALLOWED_TOML_AGENT_KEYS = new Set(['name', 'description', 'model', 'developer_instructions']);

export const SUPPORTED_PROTOCOL_FORMATS = Object.freeze(['skill', 'mdc', 'rule']);
export const SUPPORTED_AGENT_FORMATS = Object.freeze(['md', 'toml']);
export const SUPPORTED_MCP_STYLES = Object.freeze(['wrapper', 'prefixed', 'direct']);
export const SUPPORTED_REVISION_MODES = Object.freeze(['resume', 'stateless']);

/**
 * Identifiers exclusive to Antigravity (`agy`) that must never leak into other harness outputs
 * unless explicitly configured by that harness.
 */
export const AGY_EXCLUSIVE_IDENTIFIERS = Object.freeze([
  'view_file',
  'write_to_file',
  'invoke_subagent',
  'send_message',
  'manage_subagents',
  'call_mcp_tool',
  'ask_question',
  'TypeName:',
  'trigger: always_on',
  'sidecar_sdk',
  '<appDataDir>',
  'inheritCustomizations',
  'inheritMcp',
  'commandExecutionPolicy',
  'sidecar://weavemx/panel/',
  'weavemx:provisioner',
  'weavemx:stage_orchestrator'
]);

/**
 * Canonical protocol metadata and required inline MCP tool signatures per template.
 */
export const PROTOCOL_SPECS = Object.freeze([
  {
    name: 'weave-orchestrator',
    templateFile: 'protocols/weave-orchestrator.md.tmpl',
    frontmatterToken: 'PROTOCOL_WEAVE_ORCHESTRATOR_FRONTMATTER',
    foldedDescription: [
      'Self-contained WeaveMX orchestrator protocol. Includes inline weavemx_weave MCP',
      'tool signatures, Step 0 stage directory scaffolding, per-stage stage_orchestrator',
      'delegation, Phase 1 provisioner delegation, Phase 2 agent discovery/dispatch',
      '(Protocols A & B), and batch weave_read verification.'
    ],
    requiredMcpTools: ['weave_init', 'weave_update', 'weave_verify', 'weave_read', 'weave_discover_agents']
  },
  {
    name: 'weave-agent',
    templateFile: 'protocols/weave-agent.md.tmpl',
    frontmatterToken: 'PROTOCOL_WEAVE_AGENT_FRONTMATTER',
    foldedDescription: [
      'Standard WeaveMX subagent execution protocol with inline weavemx_weave MCP',
      'signatures, CWD sandboxing, Turn-1 pre-flight verification, and 1-line chat acks.'
    ],
    requiredMcpTools: ['weave_verify', 'weave_update']
  },
  {
    name: 'weave-authoring',
    templateFile: 'protocols/weave-authoring.md.tmpl',
    frontmatterToken: 'PROTOCOL_WEAVE_AUTHORING_FRONTMATTER',
    foldedDescription: [
      'Authoring guide for WeaveMX: designing decoupled multi-agent pipelines, weaving concrete status contracts into agent instructions, building observable UI dashboards, and revising outcomes and pipeline definitions from user feedback.'
    ],
    requiredMcpTools: []
  },
  {
    name: 'orchestrator-agent-instantiation',
    templateFile: 'protocols/orchestrator-agent-instantiation.md.tmpl',
    frontmatterToken: 'PROTOCOL_INSTANTIATION_FRONTMATTER',
    foldedDescription: [
      'Standalone Phase 1 reference (already inlined in weave-orchestrator — do NOT',
      'read this file if weave-orchestrator is already loaded).'
    ],
    requiredMcpTools: ['weave_init']
  },
  {
    name: 'orchestrator-agent-execution',
    templateFile: 'protocols/orchestrator-agent-execution.md.tmpl',
    frontmatterToken: 'PROTOCOL_EXECUTION_FRONTMATTER',
    foldedDescription: [
      'Standalone Phase 2 reference (already inlined in weave-orchestrator — do NOT',
      'read this file if weave-orchestrator is already loaded).'
    ],
    requiredMcpTools: ['weave_init', 'weave_update', 'weave_verify', 'weave_read', 'weave_discover_agents']
  }
]);

export const AGENT_SPECS = Object.freeze([
  {
    name: 'provisioner',
    templateFile: 'agents/provisioner.md.tmpl',
    requiredMcpTools: ['weave_init']
  },
  {
    name: 'stage_orchestrator',
    templateFile: 'agents/stage_orchestrator.md.tmpl',
    requiredMcpTools: ['weave_init', 'weave_update', 'weave_read', 'weave_discover_agents']
  }
]);

export const AUTHORING_REFERENCE_SPECS = Object.freeze([
  {
    name: 'authoring_agent',
    fileName: 'authoring_agent.md',
    templateFile: 'protocols/references/authoring_agent.md.tmpl'
  },
  {
    name: 'authoring_orchestrator',
    fileName: 'authoring_orchestrator.md',
    templateFile: 'protocols/references/authoring_orchestrator.md.tmpl'
  },
  {
    name: 'authoring_parallelization',
    fileName: 'authoring_parallelization.md',
    templateFile: 'protocols/references/authoring_parallelization.md.tmpl'
  },
  {
    name: 'authoring_verification',
    fileName: 'authoring_verification.md',
    templateFile: 'protocols/references/authoring_verification.md.tmpl'
  },
  {
    name: 'authoring_revision',
    fileName: 'authoring_revision.md',
    templateFile: 'protocols/references/authoring_revision.md.tmpl'
  },
  {
    name: 'authoring_ui',
    fileName: 'authoring_ui.md',
    templateFile: 'protocols/references/authoring_ui.md.tmpl'
  }
]);

function assertPlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`CRITICAL: '${label}' must be a non-null plain object.`);
  }
}

function assertClosedKeys(obj, allowedSet, label) {
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new Error(
        `CRITICAL: Unknown key '${key}' in ${label}. Allowed keys: ${Array.from(allowedSet).join(', ')}.`
      );
    }
  }
}

function assertNonEmptyString(val, label) {
  if (typeof val !== 'string' || !val.trim()) {
    throw new TypeError(`CRITICAL: '${label}' must be a non-empty string.`);
  }
}

function assertSafeRelDir(val, label, allowDot = false) {
  assertNonEmptyString(val, label);
  const normalized = val.replace(/\\/g, '/');
  if (path.isAbsolute(val) || normalized.startsWith('/')) {
    throw new Error(`CRITICAL: '${label}' must be a relative path, got '${val}'.`);
  }
  if (normalized === '.' && allowDot) return;
  const segments = normalized.split('/');
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw new Error(`CRITICAL: '${label}' contains invalid path segments: '${val}'.`);
  }
}

/**
 * Validates a harness adapter configuration object against the closed schema.
 * @param {Record<string, any>} config
 * @returns {Record<string, any>} The validated config reference.
 */
export function validateHarnessConfig(config) {
  assertPlainObject(config, 'config');
  assertClosedKeys(config, ALLOWED_TOP_KEYS, 'config');

  if (config.$schema !== undefined) {
    assertNonEmptyString(config.$schema, '$schema');
  }

  assertNonEmptyString(config.id, 'id');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(config.id)) {
    throw new Error(`CRITICAL: 'id' must be lowercase kebab-case, got '${config.id}'.`);
  }
  assertNonEmptyString(config.displayName, 'displayName');

  if (config.outputRoot !== undefined) {
    assertSafeRelDir(config.outputRoot, 'outputRoot', true);
  }

  // targets
  assertPlainObject(config.targets, 'targets');
  assertClosedKeys(config.targets, ALLOWED_TARGET_KEYS, 'targets');
  assertSafeRelDir(config.targets.protocolsDir, 'targets.protocolsDir');
  assertSafeRelDir(config.targets.agentsDir, 'targets.agentsDir');
  if (!SUPPORTED_PROTOCOL_FORMATS.includes(config.targets.protocolFormat)) {
    throw new Error(
      `CRITICAL: 'targets.protocolFormat' must be one of [${SUPPORTED_PROTOCOL_FORMATS.join(', ')}], got '${String(config.targets.protocolFormat)}'.`
    );
  }
  if (
    config.targets.agentFormat !== undefined &&
    !SUPPORTED_AGENT_FORMATS.includes(config.targets.agentFormat)
  ) {
    throw new Error(
      `CRITICAL: 'targets.agentFormat' must be one of [${SUPPORTED_AGENT_FORMATS.join(', ')}], got '${String(config.targets.agentFormat)}'.`
    );
  }
  if (config.targets.mirrorAgentsDirs !== undefined) {
    if (!Array.isArray(config.targets.mirrorAgentsDirs)) {
      throw new TypeError("CRITICAL: 'targets.mirrorAgentsDirs' must be an array of relative directory strings.");
    }
    for (const dir of config.targets.mirrorAgentsDirs) {
      assertSafeRelDir(dir, 'targets.mirrorAgentsDirs[]');
    }
  }
  if (config.targets.workerAgentsDir !== undefined) {
    assertSafeRelDir(config.targets.workerAgentsDir, 'targets.workerAgentsDir');
  }

  // models
  assertPlainObject(config.models, 'models');
  assertClosedKeys(config.models, ALLOWED_MODEL_KEYS, 'models');
  assertNonEmptyString(config.models.fast, 'models.fast');
  assertNonEmptyString(config.models.inherit, 'models.inherit');

  // tools
  assertPlainObject(config.tools, 'tools');
  assertClosedKeys(config.tools, ALLOWED_TOOL_KEYS, 'tools');
  for (const reqTool of ['read', 'write', 'shell', 'subagent']) {
    assertNonEmptyString(config.tools[reqTool], `tools.${reqTool}`);
  }
  for (const optStr of ['readAlt', 'writeAlt']) {
    if (config.tools[optStr] !== undefined) {
      assertNonEmptyString(config.tools[optStr], `tools.${optStr}`);
    }
  }
  if (config.tools.shellNote !== undefined && typeof config.tools.shellNote !== 'string') {
    throw new TypeError("CRITICAL: 'tools.shellNote' must be a string.");
  }
  for (const nullableTool of ['wait', 'resume', 'manageSubagents']) {
    if (config.tools[nullableTool] !== undefined && config.tools[nullableTool] !== null) {
      assertNonEmptyString(config.tools[nullableTool], `tools.${nullableTool}`);
    }
  }

  // mcp
  assertPlainObject(config.mcp, 'mcp');
  assertClosedKeys(config.mcp, ALLOWED_MCP_KEYS, 'mcp');
  if (!SUPPORTED_MCP_STYLES.includes(config.mcp.style)) {
    throw new Error(
      `CRITICAL: 'mcp.style' must be one of [${SUPPORTED_MCP_STYLES.join(', ')}], got '${String(config.mcp.style)}'.`
    );
  }
  assertNonEmptyString(config.mcp.serverName, 'mcp.serverName');
  if (config.mcp.style === 'wrapper') {
    assertNonEmptyString(config.mcp.wrapperTool, 'mcp.wrapperTool');
  } else if (config.mcp.wrapperTool !== undefined) {
    assertNonEmptyString(config.mcp.wrapperTool, 'mcp.wrapperTool');
  }
  if (config.mcp.style === 'prefixed') {
    assertNonEmptyString(config.mcp.toolPrefix, 'mcp.toolPrefix');
  } else if (config.mcp.toolPrefix !== undefined && typeof config.mcp.toolPrefix !== 'string') {
    throw new TypeError("CRITICAL: 'mcp.toolPrefix' must be a string when provided.");
  }
  if (config.mcp.schemaGlob !== undefined && config.mcp.schemaGlob !== null) {
    assertNonEmptyString(config.mcp.schemaGlob, 'mcp.schemaGlob');
  }

  // revision
  assertPlainObject(config.revision, 'revision');
  assertClosedKeys(config.revision, ALLOWED_REVISION_KEYS, 'revision');
  if (!SUPPORTED_REVISION_MODES.includes(config.revision.mode)) {
    throw new Error(
      `CRITICAL: 'revision.mode' must be one of [${SUPPORTED_REVISION_MODES.join(', ')}], got '${String(config.revision.mode)}'.`
    );
  }
  if (config.revision.mode === 'resume') {
    assertNonEmptyString(config.tools.resume, 'tools.resume (required when revision.mode is "resume")');
    assertNonEmptyString(config.revision.handleKey, 'revision.handleKey (required when revision.mode is "resume")');
  } else if (config.revision.handleKey !== undefined) {
    assertNonEmptyString(config.revision.handleKey, 'revision.handleKey');
  }

  // agentFrontmatter
  if (config.agentFrontmatter !== undefined) {
    assertPlainObject(config.agentFrontmatter, 'agentFrontmatter');
    assertClosedKeys(config.agentFrontmatter, ALLOWED_AGENT_FM_KEYS, 'agentFrontmatter');
    if (config.agentFrontmatter.agyFlags !== undefined && typeof config.agentFrontmatter.agyFlags !== 'boolean') {
      throw new TypeError("CRITICAL: 'agentFrontmatter.agyFlags' must be a boolean.");
    }
  }

  if (config.uiTrackerLink !== undefined && config.uiTrackerLink !== null) {
    assertNonEmptyString(config.uiTrackerLink, 'uiTrackerLink');
  }
  if (config.supportsNestedSubagents !== undefined && typeof config.supportsNestedSubagents !== 'boolean') {
    throw new TypeError("CRITICAL: 'supportsNestedSubagents' must be a boolean.");
  }

  return config;
}

/**
 * Formats YAML frontmatter for a protocol file (`skill`, `mdc`, or `rule`).
 * @param {string} format
 * @param {string} name
 * @param {string[]} foldedLines
 * @returns {string}
 */
function buildProtocolFrontmatter(format, name, foldedLines) {
  if (format === 'skill') {
    return [
      '---',
      `name: ${name}`,
      'description: >-',
      ...foldedLines.map((line) => `  ${line}`),
      '---'
    ].join('\n');
  }

  const singleLineDesc = foldedLines.join(' ');
  const quotedDesc = JSON.stringify(singleLineDesc);
  if (format === 'mdc') {
    return [
      '---',
      `description: ${quotedDesc}`,
      'alwaysApply: false',
      '---'
    ].join('\n');
  }

  // 'rule' (e.g. Windsurf .windsurf/rules/<name>.md)
  return [
    '---',
    'trigger: model_decision',
    `description: ${quotedDesc}`,
    '---'
  ].join('\n');
}

/**
 * Formats YAML frontmatter for `provisioner.md` or `stage_orchestrator.md`.
 * @param {'provisioner'|'stage_orchestrator'} agentName
 * @param {Record<string, any>} config
 * @param {(toolName: string) => string} mcpToolRef
 * @returns {string}
 */
function uniqueStrings(items) {
  return Array.from(new Set(items.filter((item) => typeof item === 'string' && item.length > 0)));
}

function buildAgentFrontmatter(agentName, config, mcpToolRef) {
  const isAgy = Boolean(config.agentFrontmatter?.agyFlags);

  if (agentName === 'provisioner') {
    const rawTools = [config.tools.read];
    if (config.mcp.style !== 'wrapper') {
      rawTools.push(mcpToolRef('weave_init'));
    }
    const tools = uniqueStrings(rawTools);
    const lines = [
      '---',
      'name: provisioner',
      'description: Ephemeral workspace provisioner that scaffolds agent directories and initializes weave.md (including instructions_file, inputs, and outputs) via MCP weave_init.',
      `model: ${config.models.fast}`,
      'subagent: true'
    ];
    if (isAgy) {
      lines.push('inheritMcp: true');
      lines.push('inheritCustomizations: false');
      lines.push('commandExecutionPolicy: auto');
    }
    lines.push('tools:');
    for (const t of tools) lines.push(`  - ${t}`);
    lines.push('---');
    return lines.join('\n');
  }

  const coordLabel = config.revision.mode === 'resume' ? 'dispatch/messaging' : 'dispatch/revisions';
  const rawTools = [config.tools.read, config.tools.subagent];
  if (config.tools.wait) {
    rawTools.push(config.tools.wait);
  }
  if (config.revision.mode === 'resume' && config.tools.resume) {
    rawTools.push(config.tools.resume);
  }
  if (config.mcp.style !== 'wrapper') {
    for (const mcpName of ['weave_init', 'weave_discover_agents', 'weave_update', 'weave_read']) {
      rawTools.push(mcpToolRef(mcpName));
    }
  }
  const tools = uniqueStrings(rawTools);

  const lines = [
    '---',
    'name: stage_orchestrator',
    `description: Lean per-stage and cluster sub-orchestrator that runs Two-Phase execution (provisioner, agent discovery, subagent ${coordLabel}, and batch weave_read verification) in an isolated context window.`,
    `model: ${config.models.inherit}`,
    'subagent: true'
  ];
  if (isAgy) {
    lines.push('inheritMcp: true');
    lines.push('inheritCustomizations: true');
    lines.push('commandExecutionPolicy: auto');
  }
  lines.push('tools:');
  for (const t of tools) lines.push(`  - ${t}`);
  lines.push('---');
  return lines.join('\n');
}

/**
 * Builds the complete deterministic template token dictionary for a validated harness config.
 * @param {Record<string, any>} config
 * @returns {Record<string, string>}
 */
export function buildTemplateContext(config) {
  validateHarnessConfig(config);

  const isAgy = Boolean(config.agentFrontmatter?.agyFlags);
  const { targets, models, tools, mcp, revision } = config;
  const workerAgentsDir = targets.workerAgentsDir || targets.agentsDir;
  const prefix = mcp.style === 'prefixed' ? mcp.toolPrefix : '';
  const mcpToolRef = (toolName) =>
    mcp.style === 'wrapper' ? toolName : `${prefix}${toolName}`;

  const readSlash =
    tools.readAlt && tools.readAlt !== tools.read
      ? `\`${tools.read}\` / \`${tools.readAlt}\``
      : `\`${tools.read}\``;
  const altReadSlash =
    tools.readAlt && tools.readAlt !== tools.read
      ? `\`${tools.readAlt}\` / \`${tools.read}\``
      : `\`${tools.read}\``;
  const writeSlash =
    tools.writeAlt && tools.writeAlt !== tools.write
      ? `\`${tools.write}\` / \`${tools.writeAlt}\``
      : `\`${tools.write}\``;
  const primaryAltRead = tools.readAlt || tools.read;
  const primaryAltWrite = tools.writeAlt || tools.write;

  const mcpSignatureContext =
    mcp.style === 'wrapper'
      ? `\`ServerName: "${mcp.serverName}"\``
      : prefix
        ? `\`Server: "${mcp.serverName}", Prefix: "${prefix}"\``
        : `\`Server: "${mcp.serverName}"\``;

  const mcpSchemaRef = mcp.schemaGlob ? `\`${mcp.schemaGlob}\`` : 'MCP server schema files';
  const mcpCallWeaveInit =
    mcp.style === 'wrapper'
      ? `\`${mcp.wrapperTool}\` (\`ServerName: "${mcp.serverName}"\`, \`ToolName: "weave_init"\`)`
      : `\`${mcpToolRef('weave_init')}\``;
  const mcpDirectContainer =
    mcp.style === 'wrapper' ? `\`${mcp.wrapperTool}\`` : `the \`${mcp.serverName}\` MCP tool call`;
  const mcpBatchTool =
    mcp.style === 'wrapper' ? mcp.wrapperTool : mcpToolRef('weave_update');

  const protocolNoun = targets.protocolFormat === 'skill' ? 'skill' : 'rule';
  const protocolFileRef =
    targets.protocolFormat === 'skill'
      ? '`SKILL.md`'
      : targets.protocolFormat === 'mdc'
        ? '`.mdc` rule'
        : 'rule `.md`';

  const instantiationRefPath =
    targets.protocolFormat === 'skill'
      ? 'orchestrator-agent-instantiation/SKILL.md'
      : targets.protocolFormat === 'mdc'
        ? 'orchestrator-agent-instantiation.mdc'
        : 'orchestrator-agent-instantiation.md';
  const executionRefPath =
    targets.protocolFormat === 'skill'
      ? 'orchestrator-agent-execution/SKILL.md'
      : targets.protocolFormat === 'mdc'
        ? 'orchestrator-agent-execution.mdc'
        : 'orchestrator-agent-execution.md';

  const weaveMdLink = '[weave.md](file://<workspace_root>/runs/<context_slug>/weave.md)';
  const uiTrackerSurface = config.uiTrackerLink
    ? `\`${config.uiTrackerLink}\``
    : `\`${weaveMdLink}\``;
  const uiTrackerGateSurface = config.uiTrackerLink
    ? `\`${config.uiTrackerLink}\`, \`${weaveMdLink}\`,`
    : `\`${weaveMdLink}\``;
  const uiTrackerNextStageSurface = config.uiTrackerLink
    ? `\`${config.uiTrackerLink}\` and \`${weaveMdLink}\``
    : `\`${weaveMdLink}\``;
  const uiTrackerExecSurface = config.uiTrackerLink
    ? `\`${config.uiTrackerLink}\` + \`${weaveMdLink}\``
    : `\`${weaveMdLink}\``;
  const orchAnnounceTracker = config.uiTrackerLink
    ? `Output \`${config.uiTrackerLink}\` and \`${weaveMdLink}\` (using forward slashes in the \`file://\` URI) at pipeline start and at the start of every stage.`
    : `Output \`${weaveMdLink}\` (using forward slashes in the \`file://\` URI) at pipeline start and at the start of every stage.`;
  const authoringModelGuidance = isAgy
    ? 'Configure subagents with `flash` (recommended default), `pro`, or `inherit`. **NEVER use `flash_lite`** (fails to invoke `call_mcp_tool` reliably).'
    : `Configure subagents with \`${models.fast}\` (recommended default for lightweight roles) or \`${models.inherit}\` so every worker reliably invokes \`${mcp.serverName}\` MCP tools.`;

  // Provisioner & Stage Orchestrator invocation strings
  const waitTool = tools.wait || null;
  const provisionerInvokeCall = isAgy
    ? `Invoke \`provisioner\` (\`TypeName: "provisioner"\` or \`"weavemx:provisioner"\`, \`Model: "${models.fast}"\`, \`Role: "provisioner"\`)`
    : waitTool
      ? `Invoke \`provisioner\` via \`${tools.subagent}\` (agent \`"provisioner"\`, model \`"${models.fast}"\`, role \`"provisioner"\`) and call \`${waitTool}\` until \`PROVISIONING_COMPLETE\``
      : `Invoke \`provisioner\` via \`${tools.subagent}\` (agent \`"provisioner"\`, model \`"${models.fast}"\`, role \`"provisioner"\`)`;

  const orchDispatchProvisionerHead = isAgy
    ? `Invoke \`TypeName: "provisioner"\` (or \`"weavemx:provisioner"\`), \`Model: "${models.fast}"\`, \`Role: "provisioner"\``
    : waitTool
      ? `Invoke \`provisioner\` via \`${tools.subagent}\` (model \`"${models.fast}"\`, role \`"provisioner"\`) and call \`${waitTool}\` until \`PROVISIONING_COMPLETE\``
      : `Invoke \`provisioner\` via \`${tools.subagent}\` (model \`"${models.fast}"\`, role \`"provisioner"\`)`;

  const orchDispatchStageHead = isAgy
    ? `Invoke \`TypeName: "stage_orchestrator"\` (or \`"weavemx:stage_orchestrator"\`), \`Model: "${models.inherit}"\`, \`Role: "stage_orchestrator_<stage_slug>"\``
    : waitTool
      ? `Invoke \`stage_orchestrator\` via \`${tools.subagent}\` (model \`"${models.inherit}"\`, role \`"stage_orchestrator_<stage_slug>"\`) and call \`${waitTool}\` until \`STAGE_COMPLETED\``
      : `Invoke \`stage_orchestrator\` via \`${tools.subagent}\` (model \`"${models.inherit}"\`, role \`"stage_orchestrator_<stage_slug>"\`)`;

  const stageOrchProtocolBCall = isAgy
    ? `invoke \`stage_orchestrator\` (\`TypeName: "stage_orchestrator"\` or \`"weavemx:stage_orchestrator"\`, \`Model: "${models.inherit}"\`, \`Role: "suborchestrator_<unit_id>"\`, concurrently only if \`execute in parallel\` is declared)`
    : waitTool
      ? `invoke \`stage_orchestrator\` via \`${tools.subagent}\` and await completion via \`${waitTool}\` (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`, concurrently only if \`execute in parallel\` is declared)`
      : `invoke \`stage_orchestrator\` via \`${tools.subagent}\` (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`, concurrently only if \`execute in parallel\` is declared)`;

  const orchProtocolBHead = isAgy
    ? `Invoke \`TypeName: "stage_orchestrator"\` (or \`"weavemx:stage_orchestrator"\`), \`Model: "${models.inherit}"\`, \`Role: "suborchestrator_<unit_id>"\` (**never** \`TypeName: "self"\`, avoiding \`18K–27K\` main-harness prefill bloat; dispatch concurrently only if \`execute in parallel\` is declared)`
    : waitTool
      ? `Invoke \`stage_orchestrator\` via \`${tools.subagent}\` and await \`CLUSTER_COMPLETED\` via \`${waitTool}\` (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`, avoiding main-harness context bloat; dispatch concurrently only if \`execute in parallel\` is declared)`
      : `Invoke \`stage_orchestrator\` via \`${tools.subagent}\` (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`, avoiding main-harness context bloat; dispatch concurrently only if \`execute in parallel\` is declared)`;

  const clusterChildTypeLabel = isAgy ? 'TypeName' : 'Agent';

  // Stateful resume vs stateless disk-backed fallback clauses
  const isSameResumeTool = revision.mode === 'resume' && tools.resume === tools.subagent;
  const resumeActionVerb =
    revision.mode === 'resume'
      ? isSameResumeTool
        ? `resuming via \`${tools.resume}\` (\`resume\`)`
        : `\`${tools.resume}\``
      : `stateless re-dispatch via \`${tools.subagent}\``;

  const stageOrchProtocolADispatch = isAgy
    ? `Invoke each worker via \`${tools.subagent}\` using \`TypeName: "<filename_stem_of_instructions_file>"\` and \`Role: "<agent_id>"\` (omit \`Model\`; never tell a worker to read its own \`instructions_file\`)`
    : waitTool
      ? `Invoke each worker via \`${tools.subagent}\` (and call \`${waitTool}\` to await worker completion) using agent \`"<filename_stem_of_instructions_file>"\` and role \`"<agent_id>"\` (never tell a worker to read its own \`instructions_file\`)`
      : `Invoke each worker via \`${tools.subagent}\` using agent \`"<filename_stem_of_instructions_file>"\` and role \`"<agent_id>"\` (never tell a worker to read its own \`instructions_file\`)`;

  let stageOrchProtocolAPost;
  let stageOrchIdlePreservation;
  let stageOrchModeBDispatch;
  let stageOrchModeBIdle;
  let stageOrchSection3;
  let orchKeepStageIdle;
  let orchProtocolABody;
  let orchProtocolBTail;
  let orchGateRevisionRouting;
  let weaveAgentWakeupTrigger;
  let execRefMultistageItem;
  let execRefProtocolAItems;
  let execRefProtocolBItem1;
  let execRefProtocolBItem2;
  let execRefGateRevision;

  if (revision.mode === 'resume') {
    const handle = revision.handleKey;
    const viaResume = isSameResumeTool
      ? `by resuming via \`${tools.resume}\` (\`resume: "<${handle}>"\`)`
      : waitTool
        ? `via \`${tools.resume}\` (followed by \`${waitTool}\`)`
        : `via \`${tools.resume}\``;
    const freshSpawn = waitTool
      ? `spawn a fresh \`${tools.subagent}\` (followed by \`${waitTool}\`)`
      : `spawn a fresh \`${tools.subagent}\``;
    const awaitAfterPersist = waitTool ? ` and call \`${waitTool}\` to await completion` : '';

    stageOrchProtocolAPost = isAgy
      ? `Immediately persist \`${handle}\` via \`weave_update\` (\`{"dir": "<dir>", "conversation_id": "<${handle}>"}\`). Route intra-stage audit/handoff loops via \`${tools.resume}\` (max declared cycles, default 2) — **Reset Exception**: when the stage guide instructs to \`reset <agent>\` before re-running (e.g. fresh cold-eyes review round), call \`weave_init\` (\`{"dir": "<dir>", "reset": true}\`), spawn a fresh \`${tools.subagent}\` instead of \`${tools.resume}\`, and persist the new \`${handle}\` via \`weave_update\`.`
      : `Immediately persist \`${handle}\` via \`weave_update\` (\`{"dir": "<dir>", "conversation_id": "<${handle}>"}\`)${awaitAfterPersist}. Route intra-stage audit/handoff loops ${viaResume} (max declared cycles, default 2) — **Reset Exception**: when the stage guide instructs to \`reset <agent>\` before re-running (e.g. fresh cold-eyes review round), call \`weave_init\` (\`{"dir": "<dir>", "reset": true}\`), ${freshSpawn} instead of resuming, and persist the new \`${handle}\` via \`weave_update\`.`;

    stageOrchIdlePreservation = tools.manageSubagents
      ? `Leave all child subagents **idle** (NEVER call \`${tools.manageSubagents}\` or \`kill\` any child session, preserving worker conversations for downstream surgical edits).`
      : 'Leave all child subagents **idle** (NEVER terminate or discard child session IDs, preserving worker sessions for downstream surgical edits).';

    stageOrchModeBDispatch = isAgy
      ? `Dispatch each child via \`${tools.subagent}\` (\`TypeName: "<child_type>"\`, \`Role: "<child_id>"\`, omit \`Model\`, pass \`Assigned Working Directory: <child_wd>/\`, \`Runtime Parameters:\` with \`context_slug\` + unit params, and local \`Required Output:\` if non-empty), immediately persist \`${handle}\` via \`weave_update\` (\`{"dir": "<child_wd>", "conversation_id": "<${handle}>"}\`), and route audit revisions via \`${tools.resume}\` (max 2 cycles; if instructed to \`reset <child>\` for a fresh round, call \`weave_init({"dir": "<child_wd>", "reset": true})\`, spawn a fresh \`${tools.subagent}\`, and persist the new \`${handle}\`).`
      : `Dispatch each child via \`${tools.subagent}\` (agent \`"<child_type>"\`, role \`"<child_id>"\`, pass \`Assigned Working Directory: <child_wd>/\`, \`Runtime Parameters:\` with \`context_slug\` + unit params, and local \`Required Output:\` if non-empty), immediately persist \`${handle}\` via \`weave_update\` (\`{"dir": "<child_wd>", "conversation_id": "<${handle}>"}\`)${waitTool ? `, call \`${waitTool}\` to await child completion` : ''}, and route audit revisions ${viaResume} (max 2 cycles; if instructed to \`reset <child>\` for a fresh round, call \`weave_init({"dir": "<child_wd>", "reset": true})\`, ${freshSpawn}, and persist the new \`${handle}\`).`;

    stageOrchModeBIdle = tools.manageSubagents
      ? 'leave all children idle (never `kill`)'
      : 'leave all children idle';

    stageOrchSection3 = isAgy
      ? [
          `## 3. Surgical Revision Resume (\`${tools.resume}\`) & Reset Exception`,
          '',
          `When resumed via \`${tools.resume}\` with revision feedback (e.g. from a Root Orchestrator User Review Gate), retrieve the target worker's \`conversation_id\` (from session memory or \`weave_read\` / \`weave_discover_agents\`), forward feedback via \`${tools.resume}\` (never spawn duplicate workers — **exception**: if instructed to \`reset <agent>\` for a fresh review round, call \`weave_init({"dir": "<dir>", "reset": true})\`, spawn a fresh \`${tools.subagent}\`, and persist the new \`${handle}\` via \`weave_update\`), run any required peer re-audit loop, re-verify via \`weave_read\`, and return the 1-line \`STAGE_COMPLETED\` or \`CLUSTER_COMPLETED\` ack.`
        ].join('\n')
      : [
          `## 3. Surgical Revision Resume (\`${tools.resume}\`) & Reset Exception`,
          '',
          `When resumed via \`${tools.resume}\` with revision feedback (e.g. from a Root Orchestrator User Review Gate), retrieve the target worker's session handle (\`${handle}\` / \`conversation_id\` from session memory or \`weave_read\` / \`weave_discover_agents\`), forward feedback ${viaResume} (never spawn duplicate workers — **exception**: if instructed to \`reset <agent>\` for a fresh review round, call \`weave_init({"dir": "<dir>", "reset": true})\`, ${freshSpawn}, and persist the new \`${handle}\` via \`weave_update\`), run any required peer re-audit loop, re-verify via \`weave_read\`, and return the 1-line \`STAGE_COMPLETED\` or \`CLUSTER_COMPLETED\` ack.`
        ].join('\n');

    orchKeepStageIdle = tools.manageSubagents
      ? `**Keep \`stage_orchestrator\` Idle (Never \`kill\`)**: Once a stage finishes, leave its \`stage_orchestrator\` session **idle** (zero token cost). **NEVER** call \`${tools.manageSubagents}\` (\`kill\` or \`kill_all\`)—killing a \`stage_orchestrator\` also kills its descendant worker conversations, breaking downstream surgical \`${tools.resume}\` revisions.`
      : `**Keep \`stage_orchestrator\` Idle**: Once a stage finishes, leave its \`stage_orchestrator\` session **idle** (zero token cost). **NEVER** discard its session handle—preserving descendant worker sessions for downstream surgical ${resumeActionVerb} revisions.`;

    orchProtocolABody = isAgy
      ? `Dispatch via \`${tools.subagent}\` using \`TypeName: "<filename_stem_of_instructions_file>"\` and \`Role: "<agent_id>"\` (omit \`Model\`; never tell the worker to read its own \`instructions_file\`), passing \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` (including \`context_slug\`), and local-only \`Required Output:\` (omit if \`outputs\` is empty). Immediately persist \`${handle}\` via \`weave_update\`: \`{"dir": "<dir>", "conversation_id": "<${handle}>"}\` (omit \`status\`). For revisions, resume via \`${tools.resume}\` unless \`## Execution\` instructs to \`reset <agent>\` for a fresh round — in which case call \`weave_init({"dir": "<dir>", "reset": true})\`, spawn a fresh \`${tools.subagent}\`, and persist the new \`${handle}\` via \`weave_update\`.`
      : `Dispatch via \`${tools.subagent}\` using agent \`"<filename_stem_of_instructions_file>"\` and role \`"<agent_id>"\` (never tell the worker to read its own \`instructions_file\`), passing \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` (including \`context_slug\`), and local-only \`Required Output:\` (omit if \`outputs\` is empty). Immediately persist \`${handle}\` via \`weave_update\`: \`{"dir": "<dir>", "conversation_id": "<${handle}>"}\` (omit \`status\`)${awaitAfterPersist}. For revisions, resume ${viaResume} unless \`## Execution\` instructs to \`reset <agent>\` for a fresh round — in which case call \`weave_init({"dir": "<dir>", "reset": true})\`, ${freshSpawn}, and persist the new \`${handle}\` via \`weave_update\`.`;

    orchProtocolBTail = tools.manageSubagents
      ? 'Wait for `CLUSTER_COMPLETED` and keep the cluster `stage_orchestrator` session idle (never `kill`).'
      : 'Wait for `CLUSTER_COMPLETED` and keep the cluster `stage_orchestrator` session idle.';

    orchGateRevisionRouting = isAgy
      ? `route feedback via \`${tools.resume}\` to the idle \`stage_orchestrator\` for \`<stage_slug>\`—or, in stageless mode or when no live \`stage_orchestrator\` handle is in session context (e.g. post-compaction or post-run edits), recover the target worker's persisted \`conversation_id\` from disk via \`weave_read\` / \`weave_discover_agents\` (\`filter_status: "completed"\`) and message it directly (never spawn duplicates)`
      : config.supportsNestedSubagents === false
        ? `recover the target worker's persisted \`conversation_id\` / \`${handle}\` (from session memory or on disk via \`weave_read\` / \`weave_discover_agents\` with \`filter_status: "completed"\`) and route feedback ${viaResume} directly to that worker (never spawn duplicates)`
        : `route feedback ${viaResume} to the idle \`stage_orchestrator\` for \`<stage_slug>\`—or, in stageless mode or when no live \`stage_orchestrator\` handle is in session context (e.g. post-compaction or post-run edits), recover the target worker's persisted \`conversation_id\` / \`${handle}\` from disk via \`weave_read\` / \`weave_discover_agents\` (\`filter_status: "completed"\`) and resume it directly (never spawn duplicates)`;

    weaveAgentWakeupTrigger = isSameResumeTool
      ? `\`${tools.resume}\` (\`resume\`)`
      : `\`${tools.resume}\` resume`;

    execRefMultistageItem = isAgy
      ? `The Root Orchestrator stays thin by delegating each stage (\`S1..SN\`) via \`${tools.subagent}\` to \`TypeName: "stage_orchestrator"\` (or \`"weavemx:stage_orchestrator"\`), \`Model: "${models.inherit}"\`, \`Role: "stage_orchestrator_<stage_slug>"\` (\`Mode: stage\`, passing \`Stage Guide\`, \`Stage Directory\`, \`Context Slug\`, and \`Runtime Parameters\`). Keep every completed \`stage_orchestrator\` session **idle** (never \`kill\` via \`${tools.manageSubagents}\`, preserving child worker conversations for surgical \`${tools.resume}\` edits).`
      : `The Root Orchestrator stays thin by delegating each stage (\`S1..SN\`) via \`${tools.subagent}\`${waitTool ? ` (followed by \`${waitTool}\`)` : ''} to \`stage_orchestrator\` (model \`"${models.inherit}"\`, role \`"stage_orchestrator_<stage_slug>"\`, \`Mode: stage\`, passing \`Stage Guide\`, \`Stage Directory\`, \`Context Slug\`, and \`Runtime Parameters\`). Keep every completed \`stage_orchestrator\` session **idle** (preserving child worker sessions for surgical ${resumeActionVerb} edits).`;

    execRefProtocolAItems = isAgy
      ? [
          `1. Dispatch via \`${tools.subagent}\` (\`TypeName: "<stem_of_instructions_file>"\`, \`Role: "<agent_id>"\`, omit \`Model\`, pass \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` with \`context_slug\`, and local-only \`Required Output:\` if \`outputs\` is non-empty).`,
          `2. Immediately persist \`${handle}\` via \`weave_update\`: \`{"dir": "<dir>", "conversation_id": "<${handle}>"}\` (omit \`status\`).`
        ].join('\n')
      : [
          `1. Dispatch via \`${tools.subagent}\` (agent \`"<stem_of_instructions_file>"\`, role \`"<agent_id>"\`, pass \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` with \`context_slug\`, and local-only \`Required Output:\` if \`outputs\` is non-empty).`,
          `2. Immediately persist \`${handle}\` via \`weave_update\`: \`{"dir": "<dir>", "conversation_id": "<${handle}>"}\` (omit \`status\`)${waitTool ? `, then call \`${waitTool}\` to await worker completion` : ''}.`
        ].join('\n');

    execRefProtocolBItem1 = isAgy
      ? `Discover cluster child agents (\`filter_status: "initialized"\`), then invoke \`TypeName: "stage_orchestrator"\` (or \`"weavemx:stage_orchestrator"\`), \`Model: "${models.inherit}"\`, \`Role: "suborchestrator_<unit_id>"\` (**never** \`TypeName: "self"\`, avoiding \`18K–27K\` main-harness prefill bloat; dispatch concurrently only if \`execute in parallel\` is specified).`
      : `Discover cluster child agents (\`filter_status: "initialized"\`), then invoke \`stage_orchestrator\` via \`${tools.subagent}\`${waitTool ? ` and await \`CLUSTER_COMPLETED\` via \`${waitTool}\`` : ''} (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`; dispatch concurrently only if \`execute in parallel\` is specified).`;

    execRefProtocolBItem2 = isAgy
      ? `Pass \`Mode: cluster\`, \`Unit ID: <unit_id>\`, \`Context Slug: <context_slug>\`, and the ordered list of pre-initialized children (\`<child_id>\`, \`TypeName\`, \`WD\`, \`Params\`, local \`Output\`). \`stage_orchestrator\` enforces shared \`runs/<context_slug>/\` scoping, zero self/root \`weave.md\` writes, sequential child dispatch + immediate \`conversation_id\` persistence, \`${tools.resume}\` revision loops (max 2 cycles), single batch \`weave_read\` (\`dirs: [...]\`, \`expected_status: "completed"\`), idle child preservation (never \`kill\`), and a 1-line \`CLUSTER_COMPLETED\` ack.`
      : `Pass \`Mode: cluster\`, \`Unit ID: <unit_id>\`, \`Context Slug: <context_slug>\`, and the ordered list of pre-initialized children (\`<child_id>\`, \`Agent\`, \`WD\`, \`Params\`, local \`Output\`). \`stage_orchestrator\` enforces shared \`runs/<context_slug>/\` scoping, zero self/root \`weave.md\` writes, sequential child dispatch + session persistence, ${resumeActionVerb} revision loops (max 2 cycles), single batch \`weave_read\` (\`dirs: [...]\`, \`expected_status: "completed"\`), idle child preservation, and a 1-line \`CLUSTER_COMPLETED\` ack.`;

    execRefGateRevision = isAgy
      ? `route revisions via \`${tools.resume}\` to the idle \`stage_orchestrator\` or persisted worker \`conversation_id\` (\`status: "<stage_slug>/in_progress/iteration_<N>"\`)`
      : `route revisions ${viaResume} to the idle \`stage_orchestrator\` or persisted worker session (\`status: "<stage_slug>/in_progress/iteration_<N>"\`)`;
  } else {
    // Stateless disk-backed revision fallback (e.g. Cursor)
    const viaSubagent = waitTool
      ? `\`${tools.subagent}\` (followed by \`${waitTool}\`)`
      : `\`${tools.subagent}\``;

    stageOrchProtocolAPost = `Stateless revision fallback: when an intra-stage audit/handoff loop requires revisions (max declared cycles, default 2), re-dispatch the worker via ${viaSubagent} in the same \`Assigned Working Directory: <dir>/\` with the critique bullets so it updates its on-disk deliverables and \`weave.md\` in place — **Reset Exception**: when the stage guide instructs to \`reset <agent>\` before re-running (e.g. fresh cold-eyes review round), call \`weave_init\` (\`{"dir": "<dir>", "reset": true}\`) first to wipe prior artifacts while preserving static config, then spawn a fresh ${viaSubagent}.`;

    stageOrchIdlePreservation =
      'Preserve all child working directories and `weave.md` manifests on disk so downstream surgical revisions can re-enter existing sandboxes without re-provisioning.';

    stageOrchModeBDispatch = `Dispatch each child via ${viaSubagent} (agent \`"<child_type>"\`, role \`"<child_id>"\`, pass \`Assigned Working Directory: <child_wd>/\`, \`Runtime Parameters:\` with \`context_slug\` + unit params, and local \`Required Output:\` if non-empty), and route audit revisions via stateless disk-backed re-dispatch into \`<child_wd>/\` (max 2 cycles; if instructed to \`reset <child>\` for a fresh round, call \`weave_init({"dir": "<child_wd>", "reset": true})\` first).`;

    stageOrchModeBIdle = 'preserve all child working directories on disk';

    stageOrchSection3 = [
      `## 3. Surgical Revision Fallback (Stateless Disk-Backed Re-Dispatch via \`${tools.subagent}\`) & Reset Exception`,
      '',
      `When re-dispatched via \`${tools.subagent}\` with revision feedback (e.g. from a Root Orchestrator User Review Gate), inspect the stage's existing worker workspaces via \`weave_read\` / \`weave_discover_agents\`, re-dispatch ONLY the target worker in its existing \`<dir>/\` CWD with the revision bullets so it updates deliverables on disk in place (never create duplicate worker folders; if instructed to \`reset <agent>\` for a fresh review round, call \`weave_init({"dir": "<dir>", "reset": true})\` before spawning a fresh ${viaSubagent}), run any required peer re-audit loop, re-verify via \`weave_read\`, and return the 1-line \`STAGE_COMPLETED\` or \`CLUSTER_COMPLETED\` ack.`
    ].join('\n');

    orchKeepStageIdle =
      '**Preserve Stage Sandboxes for Stateless Revisions**: Once a stage finishes, keep all `runs/<context_slug>/<stage_slug>/agents/*` directories and `weave.md` manifests intact on disk so downstream surgical edits can re-dispatch into existing worker sandboxes without re-provisioning.';

    orchProtocolABody = `Dispatch via ${viaSubagent} using agent \`"<filename_stem_of_instructions_file>"\` and role \`"<agent_id>"\` (never tell the worker to read its own \`instructions_file\`), passing \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` (including \`context_slug\`), and local-only \`Required Output:\` (omit if \`outputs\` is empty). For revisions, re-dispatch the worker in the same \`<dir>/\` CWD so it updates on-disk artifacts in place (or call \`weave_init({"dir": "<dir>", "reset": true})\` first if \`## Execution\` instructs to \`reset <agent>\` for a fresh round).`;

    orchProtocolBTail =
      'Wait for `CLUSTER_COMPLETED` and keep all cluster child directories intact on disk.';

    orchGateRevisionRouting = config.supportsNestedSubagents === false
      ? `route feedback via stateless disk-backed fallback by re-dispatching the target worker via ${viaSubagent} in its existing \`<dir>/\` CWD (discovered via \`weave_read\` / \`weave_discover_agents\` with \`filter_status: "completed"\`) so it updates deliverables on disk in place`
      : `route feedback via stateless disk-backed fallback by re-dispatching \`stage_orchestrator\` for \`<stage_slug>\` via ${viaSubagent} (or re-dispatching the target worker directly in its existing \`<dir>/\` CWD discovered via \`weave_read\` / \`weave_discover_agents\` with \`filter_status: "completed"\` so it updates deliverables on disk in place)`;

    weaveAgentWakeupTrigger = `stateless re-dispatch via \`${tools.subagent}\``;

    execRefMultistageItem = `The Root Orchestrator stays thin by delegating each stage (\`S1..SN\`) via ${viaSubagent} to \`stage_orchestrator\` (model \`"${models.inherit}"\`, role \`"stage_orchestrator_<stage_slug>"\`, \`Mode: stage\`, passing \`Stage Guide\`, \`Stage Directory\`, \`Context Slug\`, and \`Runtime Parameters\`). Keep all completed stage directories intact on disk for stateless surgical revisions.`;

    execRefProtocolAItems = [
      `1. Dispatch via ${viaSubagent} (agent \`"<stem_of_instructions_file>"\`, role \`"<agent_id>"\`, pass \`Assigned Working Directory: <dir>/\`, \`Runtime Parameters:\` with \`context_slug\`, and local-only \`Required Output:\` if \`outputs\` is non-empty).`,
      `2. Stateless revisions: re-dispatch the target worker via ${viaSubagent} in the same \`<dir>/\` CWD so it updates existing deliverables and \`weave.md\` on disk in place.`
    ].join('\n');

    execRefProtocolBItem1 = `Discover cluster child agents (\`filter_status: "initialized"\`), then invoke \`stage_orchestrator\` via ${viaSubagent} (model \`"${models.inherit}"\`, role \`"suborchestrator_<unit_id>"\`; dispatch concurrently only if \`execute in parallel\` is specified).`;

    execRefProtocolBItem2 = `Pass \`Mode: cluster\`, \`Unit ID: <unit_id>\`, \`Context Slug: <context_slug>\`, and the ordered list of pre-initialized children (\`<child_id>\`, \`Agent\`, \`WD\`, \`Params\`, local \`Output\`). \`stage_orchestrator\` enforces shared \`runs/<context_slug>/\` scoping, zero self/root \`weave.md\` writes, sequential child dispatch, stateless disk-backed revision loops (max 2 cycles), single batch \`weave_read\` (\`dirs: [...]\`, \`expected_status: "completed"\`), on-disk sandbox preservation, and a 1-line \`CLUSTER_COMPLETED\` ack.`;

    execRefGateRevision = `route revisions via stateless disk-backed re-dispatch (${viaSubagent}) into \`stage_orchestrator\` or the existing worker \`<dir>/\` CWD (\`status: "<stage_slug>/in_progress/iteration_<N>"\`)`;
  }

  const weaveAgentIntroLine =
    mcp.style === 'wrapper'
      ? `All status lifecycle operations use \`${mcp.wrapperTool}\` with \`ServerName: "${mcp.serverName}"\`, where \`dir\` is strictly the **absolute path** to your assigned working directory.`
      : `All status lifecycle operations use the \`${mcp.serverName}\` MCP tools (\`${mcpToolRef('weave_verify')}\`, \`${mcpToolRef('weave_update')}\`), where \`dir\` is strictly the **absolute path** to your assigned working directory.`;

  const authoringHarnessLabel = isAgy ? 'Antigravity' : config.displayName;
  const workerMcpToolLines =
    mcp.style === 'wrapper'
      ? []
      : [`  - ${mcpToolRef('weave_verify')}`, `  - ${mcpToolRef('weave_update')}`];
  const workerSkillLines =
    targets.protocolFormat === 'skill' ? ['skills:', '  - weave-agent'] : [];
  const builtinToolSummary = uniqueStrings([tools.read, tools.write, tools.shell]).join(', ');

  const authoringAgentFrontmatterBlock = isAgy
    ? [
        '---',
        'name: <agent_name>',
        'description: <agent_description>',
        'model: <flash | pro | inherit> # NEVER use flash_lite',
        'subagent: true',
        'inheritCustomizations: true',
        'inheritMcp: true',
        'skills:',
        '  - weave-agent',
        'tools:',
        '  - view_file',
        '  - <builtin_tool> # Built-in tools ONLY: view_file, write_to_file, search_web, run_command',
        '---'
      ].join('\n')
    : [
        '---',
        'name: <agent_name>',
        'description: <agent_description>',
        `model: <${models.fast} | ${models.inherit}>`,
        'subagent: true',
        ...workerSkillLines,
        'tools:',
        `  - ${tools.read}`,
        `  - <builtin_tool> # Built-in tools (${builtinToolSummary})`,
        ...workerMcpToolLines,
        '---'
      ].join('\n');

  const supportsNested = config.supportsNestedSubagents !== false;
  const normProtocolsDir = targets.protocolsDir.replace(/\\/g, '/');
  const weaveAgentRulePath = targets.protocolFormat === 'mdc'
    ? `${normProtocolsDir}/weave-agent.mdc`
    : `${normProtocolsDir}/weave-agent.md`;

  const authoringAgentToolsConstraint = isAgy
    ? 'Always include `view_file` (required to load the `weave-agent` skill and read declared `inputs`), plus only the additional built-in tools required by the role (omit `run_command` unless shell execution is needed). **NEVER** list `call_mcp_tool` or `weave__*` in `tools:` (`inheritMcp: true` grants MCP access automatically).'
    : targets.protocolFormat !== 'skill'
      ? `Always include \`${tools.read}\` (required to read \`<workspace_root>/${weaveAgentRulePath}\` and declared \`inputs\`), plus only the additional built-in tools required by the role (omit \`${tools.shell}\` unless shell execution is needed)${mcp.style === 'wrapper' ? '' : `, along with \`${mcpToolRef('weave_verify')}\` and \`${mcpToolRef('weave_update')}\``}.`
      : tools.shell === tools.read
        ? `Always include \`${tools.read}\` (required to load the \`weave-agent\` ${protocolNoun} and read declared \`inputs\`), plus only the additional built-in tools required by the role (such as \`${tools.write}\` when file edits are needed)${mcp.style === 'wrapper' ? '' : `, along with \`${mcpToolRef('weave_verify')}\` and \`${mcpToolRef('weave_update')}\``}.`
        : `Always include \`${tools.read}\` (required to load the \`weave-agent\` ${protocolNoun} and read declared \`inputs\`), plus only the additional built-in tools required by the role (omit \`${tools.shell}\` unless shell execution is needed)${mcp.style === 'wrapper' ? '' : `, along with \`${mcpToolRef('weave_verify')}\` and \`${mcpToolRef('weave_update')}\``}.`;

  const authoringAgentBindingStatement = targets.protocolFormat === 'skill'
    ? `Operate as a WeaveMX agent. You MUST use the \`weave-agent\` ${protocolNoun} to manage your status and lifecycle at every step.`
    : `Operate as a WeaveMX agent. You MUST read and follow \`<workspace_root>/${weaveAgentRulePath}\` (the \`weave-agent\` ${protocolNoun}) to manage your status and lifecycle at every step.`;

  const authoringAgentZeroBoilerplate = isAgy
    ? 'Never write `call_mcp_tool` instructions or JSON schemas in agent definitions; `weave-agent` handles all status tool calls automatically.'
    : `Never write raw \`${mcp.serverName}\` MCP tool call instructions or JSON schemas in agent definitions; \`weave-agent\` handles all status tool calls automatically.`;

  const authoringAgentExampleAFrontmatter = isAgy
    ? [
        '---',
        'name: stage1_writer',
        'description: Writes age-calibrated articles for assigned topics',
        'model: flash',
        'subagent: true',
        'inheritCustomizations: true',
        'inheritMcp: true',
        'skills:',
        '  - weave-agent',
        'tools:',
        '  - view_file',
        '  - write_to_file',
        '---'
      ].join('\n')
    : [
        '---',
        'name: stage1_writer',
        'description: Writes age-calibrated articles for assigned topics',
        `model: ${models.fast}`,
        'subagent: true',
        ...workerSkillLines,
        'tools:',
        ...uniqueStrings([tools.read, tools.write]).map((t) => `  - ${t}`),
        ...workerMcpToolLines,
        '---'
      ].join('\n');

  const authoringAgentExampleBFrontmatter = isAgy
    ? [
        '---',
        'name: stage2_illustrator',
        'description: Generates an illustration from the markdown image placeholder',
        'model: flash',
        'subagent: true',
        'inheritCustomizations: true',
        'inheritMcp: true',
        'skills:',
        '  - weave-agent',
        'tools:',
        '  - view_file',
        '  - generate_image',
        '  - run_command',
        '---'
      ].join('\n')
    : [
        '---',
        'name: stage2_illustrator',
        'description: Generates an illustration from the markdown image placeholder',
        `model: ${models.fast}`,
        'subagent: true',
        ...workerSkillLines,
        'tools:',
        ...uniqueStrings([tools.read, tools.shell]).map((t) => `  - ${t}`),
        ...workerMcpToolLines,
        '---'
      ].join('\n');

  const isMdcTrigger = targets.protocolFormat === 'mdc';
  const isClaudeCode = config.id === 'claude-code';
  const isCodexStyleSkillTrigger = !isAgy && !isClaudeCode && targets.protocolFormat === 'skill';
  const authoringTriggerRulesDir = isAgy
    ? '.agent/rules'
    : isClaudeCode
      ? '.claude/rules'
      : isCodexStyleSkillTrigger
        ? '.'
        : normProtocolsDir;
  const triggerFileName = isMdcTrigger
    ? 'orchestrator_trigger.mdc'
    : isCodexStyleSkillTrigger
      ? 'AGENTS.md'
      : 'orchestrator_trigger.md';
  const authoringTriggerArtifactLine = isAgy
    ? '1. `orchestrator_trigger.md` (workspace trigger rule for `.agent/rules/`)'
    : isCodexStyleSkillTrigger
      ? '1. `AGENTS.md` (always-on workspace trigger instructions at repository root)'
      : `1. \`${triggerFileName}\` (workspace trigger rule for \`${authoringTriggerRulesDir}/\`)`;
  const authoringTriggerSectionHeading = `## 🎯 1. Workspace Trigger Rule (\`${triggerFileName}\`)`;
  const authoringTriggerTemplateHeading = `### Trigger Rule Template (\`${triggerFileName}\`)`;
  const authoringTriggerTemplateFrontmatter = isAgy || (!isMdcTrigger && targets.protocolFormat === 'rule')
    ? '---\ntrigger: always_on\n---\n\n'
    : isMdcTrigger
      ? '---\ndescription: "Always-on workspace trigger rule for routing pipeline execution and revision requests"\nalwaysApply: true\n---\n\n'
      : '';
  const authoringTriggerStageDelegationNote = supportsNested
    ? 'delegate each stage to `stage_orchestrator` so only that stage\'s sub-orchestrator reads its assigned guide'
    : 'execute stages sequentially from the Root Orchestrator, reading only the active stage\'s `orchestrator/<stage_slug>.md` guide when entering that stage';

  const authoringOrchTriggerMoveSection = isAgy
    ? [
        'Because Antigravity blocks writing directly to `.agent/rules/`, write `orchestrator_trigger.md` to the workspace root and include this `[!CAUTION]` alert in your final chat response:',
        '',
        '```markdown',
        '> [!CAUTION]',
        '> 🔴 **IMPORTANT — MANUAL STEP REQUIRED TO ACTIVATE PIPELINE**',
        '> Move `orchestrator_trigger.md` into `.agent/rules/orchestrator_trigger.md`:',
        '> ```bash',
        '> mkdir -p .agent/rules && cp -f orchestrator_trigger.md .agent/rules/orchestrator_trigger.md',
        '> ```',
        '> *(Windows PowerShell)*:',
        '> ```powershell',
        '> New-Item -ItemType Directory -Force -Path .agent/rules | Out-Null; Copy-Item -Force orchestrator_trigger.md .agent/rules/orchestrator_trigger.md',
        '> ```',
        '```'
      ].join('\n')
    : isCodexStyleSkillTrigger
      ? 'Write or append the trigger section below into `AGENTS.md` at the workspace root so OpenAI Codex loads the pipeline routing rules automatically on every session:'
      : [
          `Install \`${triggerFileName}\` into \`${authoringTriggerRulesDir}/${triggerFileName}\` so ${config.displayName} activates workspace trigger routing automatically:`,
          '',
          '```bash',
          `mkdir -p ${authoringTriggerRulesDir} && cp -f ${triggerFileName} ${authoringTriggerRulesDir}/${triggerFileName}`,
          '```'
        ].join('\n');

  const orchSection3Block = supportsNested
    ? [
        '## 3. Multi-Stage Execution: Per-Stage Delegation to `stage_orchestrator`',
        '',
        'In multi-stage pipelines (`orchestrator.md` + `orchestrator/<stage_file>.md`), the Root Orchestrator **never** runs `provisioner` or stage workers directly. Instead, for each stage `S1..SN`:',
        `1. **Dispatch \`stage_orchestrator\`**: ${orchDispatchStageHead}:`,
        '   ```markdown',
        '   Mode: stage',
        '   Stage Guide: <absolute_path_to_stage_md>',
        '   Stage Directory: <workspace_root>/runs/<context_slug>/<stage_slug>',
        '   Context Slug: <context_slug>',
        '',
        '   Runtime Parameters:',
        '   - <param_name>: <param_value>',
        '   ```',
        '2. **Await 1-Line Stage Ack & Batch Verify**: Wait reactively for `STAGE_COMPLETED: <stage_slug> | ...` (if `STAGE_BLOCKED`, immediately transition master `weave.md` to `<stage_slug>/blocked` and halt). Confirm stage deliverables in a single `weave_read` call (`{"stage_dir": "<workspace_root>/runs/<context_slug>/<stage_slug>", "expected_status": "completed"}`).',
        `3. ${orchKeepStageIdle}`,
        '4. **Handle Gate & Advance**: Run Section 5\'s User Review Gate (if declared on the stage) and Stage Advance.'
      ].join('\n')
    : [
        '## 3. Multi-Stage Execution: Sequential Per-Stage Execution (Single-Level Subagent Host)',
        '',
        `Because ${config.displayName} custom subagents cannot spawn nested child subagents, the Root Orchestrator executes each stage \`S1..SN\` directly (reading **only** the active stage's \`orchestrator/<stage_file>.md\` guide upon entering that stage rather than preloading all stage guides up front):`,
        '1. **Load Active Stage Guide Only**: Read `orchestrator/<stage_file>.md` for the current stage `<stage_slug>`.',
        `2. **Run Phase 1 (\`provisioner\`) & Phase 2 (Workers) Directly**: Execute Section 4's Phase 1 (\`provisioner\` targeting \`<workspace_root>/runs/<context_slug>/<stage_slug>\`) and Phase 2 (worker dispatch via \`${tools.subagent}\`) directly from the Root Orchestrator.`,
        '3. **Batch Verify Stage Completion**: Confirm stage deliverables in a single `weave_read` call (`{"stage_dir": "<workspace_root>/runs/<context_slug>/<stage_slug>", "expected_status": "completed"}`).',
        '4. **Handle Gate & Advance**: Run Section 5\'s User Review Gate (if declared on the stage) and Stage Advance.'
      ].join('\n');

  const orchSection4Intro = supportsNested
    ? 'Used directly by the Root Orchestrator **only** in single-file stageless pipelines (no `orchestrator/*.md` stage guides), and executed internally by `stage_orchestrator` inside staged runs:'
    : `Used directly by the Root Orchestrator in single-file stageless pipelines and for per-stage Phase 1 & Phase 2 execution in ${config.displayName} (where custom subagents cannot spawn nested child subagents):`;

  const authoringOrchIdleResumeNote = isAgy
    ? '(kept idle upon completion—never `kill`ed—so child worker conversations remain alive for surgical `send_message` edits)'
    : !supportsNested
      ? `(executed stage-by-stage from the Root Orchestrator because ${config.displayName} custom subagents cannot spawn nested subagents)`
      : revision.mode === 'resume'
        ? `(kept idle upon completion so child worker sessions remain alive for surgical ${resumeActionVerb} edits)`
        : '(preserving completed stage directories on disk so child worker sandboxes remain intact for surgical stateless revisions)';

  const authoringOrchZeroCopyGate = isAgy
    ? '**Zero-Copy User Review Gates**: **Never** instruct the orchestrator to call `read_file` + `write_file` to copy or rewrite full stage deliverables through LLM context (into `<appDataDir>/brain/...` or chat) at review gates. Declare only the promoted deliverable name (e.g. `Present <NN>_<stage_output>.md for approval via WeaveMX and a direct ${RUN_DIR} link`); at runtime, the orchestrator surfaces `[WeaveMX](sidecar://weavemx/panel/)`, `[weave.md](file://<workspace_root>/runs/<context_slug>/weave.md)`, and a clickable `${RUN_DIR}/<NN>_<stage_output>.md` link (or uses zero-token Node.js `mirror_to` if an external mirror path is explicitly required).'
    : `**Zero-Copy User Review Gates**: **Never** instruct the orchestrator to call \`${primaryAltRead}\` + \`${primaryAltWrite}\` to copy or rewrite full stage deliverables through LLM context into scratch artifacts or chat at review gates. Declare only the promoted deliverable name (e.g. \`Present <NN>_<stage_output>.md for approval via WeaveMX and a direct \${RUN_DIR} link\`); at runtime, the orchestrator surfaces ${uiTrackerGateSurface} and a clickable \`\${RUN_DIR}/<NN>_<stage_output>.md\` link (or uses zero-token Node.js \`mirror_to\` if an external mirror path is explicitly required).`;

  const authoringOrchRevisionVsReset = isAgy
    ? '**In-Place Revisions vs. Stateless Reset Rounds**: Default to `send_message` to the existing `<agent_id>` (with a max iteration cap, e.g. max 2 cycles) for stateful workers such as writers that need prior context to apply patches. For stateless / cold-eyes review rounds (e.g. reviewers, critics, or auditors that should evaluate a revised artifact without Round 1 bias), explicitly instruct `reset <agent_id>` before re-running it in `## Execution` (e.g. *"reset reviewer before Round 2"*). At runtime, the orchestrator calls `weave_init({"dir": "<abs_agent_dir>", "reset": true})` (wiping prior deliverables and scratch files while preserving `instructions_file`, `inputs`, and `outputs`), spawns a fresh `invoke_subagent` instead of `send_message`, and persists the new `conversation_id`.'
    : revision.mode === 'resume'
      ? `**In-Place Revisions vs. Stateless Reset Rounds**: Default to ${resumeActionVerb} to the existing \`<agent_id>\` (with a max iteration cap, e.g. max 2 cycles) for stateful workers such as writers that need prior context to apply patches. For stateless / cold-eyes review rounds (e.g. reviewers, critics, or auditors that should evaluate a revised artifact without Round 1 bias), explicitly instruct \`reset <agent_id>\` before re-running it in \`## Execution\` (e.g. *"reset reviewer before Round 2"*). At runtime, the orchestrator calls \`weave_init({"dir": "<abs_agent_dir>", "reset": true})\` (wiping prior deliverables and scratch files while preserving \`instructions_file\`, \`inputs\`, and \`outputs\`), spawns a fresh \`${tools.subagent}\` instead of resuming, and persists the new \`${revision.handleKey}\`.`
      : `**In-Place Revisions vs. Stateless Reset Rounds**: Default to stateless disk-backed re-dispatch via \`${tools.subagent}\` into the existing \`<agent_id>\` working directory (with a max iteration cap, e.g. max 2 cycles) for workers such as writers that update prior deliverables in place. For clean-slate / cold-eyes review rounds (e.g. reviewers, critics, or auditors that should evaluate a revised artifact without Round 1 scratch artifacts), explicitly instruct \`reset <agent_id>\` before re-running it in \`## Execution\` (e.g. *"reset reviewer before Round 2"*). At runtime, the orchestrator calls \`weave_init({"dir": "<abs_agent_dir>", "reset": true})\` (wiping prior deliverables and scratch files while preserving \`instructions_file\`, \`inputs\`, and \`outputs\`) before spawning a fresh \`${tools.subagent}\`.`;

  const authoringTemplateRouteFeedback = isAgy
    ? 'via `send_message`'
    : revision.mode === 'resume'
      ? isSameResumeTool
        ? `by ${resumeActionVerb}`
        : `via ${resumeActionVerb}`
      : `via \`${tools.subagent}\` in its existing working directory`;

  const authoringRevisionResearchDispatch = isAgy
    ? 'batch-dispatch a dedicated read-only `research` subagent (`TypeName: "research"`, `Model: "inherit"`) to:'
    : `batch-dispatch a dedicated read-only research subagent via \`${tools.subagent}\` (model \`"${models.inherit}"\`) to:`;

  const authoringRevisionPhase4Heading = isAgy
    ? '### Phase 4: Present Summary & Prompt via `ask_question`'
    : '### Phase 4: Present Summary & Request User Selection';

  const authoringRevisionPhase4PromptBlock = isAgy
    ? [
        '2. **Invoke `ask_question`**:',
        '   ```json',
        '   {',
        '     "questions": [',
        '       {',
        '         "question": "Which fixes would you like to apply?",',
        '         "is_multi_select": false,',
        '         "options": [',
        '           "(Recommended) Apply (1) and (2) — Fix current outcome (c1..cx) and apply pipeline improvements (r1..ry)",',
        '           "Apply (1) only — Fix current outcome (c1..cx) in runs/<context_slug>/",',
        '           "Apply (2) only — Apply pipeline improvements (r1..ry) to agents/orchestrator",',
        '           "Do nothing"',
        '         ]',
        '       }',
        '     ]',
        '   }',
        '   ```'
      ].join('\n')
    : [
        '2. **Prompt User for Selection**:',
        `   Ask the user (using ${authoringHarnessLabel}'s interactive question prompt or numbered chat options) to choose one of:`,
        '   - **(Recommended) Apply (1) and (2)** — Fix current outcome (`c1..cx`) and apply pipeline improvements (`r1..ry`)',
        '   - **Apply (1) only** — Fix current outcome (`c1..cx`) in `runs/<context_slug>/`',
        '   - **Apply (2) only** — Apply pipeline improvements (`r1..ry`) to agents/orchestrator',
        '   - **Do nothing**'
      ].join('\n');

  const authoringParallelIntro = isAgy
    ? 'WeaveMX uses the lean **`stage_orchestrator`** custom subagent (`TypeName: "stage_orchestrator"`, `~8.5K–9.5K` cold-start tokens vs. `18K–27K` for `self`) at **two encapsulation boundaries**:'
    : supportsNested
      ? `WeaveMX uses the lean **\`stage_orchestrator\`** custom subagent (dispatched via \`${tools.subagent}\`, isolating intra-stage loops from the Root Orchestrator's context window) at **two encapsulation boundaries**:`
      : `WeaveMX supports declarative multi-agent concurrency and sub-orchestrator clustering in ${authoringHarnessLabel} (where custom subagents execute single-level worker calls via \`${tools.subagent}\`) across **two structural boundaries**:`;

  const authoringParallelBoundary1 = isAgy
    ? '1. **Per-Stage Sub-Orchestration (Automatic in Multi-Stage Pipelines)**: `weave-orchestrator` automatically delegates each stage (`S1..SN`) to its own `stage_orchestrator` (`Mode: stage`) and keeps it idle upon completion (never `kill`), isolating heavy intra-stage loops from the Root Orchestrator\'s KV-cache while preserving child worker sessions for surgical edits.'
    : !supportsNested
      ? `1. **Per-Stage Sequential Scoping (Multi-Stage Pipelines)**: Because ${authoringHarnessLabel} custom subagents cannot spawn nested child subagents, \`weave-orchestrator\` loads only one \`orchestrator/<stage_file>.md\` guide at a time from the Root Orchestrator and preserves completed worker sandboxes for surgical ${revision.mode === 'resume' ? resumeActionVerb : 'stateless disk-backed'} edits.`
      : revision.mode === 'resume'
        ? `1. **Per-Stage Sub-Orchestration (Automatic in Multi-Stage Pipelines)**: \`weave-orchestrator\` automatically delegates each stage (\`S1..SN\`) to its own \`stage_orchestrator\` (\`Mode: stage\`) via \`${tools.subagent}\` and keeps its session idle upon completion, isolating heavy intra-stage loops from the Root Orchestrator's context while preserving child worker sessions for surgical ${resumeActionVerb} edits.`
        : `1. **Per-Stage Sub-Orchestration (Automatic in Multi-Stage Pipelines)**: \`weave-orchestrator\` automatically delegates each stage (\`S1..SN\`) to its own \`stage_orchestrator\` (\`Mode: stage\`) via \`${tools.subagent}\` and preserves completed stage directories on disk for surgical stateless revisions.`;

  const authoringParallelZeroBoilerplate = isAgy
    ? '3. **Zero Runtime Boilerplate**: Do not write sub-orchestrator runtime rules (such as `TypeName: "stage_orchestrator"`, zero `weave.md` creation, idle session preservation, or shared root scoping) into stage guides—`weave-orchestrator` and `stage_orchestrator` enforce them automatically.'
    : '3. **Zero Runtime Boilerplate**: Do not write sub-orchestrator runtime rules (such as `stage_orchestrator` dispatch parameters, zero `weave.md` creation, session/sandbox preservation, or shared root scoping) into stage guides—`weave-orchestrator` and `stage_orchestrator` enforce them automatically.';

  const authoringUiIntro = isAgy
    ? 'In WeaveMX, UI sidecars are decoupled from agent execution: orchestrators and subagents write canonical `weave.md` files to `runs/<context_slug>/`, and the Node.js sidecar (`sidecar_sdk`) observes the filesystem.'
    : 'In WeaveMX, UI viewers are decoupled from agent execution: orchestrators and subagents write canonical `weave.md` files to `runs/<context_slug>/`, and the WeaveMX VS Code Custom Editor extension (or a local Node.js watcher) observes the filesystem directly.';

  const context = {
    // Signatures from src/tool_schemas.mjs
    SIG_WEAVE_INIT: COMPACT_TOOL_SIGNATURES.weave_init,
    SIG_WEAVE_UPDATE: COMPACT_TOOL_SIGNATURES.weave_update,
    SIG_WEAVE_VERIFY: COMPACT_TOOL_SIGNATURES.weave_verify,
    SIG_WEAVE_READ: COMPACT_TOOL_SIGNATURES.weave_read,
    SIG_WEAVE_DISCOVER_AGENTS: COMPACT_TOOL_SIGNATURES.weave_discover_agents,

    // Frontmatters
    AGENT_PROVISIONER_FRONTMATTER: buildAgentFrontmatter('provisioner', config, mcpToolRef),
    AGENT_STAGE_ORCHESTRATOR_FRONTMATTER: buildAgentFrontmatter('stage_orchestrator', config, mcpToolRef),

    // Shared tool & MCP tokens
    MCP_SERVER_NAME: mcp.serverName,
    MCP_SIGNATURE_CONTEXT: mcpSignatureContext,
    MCP_SCHEMA_REF: mcpSchemaRef,
    MCP_CALL_WEAVE_INIT: mcpCallWeaveInit,
    MCP_DIRECT_CONTAINER: mcpDirectContainer,
    MCP_BATCH_TOOL: mcpBatchTool,
    READ_TOOL: tools.read,
    WRITE_TOOL: tools.write,
    SHELL_TOOL: tools.shell,
    SUBAGENT_TOOL: tools.subagent,
    SHELL_NOTE: tools.shellNote || '',
    READ_TOOLS_SLASH: readSlash,
    ALT_READ_TOOLS_SLASH: altReadSlash,
    WRITE_TOOLS_SLASH: writeSlash,
    PRIMARY_ALT_READ: primaryAltRead,
    PRIMARY_ALT_WRITE: primaryAltWrite,
    WORKER_AGENTS_DIR: workerAgentsDir,
    PROTOCOL_NOUN: protocolNoun,
    PROTOCOL_FILE_REF: protocolFileRef,
    INSTANTIATION_REF_PATH: instantiationRefPath,
    EXECUTION_REF_PATH: executionRefPath,
    UI_TRACKER_SURFACE: uiTrackerSurface,
    UI_TRACKER_GATE_SURFACE: uiTrackerGateSurface,
    UI_TRACKER_NEXT_STAGE_SURFACE: uiTrackerNextStageSurface,
    UI_TRACKER_EXEC_SURFACE: uiTrackerExecSurface,
    ORCH_ANNOUNCE_TRACKER: orchAnnounceTracker,
    AUTHORING_MODEL_GUIDANCE: authoringModelGuidance,
    AUTHORING_HARNESS_LABEL: authoringHarnessLabel,
    AUTHORING_AGENT_FRONTMATTER_BLOCK: authoringAgentFrontmatterBlock,
    AUTHORING_AGENT_TOOLS_CONSTRAINT: authoringAgentToolsConstraint,
    AUTHORING_AGENT_BINDING_STATEMENT: authoringAgentBindingStatement,
    AUTHORING_AGENT_ZERO_BOILERPLATE: authoringAgentZeroBoilerplate,
    AUTHORING_AGENT_EXAMPLE_A_FRONTMATTER: authoringAgentExampleAFrontmatter,
    AUTHORING_AGENT_EXAMPLE_B_FRONTMATTER: authoringAgentExampleBFrontmatter,
    AUTHORING_TRIGGER_RULES_DIR: authoringTriggerRulesDir,
    AUTHORING_TRIGGER_ARTIFACT_LINE: authoringTriggerArtifactLine,
    AUTHORING_TRIGGER_SECTION_HEADING: authoringTriggerSectionHeading,
    AUTHORING_TRIGGER_TEMPLATE_HEADING: authoringTriggerTemplateHeading,
    AUTHORING_TRIGGER_TEMPLATE_FRONTMATTER: authoringTriggerTemplateFrontmatter,
    AUTHORING_TRIGGER_STAGE_DELEGATION_NOTE: authoringTriggerStageDelegationNote,
    AUTHORING_ORCH_TRIGGER_MOVE_SECTION: authoringOrchTriggerMoveSection,
    AUTHORING_ORCH_IDLE_RESUME_NOTE: authoringOrchIdleResumeNote,
    AUTHORING_ORCH_ZEROCOPY_GATE: authoringOrchZeroCopyGate,
    AUTHORING_ORCH_REVISION_VS_RESET: authoringOrchRevisionVsReset,
    AUTHORING_TEMPLATE_ROUTE_FEEDBACK: authoringTemplateRouteFeedback,
    AUTHORING_REVISION_RESEARCH_DISPATCH: authoringRevisionResearchDispatch,
    AUTHORING_REVISION_PHASE4_HEADING: authoringRevisionPhase4Heading,
    AUTHORING_REVISION_PHASE4_PROMPT_BLOCK: authoringRevisionPhase4PromptBlock,
    AUTHORING_PARALLEL_INTRO: authoringParallelIntro,
    AUTHORING_PARALLEL_BOUNDARY_1: authoringParallelBoundary1,
    AUTHORING_PARALLEL_ZERO_BOILERPLATE: authoringParallelZeroBoilerplate,
    AUTHORING_UI_INTRO: authoringUiIntro,

    // Agent & Orchestrator protocol clauses
    PROVISIONER_INVOKE_CALL: provisionerInvokeCall,
    ORCH_DISPATCH_PROVISIONER_HEAD: orchDispatchProvisionerHead,
    ORCH_DISPATCH_STAGE_HEAD: orchDispatchStageHead,
    ORCH_SECTION_3_BLOCK: orchSection3Block,
    ORCH_SECTION_4_INTRO: orchSection4Intro,
    STAGE_ORCH_PROTOCOL_A_DISPATCH: stageOrchProtocolADispatch,
    STAGE_ORCH_PROTOCOL_A_POST: stageOrchProtocolAPost,
    STAGE_ORCH_PROTOCOL_B_CALL: stageOrchProtocolBCall,
    STAGE_ORCH_IDLE_PRESERVATION: stageOrchIdlePreservation,
    STAGE_ORCH_MODE_B_DISPATCH: stageOrchModeBDispatch,
    STAGE_ORCH_MODE_B_IDLE: stageOrchModeBIdle,
    STAGE_ORCH_SECTION_3: stageOrchSection3,
    ORCH_KEEP_STAGE_IDLE: orchKeepStageIdle,
    ORCH_PROTOCOL_A_BODY: orchProtocolABody,
    ORCH_PROTOCOL_B_HEAD: orchProtocolBHead,
    CLUSTER_CHILD_TYPE_LABEL: clusterChildTypeLabel,
    ORCH_PROTOCOL_B_TAIL: orchProtocolBTail,
    ORCH_GATE_REVISION_ROUTING: orchGateRevisionRouting,
    WEAVE_AGENT_INTRO_LINE: weaveAgentIntroLine,
    WEAVE_AGENT_WAKEUP_TRIGGER: weaveAgentWakeupTrigger,
    EXEC_REF_MULTISTAGE_ITEM: execRefMultistageItem,
    EXEC_REF_PROTOCOL_A_ITEMS: execRefProtocolAItems,
    EXEC_REF_PROTOCOL_B_ITEM_1: execRefProtocolBItem1,
    EXEC_REF_PROTOCOL_B_ITEM_2: execRefProtocolBItem2,
    EXEC_REF_GATE_REVISION: execRefGateRevision
  };

  for (const spec of PROTOCOL_SPECS) {
    context[spec.frontmatterToken] = buildProtocolFrontmatter(
      targets.protocolFormat,
      spec.name,
      spec.foldedDescription
    );
  }

  return context;
}

/**
 * Renders a canonical template string against a flat token context, failing fast on unknown or leftover tokens.
 * @param {string} templateSource
 * @param {Record<string, string>} context
 * @param {string} [eol='\n']
 * @returns {string}
 */
export function renderTemplate(templateSource, context, eol = '\n') {
  assertNonEmptyString(templateSource, 'templateSource');
  assertPlainObject(context, 'context');

  const normalized = templateSource.replace(/\r\n/g, '\n');
  const rendered = normalized.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_, tokenName) => {
    if (!Object.hasOwn(context, tokenName)) {
      throw new Error(`CRITICAL: Unknown template token '{{${tokenName}}}'.`);
    }
    return String(context[tokenName]);
  });

  const leftover = rendered.match(/\{\{[^}]*\}\}/);
  if (leftover) {
    throw new Error(`CRITICAL: Unresolved template token '${leftover[0]}' in rendered output.`);
  }

  return eol === '\r\n' ? rendered.replace(/\n/g, '\r\n') : rendered;
}

const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parses YAML frontmatter supporting scalars, booleans, multi-line lists, and folded/literal block scalars.
 * @param {string} content
 * @returns {{ frontmatter: Record<string, any>, body: string }}
 */
export function parseAdapterFrontmatter(content) {
  assertNonEmptyString(content, 'content');
  const clean = content.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n([\s\S]*))?$/);
  if (!match) {
    throw new Error('CRITICAL: Missing or malformed YAML frontmatter block.');
  }

  const lines = match[1].split(/\r?\n/);
  const frontmatter = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1 || /^\s/.test(line)) {
      throw new Error(`CRITICAL: Invalid YAML frontmatter line: '${line}'.`);
    }

    const key = line.slice(0, colonIdx).trim();
    if (!key) {
      throw new Error(`CRITICAL: Invalid YAML frontmatter line: '${line}'.`);
    }
    const unquotedKey =
      (key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))
        ? key.slice(1, -1)
        : key;
    if (FORBIDDEN_FRONTMATTER_KEYS.has(key) || FORBIDDEN_FRONTMATTER_KEYS.has(unquotedKey)) {
      throw new Error(`CRITICAL: Forbidden prototype key '${key}' in YAML frontmatter.`);
    }

    const afterColon = line.slice(colonIdx + 1);
    const rawVal = /^\s*(?:#.*)?$/.test(afterColon) ? '' : afterColon.trim();
    const blockIndicator =
      !rawVal.startsWith('"') && !rawVal.startsWith("'")
        ? rawVal.replace(/\s+#.*$/, '').trim()
        : '';

    if (
      blockIndicator === '>-' ||
      blockIndicator === '>' ||
      blockIndicator === '|-' ||
      blockIndicator === '|'
    ) {
      const rawBlockLines = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        rawBlockLines.push(lines[i]);
        i++;
      }

      if (blockIndicator.startsWith('>')) {
        frontmatter[key] = rawBlockLines
          .map((l) => l.trim())
          .filter(Boolean)
          .join(' ')
          .trim();
      } else {
        const nonEmptyLines = rawBlockLines.filter((l) => l.trim().length > 0);
        if (nonEmptyLines.length === 0) {
          frontmatter[key] = '';
        } else {
          const minIndent = Math.min(...nonEmptyLines.map((l) => l.match(/^\s*/)[0].length));
          const dedented = rawBlockLines.map((l) =>
            l.trim().length === 0 ? '' : l.slice(minIndent)
          );
          while (dedented.length > 0 && dedented[dedented.length - 1] === '') {
            dedented.pop();
          }
          frontmatter[key] = dedented.join('\n');
        }
      }
      continue;
    }

    if (rawVal === '') {
      const items = [];
      i++;
      while (i < lines.length) {
        const itemLine = lines[i];
        const itemTrimmed = itemLine.trim();
        if (!itemTrimmed || itemTrimmed.startsWith('#')) {
          i++;
          continue;
        }
        if (!/^\s*-(?:\s+|$)/.test(itemLine)) {
          break;
        }
        const afterDash = itemLine.replace(/^\s*-/, '');
        if (/^\s*(?:#.*)?$/.test(afterDash)) {
          items.push(null);
        } else {
          items.push(parseYamlScalar(afterDash.trim()));
        }
        i++;
      }
      frontmatter[key] = items.length > 0 ? items : null;
      continue;
    }

    frontmatter[key] = parseYamlScalar(rawVal);
    i++;
  }

  return { frontmatter, body: match[2] ?? '' };
}

function unquoteYamlScalar(val) {
  if (val.startsWith('"')) {
    let closeIdx = -1;
    for (let i = 1; i < val.length; i++) {
      if (val[i] === '\\') {
        i++;
      } else if (val[i] === '"') {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx === -1) {
      throw new Error(`CRITICAL: Unterminated double-quoted YAML scalar: '${val}'.`);
    }
    const rest = val.slice(closeIdx + 1);
    if (rest && !/^\s+#/.test(rest)) {
      throw new Error(`CRITICAL: Invalid trailing characters after double-quoted YAML scalar: '${val}'.`);
    }
    const quoted = val.slice(0, closeIdx + 1);
    try {
      return JSON.parse(quoted);
    } catch (err) {
      throw new Error(`CRITICAL: Invalid double-quoted YAML scalar ${quoted}: ${err.message}`);
    }
  }

  if (val.startsWith("'")) {
    let closeIdx = -1;
    for (let i = 1; i < val.length; i++) {
      if (val[i] === "'") {
        if (val[i + 1] === "'") {
          i++;
        } else {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx === -1) {
      throw new Error(`CRITICAL: Unterminated single-quoted YAML scalar: '${val}'.`);
    }
    const rest = val.slice(closeIdx + 1);
    if (rest && !/^\s+#/.test(rest)) {
      throw new Error(`CRITICAL: Invalid trailing characters after single-quoted YAML scalar: '${val}'.`);
    }
    return val.slice(1, closeIdx).replace(/''/g, "'");
  }

  return val;
}

function parseYamlScalar(raw) {
  const val = raw.trim();
  if (!val) return null;
  if (val.startsWith('"') || val.startsWith("'")) {
    return unquoteYamlScalar(val);
  }

  const cleaned = val.replace(/\s+#.*$/, '').trim();
  if (/:(?:\s|$)/.test(cleaned)) {
    throw new Error(`CRITICAL: Unquoted ': ' is invalid in YAML 1.2 plain scalar: '${cleaned}'.`);
  }
  if (cleaned === '[]') return [];
  if (cleaned === 'true') return true;
  if (cleaned === 'false') return false;
  if (cleaned === 'null' || cleaned === '~') return null;
  return cleaned;
}

/**
 * Computes the relative output path for a protocol file based on `targets.protocolFormat`.
 * @param {Record<string, any>} targets
 * @param {string} protocolName
 * @returns {string}
 */
export function resolveProtocolRelativePath(targets, protocolName) {
  const base = targets.protocolsDir.replace(/\\/g, '/');
  if (targets.protocolFormat === 'skill') {
    return `${base}/${protocolName}/SKILL.md`;
  }
  if (targets.protocolFormat === 'mdc') {
    return `${base}/${protocolName}.mdc`;
  }
  return `${base}/${protocolName}.md`;
}

/**
 * Computes the relative output path for a `weave-authoring` reference playbook.
 * @param {Record<string, any>} targets
 * @param {string} fileName
 * @returns {string}
 */
export function resolveAuthoringReferenceRelativePath(targets, fileName) {
  const base = targets.protocolsDir.replace(/\\/g, '/');
  if (targets.protocolFormat === 'skill') {
    return `${base}/weave-authoring/references/${fileName}`;
  }
  return `${base}/references/${fileName}`;
}

/**
 * Computes the relative output path for a control-plane agent file based on `targets.agentFormat`.
 * @param {Record<string, any>} targets
 * @param {string} agentName
 * @param {string} [agentDirOverride]
 * @returns {string}
 */
export function resolveAgentRelativePath(targets, agentName, agentDirOverride) {
  const base = (agentDirOverride || targets.agentsDir).replace(/\\/g, '/');
  const ext = targets.agentFormat === 'toml' ? 'toml' : 'md';
  return `${base}/${agentName}.${ext}`;
}

function escapeTomlMultilineBasic(text) {
  let escaped = text
    .replace(/\r\n/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, (ch) =>
      `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
    )
    .replace(/"""/g, '""\\"');
  if (escaped.endsWith('"')) {
    escaped = `${escaped.slice(0, -1)}\\"`;
  }
  return escaped;
}

function buildTomlAgentContent({ name, description, model, body }, eol = '\n') {
  const cleanBody = body.replace(/^\r?\n+/, '').replace(/\r\n/g, '\n');
  const escapedBody = escapeTomlMultilineBasic(
    cleanBody.endsWith('\n') ? cleanBody : `${cleanBody}\n`
  );
  const lines = [
    `name = ${JSON.stringify(name)}`,
    `description = ${JSON.stringify(description)}`
  ];
  if (model && model !== 'inherit') {
    lines.push(`model = ${JSON.stringify(model)}`);
  }
  lines.push(`developer_instructions = """\n${escapedBody}"""`);
  const joined = `${lines.join('\n')}\n`;
  return eol === '\r\n' ? joined.replace(/\n/g, '\r\n') : joined;
}

/**
 * Parses a TOML custom agent definition file (`name`, `description`, optional `model`, `developer_instructions`).
 * @param {string} content
 * @returns {Record<string, any>}
 */
export function parseAdapterTomlAgent(content) {
  assertNonEmptyString(content, 'content');
  const src = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const len = src.length;
  let pos = 0;
  const result = {};

  const skipWsAndComments = () => {
    while (pos < len) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || ch === '\n') {
        pos++;
      } else if (ch === '#') {
        while (pos < len && src[pos] !== '\n') pos++;
      } else {
        break;
      }
    }
  };

  while (pos < len) {
    skipWsAndComments();
    if (pos >= len) break;

    const keyMatch = src.slice(pos).match(/^[A-Za-z0-9_-]+/);
    if (!keyMatch) {
      throw new Error(`CRITICAL: Invalid TOML key at offset ${pos} in agent TOML.`);
    }
    const key = keyMatch[0];
    pos += key.length;

    if (FORBIDDEN_FRONTMATTER_KEYS.has(key)) {
      throw new Error(`CRITICAL: Forbidden prototype key '${key}' in agent TOML.`);
    }
    if (Object.hasOwn(result, key)) {
      throw new Error(`CRITICAL: Duplicate TOML key '${key}' in agent TOML.`);
    }

    while (pos < len && (src[pos] === ' ' || src[pos] === '\t')) pos++;
    if (src[pos] !== '=') {
      throw new Error(`CRITICAL: Expected '=' after TOML key '${key}'.`);
    }
    pos++;
    while (pos < len && (src[pos] === ' ' || src[pos] === '\t')) pos++;

    if (src.startsWith('"""', pos)) {
      pos += 3;
      if (src[pos] === '\n') pos++;
      const chars = [];
      let closed = false;
      while (pos < len) {
        if (src[pos] === '\\') {
          pos++;
          if (pos >= len) {
            throw new Error(`CRITICAL: Unterminated escape in TOML multi-line basic string for '${key}'.`);
          }
          if (/^[ \t]*\n/.test(src.slice(pos))) {
            while (pos < len && (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\n')) pos++;
            continue;
          }
          const esc = src[pos];
          if (esc === '"') {
            chars.push('"');
            pos++;
          } else if (esc === '\\') {
            chars.push('\\');
            pos++;
          } else if (esc === 'n') {
            chars.push('\n');
            pos++;
          } else if (esc === 'r') {
            chars.push('\r');
            pos++;
          } else if (esc === 't') {
            chars.push('\t');
            pos++;
          } else if (esc === 'b') {
            chars.push('\b');
            pos++;
          } else if (esc === 'f') {
            chars.push('\f');
            pos++;
          } else if (esc === 'u') {
            const hex = src.slice(pos + 1, pos + 5);
            if (!/^[0-9A-Fa-f]{4}$/.test(hex)) {
              throw new Error(`CRITICAL: Invalid \\u escape in TOML multi-line basic string for '${key}'.`);
            }
            chars.push(String.fromCodePoint(parseInt(hex, 16)));
            pos += 5;
          } else if (esc === 'U') {
            const hex = src.slice(pos + 1, pos + 9);
            if (!/^[0-9A-Fa-f]{8}$/.test(hex)) {
              throw new Error(`CRITICAL: Invalid \\U escape in TOML multi-line basic string for '${key}'.`);
            }
            chars.push(String.fromCodePoint(parseInt(hex, 16)));
            pos += 9;
          } else {
            throw new Error(`CRITICAL: Invalid escape '\\${esc}' in TOML multi-line basic string for '${key}'.`);
          }
          continue;
        }
        if (src.startsWith('"""', pos)) {
          let qCount = 0;
          while (src[pos + qCount] === '"') qCount++;
          if (qCount > 5) {
            throw new Error(`CRITICAL: Too many consecutive quotes in TOML multi-line basic string for '${key}'.`);
          }
          for (let q = 0; q < qCount - 3; q++) chars.push('"');
          pos += qCount;
          closed = true;
          break;
        }
        chars.push(src[pos]);
        pos++;
      }
      if (!closed) {
        throw new Error(`CRITICAL: Unterminated TOML multi-line basic string for '${key}'.`);
      }
      result[key] = chars.join('');
    } else if (src.startsWith("'''", pos)) {
      pos += 3;
      if (src[pos] === '\n') pos++;
      const closeIdx = src.indexOf("'''", pos);
      if (closeIdx === -1) {
        throw new Error(`CRITICAL: Unterminated TOML multi-line literal string for '${key}'.`);
      }
      let qCount = 0;
      while (src[closeIdx + qCount] === "'") qCount++;
      if (qCount > 5) {
        throw new Error(`CRITICAL: Too many consecutive single quotes in TOML multi-line literal string for '${key}'.`);
      }
      result[key] = src.slice(pos, closeIdx + (qCount - 3));
      pos = closeIdx + qCount;
    } else if (src[pos] === '"') {
      let closeIdx = -1;
      for (let i = pos + 1; i < len && src[i] !== '\n'; i++) {
        if (src[i] === '\\') {
          i++;
        } else if (src[i] === '"') {
          closeIdx = i;
          break;
        }
      }
      if (closeIdx === -1) {
        throw new Error(`CRITICAL: Unterminated TOML basic string for '${key}'.`);
      }
      const quoted = src.slice(pos, closeIdx + 1);
      try {
        result[key] = JSON.parse(quoted);
      } catch (err) {
        throw new Error(`CRITICAL: Invalid TOML basic string for '${key}': ${err.message}`);
      }
      pos = closeIdx + 1;
    } else if (src[pos] === "'") {
      const lineEnd = src.indexOf('\n', pos);
      const searchEnd = lineEnd === -1 ? len : lineEnd;
      const closeIdx = src.indexOf("'", pos + 1);
      if (closeIdx === -1 || closeIdx >= searchEnd) {
        throw new Error(`CRITICAL: Unterminated TOML literal string for '${key}'.`);
      }
      result[key] = src.slice(pos + 1, closeIdx);
      pos = closeIdx + 1;
    } else {
      const boolMatch = src.slice(pos).match(/^(true|false)(?=[ \t]*(?:#|\n|$))/);
      if (!boolMatch) {
        throw new Error(`CRITICAL: Unsupported or invalid TOML value for key '${key}'.`);
      }
      result[key] = boolMatch[1] === 'true';
      pos += boolMatch[1].length;
    }

    while (pos < len && (src[pos] === ' ' || src[pos] === '\t')) pos++;
    if (pos < len && src[pos] === '#') {
      while (pos < len && src[pos] !== '\n') pos++;
    }
    if (pos < len && src[pos] !== '\n') {
      throw new Error(`CRITICAL: Unexpected trailing characters after TOML key '${key}'.`);
    }
    if (pos < len && src[pos] === '\n') pos++;
  }

  return result;
}

/**
 * Renders all protocol, reference playbook, and control-plane agent files in memory for a validated harness config.
 * @param {Record<string, any>} config
 * @param {{ templatesDir: string, eol?: '\n'|'\r\n' }} options
 * @returns {Array<{ relativePath: string, content: string, kind: 'protocol'|'reference'|'agent', name: string, requiredMcpTools: string[] }>}
 */
export function renderHarnessFiles(config, { templatesDir, eol }) {
  validateHarnessConfig(config);
  assertNonEmptyString(templatesDir, 'templatesDir');

  const context = buildTemplateContext(config);
  const renderedFiles = [];

  for (const spec of PROTOCOL_SPECS) {
    const tmplPath = path.join(templatesDir, spec.templateFile);
    const raw = fs.readFileSync(tmplPath, 'utf8');
    const targetEol = eol || (raw.includes('\r\n') ? '\r\n' : '\n');
    const content = renderTemplate(raw, context, targetEol);
    renderedFiles.push({
      relativePath: resolveProtocolRelativePath(config.targets, spec.name),
      content,
      kind: 'protocol',
      name: spec.name,
      requiredMcpTools: [...spec.requiredMcpTools]
    });
  }

  for (const refSpec of AUTHORING_REFERENCE_SPECS) {
    const tmplPath = path.join(templatesDir, refSpec.templateFile);
    const raw = fs.readFileSync(tmplPath, 'utf8');
    const targetEol = eol || (raw.includes('\r\n') ? '\r\n' : '\n');
    const content = renderTemplate(raw, context, targetEol);
    renderedFiles.push({
      relativePath: resolveAuthoringReferenceRelativePath(config.targets, refSpec.fileName),
      content,
      kind: 'reference',
      name: refSpec.name,
      requiredMcpTools: []
    });
  }

  const allAgentDirs = [
    config.targets.agentsDir.replace(/\\/g, '/'),
    ...(config.targets.mirrorAgentsDirs || []).map((d) => d.replace(/\\/g, '/'))
  ];
  const agentFormat = config.targets.agentFormat || 'md';

  for (const spec of AGENT_SPECS) {
    const tmplPath = path.join(templatesDir, spec.templateFile);
    const raw = fs.readFileSync(tmplPath, 'utf8');
    const targetEol = eol || (raw.includes('\r\n') ? '\r\n' : '\n');
    const renderedMd = renderTemplate(raw, context, targetEol);
    const content =
      agentFormat === 'toml'
        ? (() => {
            const { frontmatter, body } = parseAdapterFrontmatter(renderedMd);
            return buildTomlAgentContent(
              {
                name: frontmatter.name,
                description: frontmatter.description,
                model: frontmatter.model,
                body
              },
              targetEol
            );
          })()
        : renderedMd;
    for (const agentDir of allAgentDirs) {
      renderedFiles.push({
        relativePath: resolveAgentRelativePath(config.targets, spec.name, agentDir),
        content,
        kind: 'agent',
        name: spec.name,
        requiredMcpTools: [...spec.requiredMcpTools]
      });
    }
  }

  return renderedFiles;
}

/**
 * Verifies frontmatter integrity, inline MCP compact signatures, unresolved token absence,
 * and cross-harness isolation (no Antigravity-exclusive identifiers leaking into other harnesses).
 *
 * @param {Record<string, any>} config
 * @param {Array<{ relativePath: string, content: string, kind: 'protocol'|'reference'|'agent', name: string, requiredMcpTools: string[] }>} renderedFiles
 * @returns {{ verified: true, harnessId: string, fileCount: number }}
 */
export function verifyGeneratedAdapter(config, renderedFiles) {
  validateHarnessConfig(config);
  if (!Array.isArray(renderedFiles) || renderedFiles.length === 0) {
    throw new TypeError('CRITICAL: renderedFiles must be a non-empty array.');
  }

  const explicitlyConfiguredStrings = new Set(
    [
      config.tools.read,
      config.tools.readAlt,
      config.tools.write,
      config.tools.writeAlt,
      config.tools.shell,
      config.tools.subagent,
      config.tools.wait,
      config.tools.resume,
      config.tools.manageSubagents,
      config.mcp.wrapperTool,
      config.mcp.schemaGlob,
      config.uiTrackerLink,
      config.targets.protocolFormat === 'rule' ? 'trigger: always_on' : null
    ].filter((v) => typeof v === 'string' && v.length > 0)
  );
  const agentFormat = config.targets.agentFormat || 'md';

  for (const file of renderedFiles) {
    if (/\{\{[^}]*\}\}/.test(file.content)) {
      throw new Error(
        `CRITICAL: Unresolved template token detected in '${file.relativePath}' for harness '${config.id}'.`
      );
    }

    let signatureTargetText = file.content;

    if (file.kind === 'reference') {
      if (!file.content || !file.content.trim()) {
        throw new Error(`CRITICAL: Empty markdown body in '${file.relativePath}' for harness '${config.id}'.`);
      }
    } else if (file.kind === 'agent' && agentFormat === 'toml') {
      if (!file.relativePath.endsWith('.toml')) {
        throw new Error(
          `CRITICAL: Expected .toml agent path for harness '${config.id}', got '${file.relativePath}'.`
        );
      }
      const tomlAgent = parseAdapterTomlAgent(file.content);
      assertClosedKeys(tomlAgent, ALLOWED_TOML_AGENT_KEYS, `${file.relativePath} TOML`);
      if (tomlAgent.name !== file.name) {
        throw new Error(
          `CRITICAL: Agent TOML name mismatch in '${file.relativePath}': expected '${file.name}', got '${String(tomlAgent.name)}'.`
        );
      }
      assertNonEmptyString(tomlAgent.description, `${file.relativePath} description`);
      assertNonEmptyString(
        tomlAgent.developer_instructions,
        `${file.relativePath} developer_instructions`
      );
      if (/^---\r?\n/.test(tomlAgent.developer_instructions.trimStart())) {
        throw new Error(
          `CRITICAL: Raw YAML frontmatter leaked into TOML developer_instructions in '${file.relativePath}'.`
        );
      }
      const expectedModel = file.name === 'provisioner' ? config.models.fast : config.models.inherit;
      if (expectedModel === 'inherit') {
        if (tomlAgent.model !== undefined) {
          throw new Error(
            `CRITICAL: TOML agent '${file.relativePath}' must omit 'model' when configured as 'inherit'.`
          );
        }
      } else if (tomlAgent.model !== expectedModel) {
        throw new Error(
          `CRITICAL: TOML agent '${file.relativePath}' model mismatch: expected '${expectedModel}', got '${String(tomlAgent.model)}'.`
        );
      }
      signatureTargetText = tomlAgent.developer_instructions;
    } else {
      const { frontmatter, body } = parseAdapterFrontmatter(file.content);
      if (!body || !body.trim()) {
        throw new Error(`CRITICAL: Empty markdown body in '${file.relativePath}' for harness '${config.id}'.`);
      }

      if (file.kind === 'protocol') {
        const fmt = config.targets.protocolFormat;
        if (fmt === 'skill') {
          if (frontmatter.name !== file.name) {
            throw new Error(
              `CRITICAL: Skill frontmatter name mismatch in '${file.relativePath}': expected '${file.name}', got '${String(frontmatter.name)}'.`
            );
          }
          assertNonEmptyString(frontmatter.description, `${file.relativePath} frontmatter.description`);
        } else if (fmt === 'mdc') {
          assertNonEmptyString(frontmatter.description, `${file.relativePath} frontmatter.description`);
          if (typeof frontmatter.alwaysApply !== 'boolean') {
            throw new Error(`CRITICAL: Cursor .mdc rule '${file.relativePath}' must set boolean 'alwaysApply'.`);
          }
        } else {
          assertNonEmptyString(frontmatter.trigger, `${file.relativePath} frontmatter.trigger`);
          assertNonEmptyString(frontmatter.description, `${file.relativePath} frontmatter.description`);
        }
      } else {
        if (frontmatter.name !== file.name) {
          throw new Error(
            `CRITICAL: Agent frontmatter name mismatch in '${file.relativePath}': expected '${file.name}', got '${String(frontmatter.name)}'.`
          );
        }
        assertNonEmptyString(frontmatter.description, `${file.relativePath} frontmatter.description`);
        if (frontmatter.subagent !== true) {
          throw new Error(`CRITICAL: Control-plane agent '${file.relativePath}' must set 'subagent: true'.`);
        }
        if (!Array.isArray(frontmatter.tools) || frontmatter.tools.length === 0) {
          throw new Error(`CRITICAL: Control-plane agent '${file.relativePath}' must declare non-empty 'tools'.`);
        }
      }
    }

    // Verify all required inline compact tool signatures exist verbatim
    for (const toolName of file.requiredMcpTools) {
      const sig = COMPACT_TOOL_SIGNATURES[toolName];
      if (!signatureTargetText.includes(toolName) || !signatureTargetText.includes(sig)) {
        throw new Error(
          `CRITICAL: Missing or drifted compact signature for '${toolName}' in '${file.relativePath}' (${config.id}).`
        );
      }
    }

    // Run full Antigravity validators on agy; run leak-prevention guards on all other harnesses
    if (config.id === 'agy') {
      if (file.requiredMcpTools.length > 0) {
        verifyInlineToolSignatures(file.content, file.requiredMcpTools);
      }
      if (file.kind === 'agent' && file.name === 'stage_orchestrator') {
        verifyStageOrchestratorContract(file.content);
      }
    } else {
      for (const agyToken of AGY_EXCLUSIVE_IDENTIFIERS) {
        if (explicitlyConfiguredStrings.has(agyToken)) continue;
        const isIdent = /^[A-Za-z_][A-Za-z0-9_]*$/.test(agyToken);
        const leaked = isIdent
          ? new RegExp(`\\b${agyToken}\\b`).test(file.content)
          : file.content.includes(agyToken);
        if (leaked) {
          throw new Error(
            `CRITICAL: Antigravity-only identifier '${agyToken}' leaked into '${file.relativePath}' for harness '${config.id}'.`
          );
        }
      }
    }
  }

  return { verified: true, harnessId: config.id, fileCount: renderedFiles.length };
}

/**
 * Loads all harness config JSON files (or a single harness by ID) from `adapters/harnesses/`.
 * @param {string} harnessesDir
 * @param {string} [harnessId]
 * @returns {Array<Record<string, any>>}
 */
export function loadHarnessConfigs(harnessesDir, harnessId) {
  assertNonEmptyString(harnessesDir, 'harnessesDir');
  if (!fs.existsSync(harnessesDir)) {
    throw new Error(`CRITICAL: Harnesses directory does not exist: '${harnessesDir}'.`);
  }

  if (harnessId) {
    const filePath = path.join(harnessesDir, `${harnessId}.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`CRITICAL: Unknown harness '${harnessId}' (expected '${filePath}').`);
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return [validateHarnessConfig(parsed)];
  }

  const entries = fs
    .readdirSync(harnessesDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  if (entries.length === 0) {
    throw new Error(`CRITICAL: No harness *.json configs found in '${harnessesDir}'.`);
  }

  return entries.map((entry) => {
    const raw = fs.readFileSync(path.join(harnessesDir, entry), 'utf8');
    const parsed = JSON.parse(raw);
    return validateHarnessConfig(parsed);
  });
}

/**
 * Builds (or checks) harness adapters from canonical templates.
 *
 * @param {{
 *   repoRoot: string,
 *   harnessId?: string,
 *   outDir?: string,
 *   checkOnly?: boolean,
 *   dryRun?: boolean,
 *   eol?: '\n'|'\r\n'
 * }} options
 * @returns {{ harnesses: Array<{ id: string, outputDir: string, files: string[] }> }}
 */
export function buildAdapters({ repoRoot, harnessId, outDir, checkOnly = false, dryRun = false, eol }) {
  assertNonEmptyString(repoRoot, 'repoRoot');
  const absRepoRoot = path.resolve(repoRoot);
  const adaptersRoot = path.join(absRepoRoot, 'adapters');
  const harnessesDir = path.join(adaptersRoot, 'harnesses');
  const templatesDir = path.join(adaptersRoot, 'templates');
  const defaultDistRoot = path.join(absRepoRoot, 'dist', 'adapters');

  const configs = loadHarnessConfigs(harnessesDir, harnessId);
  const results = [];

  for (const config of configs) {
    const targetRoot = outDir
      ? harnessId
        ? path.resolve(outDir)
        : path.join(path.resolve(outDir), config.id)
      : path.resolve(absRepoRoot, config.outputRoot || path.join('dist', 'adapters', config.id));

    const renderedFiles = renderHarnessFiles(config, { templatesDir, eol });
    verifyGeneratedAdapter(config, renderedFiles);

    const isDefaultDistTarget =
      !outDir &&
      config.outputRoot !== '.' &&
      (targetRoot.startsWith(defaultDistRoot + path.sep) || targetRoot === path.join(defaultDistRoot, config.id));

    if (!checkOnly && !dryRun && isDefaultDistTarget && fs.existsSync(targetRoot)) {
      fs.rmSync(targetRoot, { recursive: true, force: true });
    }

    const shouldVerifyOnDisk = Boolean(checkOnly) && (Boolean(outDir) || config.outputRoot === '.');

    const writtenPaths = [];
    for (const file of renderedFiles) {
      const absTarget = path.join(targetRoot, file.relativePath);
      let finalContent = file.content;
      if (!dryRun && !eol && fs.existsSync(absTarget)) {
        const existingText = fs.readFileSync(absTarget, 'utf8');
        const diskEol = existingText.includes('\r\n') ? '\r\n' : '\n';
        const normalized = file.content.replace(/\r\n/g, '\n');
        finalContent = diskEol === '\r\n' ? normalized.replace(/\n/g, '\r\n') : normalized;
      }

      if (dryRun) {
        // Preview render & contract verification only without touching targetRoot on disk.
      } else if (checkOnly) {
        if (shouldVerifyOnDisk) {
          if (!fs.existsSync(absTarget)) {
            const label = outDir ? absTarget : file.relativePath;
            throw new Error(`CRITICAL: Missing expected adapter file '${label}'.`);
          }
          const existing = fs.readFileSync(absTarget);
          const expected = Buffer.from(finalContent, 'utf8');
          if (Buffer.compare(existing, expected) !== 0) {
            throw new Error(
              `CRITICAL: Adapter drift detected in '${file.relativePath}'. Run 'npm run build:adapters' to sync.`
            );
          }
        }
      } else {
        fs.mkdirSync(path.dirname(absTarget), { recursive: true });
        fs.writeFileSync(absTarget, finalContent, 'utf8');
      }
      writtenPaths.push(file.relativePath);
    }

    results.push({
      id: config.id,
      outputDir: targetRoot,
      files: writtenPaths
    });
  }

  return { harnesses: results };
}
