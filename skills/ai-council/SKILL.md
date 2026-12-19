---
name: ai-council
description: Consult Astra (GPT-6 Astra via Codex CLI) and Neon (Gemini 4 Neon via Antigravity CLI) on the user's PC from any Claude thread, and split work between Claude, Astra and Neon. Use for every non-trivial plan, decision, code review, hard bug or research question in the VibeCoding project.
metadata:
  origin: ECC
---

# AI Council: Claude + Astra + Neon

The user pays for ChatGPT (Codex, GPT-6 Astra) and Google AI (Antigravity, Gemini 4 Neon) as well as Claude. Both CLIs are signed in on the user's Windows PC. `scripts/ai-council.js` runs there as a hidden logon task ("Claude AI Council") and answers jobs dropped into a mailbox folder, so a thread never waits on a Remote Control session to reach them. The installer is `scripts/ai-council-install.ps1`, kept next to `ai-council.js` in the mailbox folder as `install-council.ps1`.

## When to Use

- Any plan or decision with more than one reasonable option: ask both, then decide.
- Review of a non-trivial diff before a PR is marked ready (Astra), alongside ECC's own reviewers.
- A bug that survived one fix attempt: ask both for root-cause hypotheses.
- Research: have Neon (web-grounded) and Astra each research independently, then reconcile.
- Skip it for trivial edits, chit-chat, or anything the user marked private.

## Who does what

| Role | Owner | Why |
|---|---|---|
| Orchestrator, talks to the user, writes and commits code, owns PRs | Claude (Opus 5.5) | Has the repo, the tools, memory and the user's context |
| Independent reviewer, architecture and debugging second opinion | Astra (`gpt-6.3-astra`, Codex default) | Different provider, no shared blind spots; ECC `/astra-review` already uses it |
| Fast planner and researcher, long-context reading, alternative designs | Neon (`gemini-4-neon-*`) | Google ranks it #1 on the Artificial Analysis Coding Agent Index; fast; Antigravity has browsing |

Claude stays the only writer by default (jobs are read-only). Give Astra or Neon a `"write": true` job only for an isolated, reversible task in a folder Claude will check afterwards.

Decision rule: when Astra and Neon agree with Claude, act. When they disagree on something that changes the user's goal or can't be undone, put the options on a decision card with each model's view. Otherwise pick the best-supported option and say which model disagreed and why.

## How It Works

Mailbox on the PC: `C:\Users\totke\Desktop\Claudia\_claude\council\` (the project's pre-approved folder).

1. Write the job JSON in the container, e.g. `/mnt/project-files/ai-council/jobs/<id>.json`:

   ```json
   {"agent": "both", "prompt": "...", "cwd": "C:\\Users\\totke\\...", "effort": "high", "write": false, "timeout_min": 20}
   ```

   `agent`: `astra`, `neon` or `both`. `effort`: `low`, `medium`, `high`, `xhigh`, `max` (Neon tops out at xhigh). `id`: letters, digits, `.`, `_`, `-`.
2. Copy it into `...\_claude\council\inbox\<id>.json` with `device_commit_files`. The watcher waits 2 s after the last write, then runs it.
3. Do other work. Check back with `device_stage_files` on `...\outbox\<id>.json`: it appears only when the job is finished (`status` `done` or `error`, one entry per agent in `results` with `ok`, `seconds`, `tokens`, `answer`). `<id>.md` holds the answers as readable markdown. Use a `send_later` wake for long jobs instead of a sleep loop.
4. Health check: `...\status.json` has `updated` refreshed every 3 s. If it is stale, reinstall from a Remote Control worker: `powershell -ExecutionPolicy Bypass -File "...\_claude\council\install-council.ps1"` (`-Uninstall` removes it).

Folder tools are withheld while this thread has a Remote Control session open. In that case ask the RC worker to run `node "...\_claude\council\ai-council.js" ask both --prompt-file <file> --cwd <dir> --effort high` directly.

## Quota

The user has about 2 weeks of both subscriptions left (from 2026-12-19). Codex's own config defaults to `max` effort, which cost ~25k tokens for a one-line reply. Jobs that omit `effort` run at `low`. Use `low` for quick checks, `high` for decisions and reviews, and `xhigh`/`max` only for the hardest problems. Ask both models in one job, and put all context in the prompt so neither has to re-explore. Check remaining quota with `agy usage` and the `rate_limits` events of `codex exec --json`.

## Privacy

A job sends its prompt to OpenAI and/or Google under the user's own accounts. Never put secrets, tokens or other people's private data in a prompt.

## Examples

Decision:

```json
{"agent": "both", "effort": "high", "prompt": "We need X. Options: A (...), B (...). Constraints: ... Which option, why, and what would change your answer? Under 300 words."}
```

Review of a project folder on the PC:

```json
{"agent": "astra", "effort": "high", "cwd": "C:\\Users\\totke\\Desktop\\Claudia\\phone-shelf\\shelf-app", "prompt": "Review the uncommitted changes (git diff) for bugs and security issues. List findings by severity with file:line."}
```
