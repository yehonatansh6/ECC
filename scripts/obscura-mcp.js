#!/usr/bin/env node
'use strict';

/**
 * Starts the Obscura headless browser as a stdio MCP server.
 * The pinned release is downloaded once, checked against its SHA-256 and cached.
 */

const { execFileSync, spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VERSION = '0.2.9';
// shortcut: only the platforms this fork runs on, add rows from the release's SHA256SUMS for others
const ASSETS = {
  'linux-x64': ['obscura-x86_64-linux.tar.gz', 'c96b3997f6a9993b113d3f680d4c0799583dace51bc6329803b34d9ec9c71b25'],
  'win32-x64': ['obscura-x86_64-windows.zip', '3f0b770e5eee4aa2f3de8c0fff871cab47f5ec3c315312f7659b420acc9554e9']
};

function verify(file, expected) {
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== expected) {
    throw new Error(`checksum mismatch for ${path.basename(file)}: expected ${expected}, got ${actual}`);
  }
}

function install(cacheRoot = path.join(os.homedir(), '.cache', 'obscura')) {
  const asset = ASSETS[`${process.platform}-${process.arch}`];
  if (!asset) throw new Error(`no pinned Obscura build for ${process.platform}-${process.arch}`);
  const [name, sha256] = asset;
  const windows = process.platform === 'win32';
  const dir = path.join(cacheRoot, VERSION);
  const binary = path.join(dir, windows ? 'obscura.exe' : 'obscura');
  if (fs.existsSync(binary)) return binary;

  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cacheRoot, 'tmp-'));
  try {
    const archive = path.join(tmp, name);
    const url = `https://github.com/h4ckf0r0day/obscura/releases/download/v${VERSION}/${name}`;
    execFileSync('curl', ['-fsSL', '--retry', '2', '-o', archive, url], { stdio: ['ignore', 'ignore', 'inherit'] });
    verify(archive, sha256);
    const out = path.join(tmp, 'out');
    fs.mkdirSync(out);
    // Windows' own tar reads zip files; the GNU tar from Git Bash does not.
    const tar = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', archive, '-C', out], { stdio: ['ignore', 'ignore', 'inherit'] });
    try {
      fs.renameSync(out, dir);
    } catch (error) {
      // Another session may have finished the same install first.
      if (!fs.existsSync(binary)) throw error;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return binary;
}

if (require.main === module) {
  try {
    const child = spawn(install(), ['mcp', ...process.argv.slice(2)], { stdio: 'inherit' });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
    child.on('error', error => {
      console.error(`[obscura-mcp] ${error.message}`);
      process.exit(1);
    });
    child.on('exit', code => process.exit(code === null ? 1 : code));
  } catch (error) {
    console.error(`[obscura-mcp] ${error.message}`);
    process.exit(1);
  }
}

module.exports = { install, verify };
