/**
 * Frontmatter parser and serializer for WeaveMX weave.md files.
 */

export const ALLOWED_FRONTMATTER_KEYS = new Set([
  'type',
  'status',
  'instructions_file',
  'inputs',
  'outputs',
  'conversation_id',
  'updated_at'
]);

const FORBIDDEN_FRONTMATTER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_FRONTMATTER_KEY_REGEX = /^[A-Za-z0-9_-]+$/;

/**
 * Parses an inline YAML flow sequence (`[...]` -> `string[]`), falling back to the raw string
 * if a quote inside the brackets is unclosed.
 * @param {string} val
 * @returns {string[] | string}
 */
function parseFlowArray(val) {
  const inner = val.slice(1, -1).trim();
  if (inner === '') return [];

  try {
    const parsed = JSON.parse(val);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item));
    }
  } catch {
    // Fall through to quote-aware YAML flow-sequence tokenizer (single quotes / unquoted items)
  }

  const items = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      current += ch;
      if (ch === '\\' && i + 1 < inner.length) {
        current += inner[++i];
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      current += ch;
      if (ch === "'" && inner[i + 1] === "'") {
        current += inner[++i];
      } else if (ch === "'") {
        quote = null;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && current.trim() === '') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ',') {
      const token = current.trim();
      if (token !== '') {
        items.push(String(parseScalarValue(token)));
      }
      current = '';
      continue;
    }
    current += ch;
  }

  if (quote !== null) {
    return val;
  }

  const tail = current.trim();
  if (tail !== '') {
    items.push(String(parseScalarValue(tail)));
  }
  return items;
}

/**
 * Unquotes a scalar YAML string value (or inline `[...]` flow sequence).
 * @param {string} raw 
 * @returns {unknown}
 */
function parseScalarValue(raw) {
  const val = raw.trim();
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    try {
      return JSON.parse(val);
    } catch {
      return val.slice(1, -1);
    }
  }
  if (val.length >= 2 && val.startsWith("'") && val.endsWith("'")) {
    return val.slice(1, -1).replace(/''/g, "'");
  }
  if (val === 'true') return true;
  if (val === 'false') return false;
  if (val === 'null' || val === '~') return null;
  if (val.startsWith('[') && val.endsWith(']')) return parseFlowArray(val);
  if (val !== '' && !Number.isNaN(Number(val))) return Number(val);
  return val;
}

/**
 * Parses frontmatter from a markdown string, supporting multi-line YAML lists (e.g. inputs).
 * @param {string} content 
 * @returns {{ frontmatter: Record<string, unknown>, body: string }}
 */
export function parseFrontmatter(content) {
  if (typeof content !== 'string') {
    throw new TypeError('CRITICAL: Content must be a string to parse frontmatter.');
  }
  const clean = content.replace(/^\uFEFF/, '').trimStart();
  const match = clean.match(/^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??---[ \t]*(?:\r?\n([\s\S]*)|$)/);
  if (!match) {
    return { frontmatter: {}, body: clean };
  }
  const yamlBlock = match[1] ?? '';
  const body = match[2] ?? '';
  const frontmatter = {};
  let currentListKey = null;

  function finalizePendingListKey() {
    if (
      currentListKey !== null &&
      Array.isArray(frontmatter[currentListKey]) &&
      frontmatter[currentListKey].length === 0
    ) {
      frontmatter[currentListKey] = null;
    }
    currentListKey = null;
  }

  for (const line of yamlBlock.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentListKey && /^-(?:[ \t]|$)/.test(trimmed)) {
      const itemRaw = trimmed.slice(1).trim();
      frontmatter[currentListKey].push(String(parseScalarValue(itemRaw)));
      continue;
    }

    finalizePendingListKey();
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    if (!SAFE_FRONTMATTER_KEY_REGEX.test(key) || FORBIDDEN_FRONTMATTER_KEYS.has(key)) {
      continue;
    }
    const rawVal = trimmed.slice(colonIdx + 1).trim();

    if (rawVal === '') {
      frontmatter[key] = [];
      currentListKey = key;
    } else {
      frontmatter[key] = parseScalarValue(rawVal);
    }
  }

  finalizePendingListKey();
  return { frontmatter, body };
}

/**
 * Serializes frontmatter and markdown body. Enforces strict closed 7-key schema by default
 * (unless `options.allowExtraKeys === true` for legacy sidecar metadata tools).
 * @param {Record<string, unknown>} frontmatter 
 * @param {string} body 
 * @param {{ allowExtraKeys?: boolean }} [options={}]
 * @returns {string}
 */
export function serializeStatus(frontmatter, body, options = {}) {
  if (!frontmatter || typeof frontmatter !== 'object') {
    throw new TypeError('CRITICAL: Frontmatter must be a non-null object.');
  }
  const allowExtraKeys = Boolean(options && options.allowExtraKeys);
  for (const key of Object.keys(frontmatter)) {
    if (!SAFE_FRONTMATTER_KEY_REGEX.test(key) || FORBIDDEN_FRONTMATTER_KEYS.has(key)) {
      throw new Error(`CRITICAL: Invalid frontmatter key '${key}'.`);
    }
    if (!allowExtraKeys && !ALLOWED_FRONTMATTER_KEYS.has(key)) {
      throw new Error(`CRITICAL: Forbidden frontmatter key '${key}'. The weave.md schema is strictly closed to: ${Array.from(ALLOWED_FRONTMATTER_KEYS).join(', ')}`);
    }
  }
  const lines = ['---'];
  for (const [key, val] of Object.entries(frontmatter)) {
    if (val === undefined) continue;
    if (val === null) {
      lines.push(`${key}: null`);
    } else if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const item of val) {
          lines.push(`  - ${JSON.stringify(String(item))}`);
        }
      }
    } else if (typeof val === 'string') {
      lines.push(`${key}: ${JSON.stringify(val)}`);
    } else {
      lines.push(`${key}: ${val}`);
    }
  }
  lines.push('---');
  return body ? `${lines.join('\n')}\n\n${body.trim()}\n` : `${lines.join('\n')}\n`;
}
