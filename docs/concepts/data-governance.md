---
title: Data governance
description: What Ennodia stores, what it does not store, and where data can leave the machine.
---

Ennodia is local orchestration software. It does not send prompts, source code,
task output, or telemetry to an Ennodia-hosted service. The selected child agent
CLIs can still contact their own model providers according to their own
configuration, subscriptions, and policies.

## What Ennodia stores

Live process state is held in memory while the server runs. It includes run
status, task IDs, command summaries, stdout/stderr captures, failures, timing,
and budget estimates. It also includes Plan Advisor proposals and validation
state, Compare analysis, and final answers.

When `isolateCwd` is enabled, Ennodia copies the requested working directory
to an ephemeral operating-system temporary directory so concurrent workers do
not overwrite one another. Ennodia deletes this scratch copy after the task
becomes terminal and retries cleanup during task pruning and graceful shutdown.
The task's reported `cwd` remains an execution trace, not a persistent artifact path.

In a Git checkout, the copy holds tracked files and untracked files that Git does not ignore.
Files that Git ignores, such as a local `.env` file, stay out of the copy.
A secret in a tracked or unignored file is copied.
Outside a Git checkout, or when `git` is not found, Ennodia copies every file.
That copy can include local secrets.

Both rules skip `.git` and `node_modules`.
The rule for directories outside Git also skips `.venv`, `venv`, and `__pycache__`.

The Judge and Result Advisor receive the workers' answers as text.
They run in a new empty temporary directory, not in the workers' workspace.
Ennodia removes that directory when Compare ends.
Pass `cwd` to `ennodia_start_compare` to give them a workspace.

Isolation keeps a symbolic link that resolves inside the working directory.
It refuses a link that resolves outside, or that does not resolve, before the task starts.
This fail-closed rule prevents an isolated worker from following a link back
outside its scratch directory.
An abrupt process or machine termination can still leave operating-system
temporary files behind.

Terminal run history is stored under `~/.ennodia/history/runs.jsonl` by default.
Each snapshot contains the terminal run view and bounded task views. The final
answer is capped at 80,000 characters. Each task stream is capped at 20,000
characters. Each snapshot keeps the 100 most recent run events and the 50
most recent events of each task. It keeps Judge/Result Advisor output when
Compare ran.

A snapshot stores a 160-character preview of the prompt, not the full prompt.
Stored commands show `<prompt>` in place of the prompt text.
Captured worker output and events can still repeat parts of the prompt.
History does not persist Plan Advisor requests, environment variables,
provider credentials, or raw process environments.

History writes use an append-only hot path. When the file holds more than
1,000 snapshots, compaction keeps the most recent 500 runs.
An interrupted append can lose its current snapshot.
A concurrent append in the short compaction window can also be lost.

A run with `persistSession: true` adds a record to `sessions.jsonl` in the same directory.
The record holds the task ID, harness ID, native session ID, working directory, and model.
It also holds the reasoning effort and native subagent setting.
A follow-up adds a short record that links the two task IDs.
These records hold no prompt or output. The native session itself stays in the harness's own storage.

Set `ENNODIA_HISTORY=0` to disable durable history and the session records. Set
`ENNODIA_HISTORY_DIR=/path/to/dir` to move both files.

## What Ennodia does not know

Budget estimates are preflight input-token estimates, not provider bills. They
exclude provider-side system prompts, file reads performed inside a child
agent, tool loops, output tokens, cache behavior, and private subscription
state. Subscription quota is reported as unknown unless a supported local
surface exposes a reliable value.

## Explicit writes

`ennodia_install_skills` can write bundled `SKILL.md` folders into project or
user skill locations. It defaults to `dryRun: true`, and project-scope installs
require an explicit `cwd`.

Agent upgrades are opt-in. `ENNODIA_AUTO_UPDATE=true` and `ennodia_check_harnesses` with
`upgrade: true` run an agent's own supported updater, which changes that installed agent.
Ennodia records the time and result of each attempt under `~/.local/state/ennodia/harnesses`.
It uses `$XDG_STATE_HOME/ennodia/harnesses` when that variable is set.
See [Supported harnesses](/docs/reference/supported-harnesses/) for the update rules.

## Practical guidance

Use Ennodia for work that you are willing to send to the selected local agent
CLIs. Use `cwd` deliberately. Prefer short staged case files over broad prompts.
Inspect `ennodia_list_harnesses` before sensitive work so the active local tools
are clear.

An `auto` run sends the prompt to three agents, and their answers to the Judge
and Result Advisor. Each agent can use a different model provider. Set
`mode: "single"` or `harnessId` to keep a sensitive task with one agent.
