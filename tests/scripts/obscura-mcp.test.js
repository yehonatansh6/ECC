'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { install, verify } = require('../../scripts/obscura-mcp');

const tests = {
  'verify accepts a matching checksum and rejects a tampered file': dir => {
    const file = path.join(dir, 'archive');
    fs.writeFileSync(file, 'good');
    const sha256 = crypto.createHash('sha256').update('good').digest('hex');
    verify(file, sha256);
    fs.writeFileSync(file, 'tampered');
    assert.throws(() => verify(file, sha256), /checksum mismatch/);
  },
  'install reuses the cached binary without downloading': dir => {
    if (!['linux-x64', 'win32-x64'].includes(`${process.platform}-${process.arch}`)) {
      assert.throws(() => install(dir), /no pinned Obscura build/);
      return;
    }
    const cached = path.join(dir, '0.2.9', process.platform === 'win32' ? 'obscura.exe' : 'obscura');
    fs.mkdirSync(path.dirname(cached));
    fs.writeFileSync(cached, 'binary');
    assert.strictEqual(install(dir), cached);
    assert.deepStrictEqual(fs.readdirSync(dir), ['0.2.9']);
  }
};

let passed = 0;
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'obscura-mcp-'));
  try {
    fn(dir);
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (error) {
    console.log(`  ✗ ${name}\n    ${error.message}`);
    failed++;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.log(`Passed: ${passed}\nFailed: ${failed}`);
process.exit(failed ? 1 : 0);
