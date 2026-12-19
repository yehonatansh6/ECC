/**
 * Tests for scripts/ai-council.js
 *
 * Run with: node tests/scripts/ai-council.test.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateJob, codexArgs, agyArgs, runJob } = require('../../scripts/ai-council');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${err.message}`);
    failed++;
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-council-test-'));

(async () => {
  console.log('\n=== Testing ai-council.js ===\n');

  await test('validateJob applies defaults and expands both', () => {
    const { job, agents } = validateJob({ agent: 'both', prompt: 'hi', cwd: tmp });
    assert.deepStrictEqual(agents, ['astra', 'neon']);
    assert.strictEqual(job.effort, 'low');
    assert.strictEqual(job.write, false);
    assert.strictEqual(job.timeout_min, 20);
  });

  await test('validateJob rejects bad agent, effort, cwd, model and empty prompt', () => {
    assert.throws(() => validateJob({ agent: 'gpt', prompt: 'x', cwd: tmp }), /agent/);
    assert.throws(() => validateJob({ agent: 'astra', prompt: ' ', cwd: tmp }), /prompt/);
    assert.throws(() => validateJob({ agent: 'astra', prompt: 'x', cwd: tmp, effort: 'ultra' }), /effort/);
    assert.throws(() => validateJob({ agent: 'astra', prompt: 'x', cwd: path.join(tmp, 'nope') }), /cwd/);
    assert.throws(() => validateJob({ agent: 'astra', prompt: 'x', cwd: tmp, model: 'a b; rm' }), /model/);
  });

  await test('validateJob caps timeout and only accepts literal true for write', () => {
    const { job } = validateJob({ agent: 'neon', prompt: 'x', cwd: tmp, timeout_min: 999, write: 'yes' });
    assert.strictEqual(job.timeout_min, 60);
    assert.strictEqual(job.write, false);
  });

  await test('codexArgs is read-only by default and workspace-write on write', () => {
    const read = codexArgs({ effort: 'high', write: false, cwd: tmp }, 'o.txt');
    assert.ok(read.includes('read-only'));
    assert.ok(read.includes('approval_policy="never"'));
    assert.strictEqual(read[read.length - 1], '-');
    assert.ok(!read.includes('-m'));
    const write = codexArgs({ effort: 'low', write: true, cwd: tmp, model: 'gpt-6.3-astra' }, 'o.txt');
    assert.ok(write.includes('workspace-write'));
    assert.ok(write.includes('gpt-6.3-astra'));
  });

  await test('agyArgs maps effort to a Neon model id and max to xhigh', () => {
    assert.ok(agyArgs({ effort: 'medium', write: false, timeout_min: 5 }, 'p').includes('gemini-4-neon-medium'));
    const max = agyArgs({ effort: 'max', write: true, timeout_min: 5 }, 'p');
    assert.ok(max.includes('gemini-4-neon-xhigh'));
    assert.ok(max.includes('accept-edits'));
    assert.ok(agyArgs({ effort: 'high', write: false, timeout_min: 5 }, 'p').includes('--sandbox'));
  });

  if (process.platform !== 'win32') {
    await test('runJob runs both agents through stub CLIs and parses answers', async () => {
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      // Stub codex: read stdin, write the -o file, print token count to stderr.
      fs.writeFileSync(
        path.join(bin, 'codex'),
        '#!/bin/sh\nout=""; prev=""\nfor a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done\ncat > /dev/null\necho "ASTRA_ANSWER" > "$out"\necho "model: gpt-test-astra" >&2; echo "tokens used" >&2; echo "1,234" >&2\n',
        { mode: 0o755 }
      );
      fs.writeFileSync(path.join(bin, 'agy'), '#!/bin/sh\necho \'{"status":"SUCCESS","response":"NEON_ANSWER","usage":{"total_tokens":99}}\'\n', { mode: 0o755 });
      const oldPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
      try {
        const out = await runJob({ agent: 'both', prompt: 'hello', cwd: tmp }, path.join(tmp, 'work'));
        const [astra, neon] = out.results;
        assert.strictEqual(astra.ok, true);
        assert.strictEqual(astra.answer.trim(), 'ASTRA_ANSWER');
        assert.strictEqual(astra.tokens, '1,234');
        assert.strictEqual(astra.model, 'gpt-test-astra');
        assert.strictEqual(neon.model, 'gemini-4-neon-low');
        assert.strictEqual(neon.ok, true);
        assert.strictEqual(neon.answer, 'NEON_ANSWER');
        assert.strictEqual(neon.tokens, 99);
      } finally {
        process.env.PATH = oldPath;
      }
    });
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
