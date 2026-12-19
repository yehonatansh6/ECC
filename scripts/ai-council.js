#!/usr/bin/env node
'use strict';

/**
 * AI council: run Astra (GPT-6 Astra via Codex CLI) and Neon (Gemini 4 Neon via
 * Antigravity CLI `agy`) on the machine where both are signed in, so any Claude
 * session that can write a file there can consult them.
 *
 *   node ai-council.js ask <astra|neon|both> --prompt-file F [--cwd D] [--effort E] [--write]
 *   node ai-council.js watch [--dir D]      mailbox: D/inbox/<id>.json -> D/outbox/<id>.json
 *
 * Job JSON: { agent, prompt, cwd?, effort?, write?, model?, timeout_min? }
 * Read jobs are the default: Codex runs in its read-only sandbox; agy gets --sandbox
 * and a read-only instruction (agy has no hard read-only mode in headless print).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const AGENTS = ['astra', 'neon'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const DEFAULT_EFFORT = 'low'; // subscription quota is scarce; ask for more per job
const DEFAULT_TIMEOUT_MIN = 20;
const MAX_TIMEOUT_MIN = 60;
const MAX_PROMPT_ARG = 20000; // Windows caps a command line at 32767 chars
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const READ_ONLY_NOTE = 'READ-ONLY TASK: do not create, edit, move or delete any file. Answer in your reply.\n\n';

function validateJob(raw) {
  const job = { ...raw };
  const agents = job.agent === 'both' ? AGENTS : [job.agent];
  if (!agents.every(a => AGENTS.includes(a))) throw new Error(`agent must be astra, neon or both, got ${job.agent}`);
  if (typeof job.prompt !== 'string' || !job.prompt.trim()) throw new Error('prompt is required');
  job.effort = job.effort || DEFAULT_EFFORT;
  if (!EFFORTS.includes(job.effort)) throw new Error(`effort must be one of ${EFFORTS.join(', ')}`);
  job.cwd = path.resolve(job.cwd || os.homedir());
  if (!fs.existsSync(job.cwd) || !fs.statSync(job.cwd).isDirectory()) throw new Error(`cwd is not a folder: ${job.cwd}`);
  job.write = job.write === true;
  job.timeout_min = Math.min(MAX_TIMEOUT_MIN, Math.max(1, Number(job.timeout_min) || DEFAULT_TIMEOUT_MIN));
  if (job.model !== undefined && !/^[A-Za-z0-9._-]+$/.test(job.model)) throw new Error('bad model id');
  return { job, agents };
}

function codexArgs(job, outFile) {
  const args = [
    'exec',
    '--skip-git-repo-check',
    '-c',
    `model_reasoning_effort="${job.effort}"`,
    '-c',
    'approval_policy="never"',
    '-s',
    job.write ? 'workspace-write' : 'read-only',
    '-C',
    job.cwd,
    '-o',
    outFile
  ];
  if (job.model) args.push('-m', job.model);
  args.push('-'); // prompt on stdin: no quoting or length limits
  return args;
}

// agy model ids carry the effort (gemini-4-neon-low..xhigh); it has no max tier.
function agyArgs(job, promptArg) {
  const model = job.model || `gemini-4-neon-${job.effort === 'max' ? 'xhigh' : job.effort}`;
  const args = ['-p', promptArg, '--model', model, '--output-format', 'json', '--print-timeout', `${job.timeout_min}m`];
  args.push(...(job.write ? ['--mode', 'accept-edits'] : ['--sandbox']));
  return args;
}

function run(cmd, args, { cwd, input, timeoutMs }) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(cmd, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    // child.kill() on Windows leaves the CLI's own child processes running
    const kill = () => (process.platform === 'win32' ? spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']) : child.kill());
    const timer = setTimeout(kill, timeoutMs);
    child.stdout.on('data', d => {
      stdout += d;
    });
    child.stderr.on('data', d => {
      stderr += d;
    });
    child.on('error', err => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${err.message}`, seconds: 0 });
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, seconds: Math.round((Date.now() - started) / 1000) });
    });
    child.stdin.on('error', () => {}); // child may exit before reading stdin
    child.stdin.end(input || '');
  });
}

async function askAgent(agent, job, workDir) {
  const prompt = job.write ? job.prompt : READ_ONLY_NOTE + job.prompt;
  const timeoutMs = job.timeout_min * 60_000 + 30_000;
  if (agent === 'astra') {
    const outFile = path.join(workDir, `astra-${Date.now()}-${process.pid}.txt`);
    const r = await run('codex', codexArgs(job, outFile), { cwd: job.cwd, input: prompt, timeoutMs });
    const answer = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
    fs.rmSync(outFile, { force: true });
    const tokens = (r.stderr.match(/tokens used\s+([\d,]+)/) || [])[1];
    const model = (r.stderr.match(/^model:\s*(\S+)/m) || [])[1];
    return { agent, model, ok: r.code === 0 && !!answer, exit_code: r.code, seconds: r.seconds, tokens, answer, stderr_tail: r.stderr.slice(-2000) };
  }
  let promptArg = prompt;
  if (prompt.length > MAX_PROMPT_ARG) {
    const file = path.join(workDir, `neon-task-${Date.now()}-${process.pid}.md`);
    fs.writeFileSync(file, prompt);
    promptArg = `${job.write ? '' : READ_ONLY_NOTE}Your full task is in the file ${file}. Read it and do it.`;
  }
  const args = agyArgs(job, promptArg);
  const r = await run('agy', args, { cwd: job.cwd, timeoutMs });
  let parsed = {};
  try {
    parsed = JSON.parse(r.stdout.trim().split('\n').pop());
  } catch {
    /* answer stays empty */
  }
  return {
    agent,
    model: args[args.indexOf('--model') + 1],
    ok: r.code === 0 && parsed.status === 'SUCCESS',
    exit_code: r.code,
    seconds: r.seconds,
    tokens: parsed.usage && parsed.usage.total_tokens,
    answer: parsed.response || parsed.error || '',
    stderr_tail: r.stderr.slice(-2000)
  };
}

