#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from './tool_schemas.mjs';
import { weaveInit, weaveUpdate, weaveVerify, weaveRead, weaveReadBatch, discoverAgents } from './status_manager.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

/**
 * Formats a batch weave_read result as compact valid JSON with one line per agent row.
 * @param {import('./status_manager.mjs').BatchWeaveReadResult} batchRes
 * @returns {string}
 */
export function formatBatchReadResult(batchRes) {
  if (!batchRes || typeof batchRes !== 'object' || !Array.isArray(batchRes.agents)) {
    throw new TypeError('CRITICAL: batchRes must be a valid BatchWeaveReadResult object.');
  }
  const headerFields = {
    all_completed: batchRes.all_completed,
    verified: batchRes.verified,
    total_agents: batchRes.total_agents,
    completed_count: batchRes.completed_count,
    ...(batchRes.expected_status !== undefined ? { expected_status: batchRes.expected_status } : {}),
    status_mismatches: batchRes.status_mismatches,
    missing_outputs: batchRes.missing_outputs,
    ...(Array.isArray(batchRes.outputs_mismatches) && batchRes.outputs_mismatches.length > 0
      ? { outputs_mismatches: batchRes.outputs_mismatches }
      : {})
  };
  const lines = ['{'];
  for (const [k, v] of Object.entries(headerFields)) {
    lines.push(`  ${JSON.stringify(k)}: ${JSON.stringify(v)},`);
  }
  if (batchRes.agents.length === 0) {
    lines.push('  "agents": []');
  } else {
    lines.push('  "agents": [');
    batchRes.agents.forEach((agent, idx) => {
      const comma = idx < batchRes.agents.length - 1 ? ',' : '';
      lines.push(`    ${JSON.stringify(agent)}${comma}`);
    });
    lines.push('  ]');
  }
  lines.push('}');
  return lines.join('\n');
}

/**
 * Sends a single JSON-RPC response or notification line to stdout.
 * @param {Record<string, unknown>} payload 
 */
