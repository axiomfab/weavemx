#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(__filename), '..');
const DEFAULT_TESTS_DIR = path.join(REPO_ROOT, 'tests');

/**
 * Discovers top-level `tests/*.mjs` suite files in deterministic lexicographical order
 * without relying on POSIX shell glob expansion (broken in Windows `cmd.exe`) or
 * Node 21+ internal `--test` glob patterns (unsupported in Node 18 and Node 20).
 * @param {string} [testsDir=DEFAULT_TESTS_DIR]
 * @returns {string[]}
 */
export function discoverTestFiles(testsDir = DEFAULT_TESTS_DIR) {
  if (!testsDir || typeof testsDir !== 'string' || !fs.existsSync(testsDir) || !fs.statSync(testsDir).isDirectory()) {
    throw new Error(`CRITICAL: Tests directory not found: '${testsDir}'`);
  }
  const files = fs.readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.mjs'))
    .map((entry) => path.join(testsDir, entry.name))
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new Error(`CRITICAL: No .mjs test files found in '${testsDir}'`);
  }
  return files;
}

function isDirectCliExecution(argv1 = process.argv[1]) {
  if (!argv1 || typeof argv1 !== 'string') return false;
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(argv1) === __filename;
  }
}

if (isDirectCliExecution()) {
  try {
    const extraArgs = process.argv.slice(2);
    const testFiles = discoverTestFiles();
    const res = spawnSync(process.execPath, ['--test', ...extraArgs, ...testFiles], {
      cwd: REPO_ROOT,
      stdio: 'inherit'
    });
    if (res.error) {
      throw res.error;
    }
    process.exitCode = res.status ?? 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