async function runJob(raw, workDir) {
  const { job, agents } = validateJob(raw);
  fs.mkdirSync(workDir, { recursive: true });
  const results = await Promise.all(agents.map(a => askAgent(a, job, workDir)));
  return { cwd: job.cwd, effort: job.effort, write: job.write, results };
}

function toMarkdown(id, result) {
  return result.results
    .map(
      r =>
        `# ${r.agent === 'astra' ? 'Astra (GPT-6 Astra)' : 'Neon (Gemini 4 Neon)'}: ${id}\n\n` +
        `model: ${r.model || '?'} | ok: ${r.ok} | ${r.seconds}s | tokens: ${r.tokens || '?'}\n\n${r.answer || '(no answer)\n\n' + r.stderr_tail}\n`
    )
    .join('\n---\n\n');
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function watch(dir) {
  const sub = n => path.join(dir, n);
  ['inbox', 'running', 'outbox', 'done', 'work'].forEach(n => fs.mkdirSync(sub(n), { recursive: true }));
  const lock = sub('watcher.pid');
  if (fs.existsSync(lock) && alive(Number(fs.readFileSync(lock, 'utf8')))) {
    console.error('[ai-council] already running');
    return;
  }
  fs.writeFileSync(lock, String(process.pid));
  // Jobs cut off by a crash or reboot: rerun read-only ones, report write ones (a rerun could repeat edits).
  for (const name of fs.readdirSync(sub('running'))) {
    const file = path.join(sub('running'), name);
    let job = {};
    try { job = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* treated as read-only */ }
    if (job.write === true) {
      const id = name.replace(/\.json$/, '');
      fs.writeFileSync(path.join(sub('outbox'), `${id}.md`), 'error: interrupted (watcher restarted); not rerun because it was a write job\n');
      fs.writeFileSync(path.join(sub('outbox'), `${id}.json`), JSON.stringify({ id, status: 'error', error: 'interrupted', results: [] }, null, 2));
      fs.renameSync(file, path.join(sub('done'), name));
    } else {
      fs.renameSync(file, path.join(sub('inbox'), name));
    }
  }
  const busy = new Set();
  const beat = () => fs.writeFileSync(sub('status.json'), JSON.stringify({ pid: process.pid, updated: new Date().toISOString(), running: [...busy] }));
  for (;;) {
    beat();
    for (const name of fs.readdirSync(sub('inbox')).filter(n => n.endsWith('.json'))) {
      const id = name.slice(0, -5);
      if (!ID.test(id) || busy.has(id)) continue;
      const age = Date.now() - fs.statSync(path.join(sub('inbox'), name)).mtimeMs;
      if (age < 2000) continue; // a remote copy may still be writing it
      const running = path.join(sub('running'), name);
      try {
        fs.renameSync(path.join(sub('inbox'), name), running);
      } catch {
        continue;
      } // still being written
      busy.add(id);
      (async () => {
        let out;
        try {
          const job = JSON.parse(fs.readFileSync(running, 'utf8'));
          job.cwd = job.cwd || path.resolve(dir, '..', '..'); // mailbox lives in <workspace>\_claude\council
          out = { id, status: 'done', ...(await runJob(job, sub('work'))) };
        } catch (err) {
          out = { id, status: 'error', error: err.message, results: [] };
        }
        out.finished = new Date().toISOString();
        fs.writeFileSync(path.join(sub('outbox'), `${id}.md`), out.status === 'done' ? toMarkdown(id, out) : `error: ${out.error}\n`);
        fs.writeFileSync(path.join(sub('outbox'), `${id}.json`), JSON.stringify(out, null, 2)); // written last: its presence means finished
        try {
          fs.renameSync(running, path.join(sub('done'), name));
        } catch {
          /* keep going */
        }
        busy.delete(id);
      })();
    }
    await new Promise(r => setTimeout(r, 3000));
  }
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(argv) {
  const [cmd, agent, ...rest] = argv;
  if (cmd === 'watch') {
    const args = [agent, ...rest].filter(Boolean);
    return watch(path.resolve(flag(args, '--dir') || path.join(os.homedir(), 'ai-council')));
  }
  if (cmd === 'ask') {
    const file = flag(rest, '--prompt-file');
    if (!file) throw new Error('--prompt-file is required');
    const job = { agent, prompt: fs.readFileSync(file, 'utf8'), cwd: flag(rest, '--cwd'), effort: flag(rest, '--effort'), write: rest.includes('--write') };
    const out = await runJob(job, path.join(os.tmpdir(), 'ai-council'));
    process.stdout.write(toMarkdown(path.basename(file), out));
    return;
  }
  console.error('usage: ai-council.js ask <astra|neon|both> --prompt-file F [--cwd D] [--effort E] [--write] | watch [--dir D]');
  process.exitCode = 2;
}

if (require.main === module)
  main(process.argv.slice(2)).catch(err => {
    console.error(`[ai-council] ${err.message}`);
    process.exit(1);
  });

module.exports = { validateJob, codexArgs, agyArgs, toMarkdown, runJob };