function sendLine(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

/**
 * Handles incoming JSON-RPC 2.0 messages.
 * @param {Record<string, unknown>} msg 
 */
export function handleMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return sendLine({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: payload must be a JSON object' }
    });
  }

  const isNotification = !Object.hasOwn(msg, 'id') || msg.id === undefined;
  if (isNotification) {
    return;
  }

  const { id, method, params } = msg;

  if (typeof method !== 'string' || !method.trim()) {
    return sendLine({
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32600, message: 'Invalid Request: method must be a non-empty string' }
    });
  }

  if (method === 'ping') {
    return sendLine({ jsonrpc: '2.0', id, result: {} });
  }

  if (method === 'initialize') {
    return sendLine({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false }
        },
        serverInfo: {
          name: 'weave-mcp',
          version: SERVER_VERSION
        }
      }
    });
  }

  if (method === 'tools/list') {
    return sendLine({
      jsonrpc: '2.0',
      id,
      result: { tools: TOOLS }
    });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    try {
      const rawArgs = params?.arguments;
      if (rawArgs !== undefined && rawArgs !== null && (typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
        throw new TypeError("CRITICAL: 'arguments' must be a plain object when provided.");
      }
      const args = rawArgs ?? {};
      const isPresent = (val) => val !== undefined && val !== null;

      let resultText = '';
      if (name === 'weave_init' || name === 'status_init') {
        const targetDir = args.dir;
        if (!targetDir || typeof targetDir !== 'string') {
          throw new Error("CRITICAL: 'dir' argument is required and must be an absolute path.");
        }
        const initOptions = {
          ...(isPresent(args.type) ? { type: args.type } : {}),
          ...(isPresent(args.status) ? { status: args.status } : {}),
          ...(isPresent(args.instructions_file) ? { instructions_file: args.instructions_file } : {}),
          ...(isPresent(args.inputs) ? { inputs: args.inputs } : {}),
          ...(isPresent(args.outputs) ? { outputs: args.outputs } : {}),
          ...(isPresent(args.conversation_id) ? { conversation_id: args.conversation_id } : {}),
          ...(isPresent(args.reset) ? { reset: args.reset } : {})
        };
        const res = weaveInit(targetDir, initOptions);
        resultText = res.message;
      } else if (name === 'weave_update' || name === 'status_update') {
        const targetDir = args.dir;
        if (!targetDir || typeof targetDir !== 'string') {
          throw new Error("CRITICAL: 'dir' argument is required and must be an absolute path.");
        }
        const status = args.status;
        const progress = isPresent(args.progress) ? args.progress : null;
        const outputs = isPresent(args.outputs)
          ? args.outputs
          : (isPresent(args.deliverable) ? args.deliverable : null);
        const hasConversationId = isPresent(args.conversation_id);
        if (!isPresent(status) && !hasConversationId) {
          throw new Error("CRITICAL: 'status' argument is required for weave_update (unless recording 'conversation_id').");
        }
        const options = {
          ...(isPresent(args.type) ? { type: args.type } : {}),
          ...(isPresent(args.mirror_to) ? { mirrorTo: args.mirror_to } : {}),
          ...(hasConversationId ? { conversationId: args.conversation_id } : {})
        };
        const res = weaveUpdate(targetDir, status ?? null, progress, outputs, options);
        resultText = res.message;
      } else if (name === 'weave_verify' || name === 'status_verify') {
        const targetDir = args.dir;
        if (!targetDir || typeof targetDir !== 'string') {
          throw new Error("CRITICAL: 'dir' argument is required and must be an absolute path.");
        }
        const expectedRole = isPresent(args.expected_role)
          ? args.expected_role
          : (isPresent(args.expected_id) ? args.expected_id : null);
        const res = weaveVerify(targetDir, expectedRole);
        const pendingSummary = res.pending_inputs && res.pending_inputs.length > 0
          ? ` | Pending inputs (not on disk yet — HALT if required for current task): ${JSON.stringify(res.pending_inputs)}`
          : '';
        const inputsSummary = res.inputs && res.inputs.length > 0
          ? ` | Verified inputs: ${JSON.stringify(res.inputs)} | Resolved paths: ${JSON.stringify(res.resolved_inputs)}${pendingSummary}`
          : '';
        resultText = `WEAVE_VERIFY_OK: Agent verified as '${res.agent_id}' (Current status: ${res.status}${inputsSummary})`;
      } else if (name === 'weave_read' || name === 'status_read') {
        const hasDir = isPresent(args.dir);
        const hasDirs = isPresent(args.dirs);
        const hasStageDir = isPresent(args.stage_dir);
        const targetCount = Number(hasDir) + Number(hasDirs) + Number(hasStageDir);
        if (targetCount === 0) {
          throw new Error("CRITICAL: 'dir' argument is required and must be an absolute path (or provide 'dirs' / 'stage_dir' for batch verification).");
        }
        if (targetCount > 1) {
          throw new Error("CRITICAL: Provide exactly one of 'dir', 'dirs', or 'stage_dir' to weave_read.");
        }
        const expectedOutputs = args.expected_outputs !== undefined ? args.expected_outputs : args.expected_deliverable;
        const expectedStatus = isPresent(args.expected_status) ? args.expected_status : undefined;
        const hasMirrorTo = isPresent(args.mirror_to);
        if (hasDir) {
          if (!args.dir || typeof args.dir !== 'string') {
            throw new Error("CRITICAL: 'dir' argument is required and must be an absolute path.");
          }
          const readOptions = hasMirrorTo ? { mirrorTo: args.mirror_to } : {};
          const res = weaveRead(args.dir, expectedOutputs, expectedStatus, readOptions);
          resultText = JSON.stringify(res, null, 2);
        } else {
          const batchRes = weaveReadBatch({
            ...(hasDirs ? { dirs: args.dirs } : {}),
            ...(hasStageDir ? { stage_dir: args.stage_dir } : {}),
            ...(expectedOutputs !== undefined ? { expected_outputs: expectedOutputs } : {}),
            ...(expectedStatus !== undefined ? { expected_status: expectedStatus } : {}),
            ...(hasMirrorTo ? { mirror_to: args.mirror_to } : {})
          });
          resultText = formatBatchReadResult(batchRes);
        }
      } else if (name === 'weave_discover_agents' || name === 'discover_agents') {
        const directory = args.directory;
        if (!directory || typeof directory !== 'string') {
          throw new Error("CRITICAL: 'directory' argument is required and must be an absolute path.");
        }
        const filterStatus = args.filter_status !== undefined ? args.filter_status : 'initialized';
        const limit = isPresent(args.limit) ? args.limit : undefined;
        const res = discoverAgents(directory, filterStatus, limit);
        resultText = JSON.stringify(res, null, 2);
      } else {
        return sendLine({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Tool not found: ${name}` }
        });
      }

      return sendLine({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: resultText }]
        }
      });
    } catch (err) {
      const errorText = typeof err?.message === 'string' && err.message.length > 0
        ? err.message
        : String(err ?? 'Unknown error');
      return sendLine({
        jsonrpc: '2.0',
        id,
        result: {
          isError: true,
          content: [{ type: 'text', text: errorText }]
        }
      });
    }
  }

  return sendLine({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  });
}

/**
 * Checks whether `mcp_server.mjs` was invoked directly as the Node CLI entrypoint
 * (including via symlinked bin wrappers whose basename differs from `mcp_server.mjs`).
 * @param {string | undefined} [argv1=process.argv[1]]
 * @param {string} [moduleUrl=import.meta.url]
 * @returns {boolean}
 */
export function isDirectCliExecution(argv1 = process.argv[1], moduleUrl = import.meta.url) {
  if (!argv1 || typeof argv1 !== 'string') return false;
  try {
    return fs.realpathSync(path.resolve(argv1)) === fs.realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return path.basename(argv1) === 'mcp_server.mjs';
  }
}

// Start stdio interface if run directly
if (isDirectCliExecution()) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      handleMessage(parsed);
    } catch (err) {
      sendLine({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` }
      });
    }
  });
}
