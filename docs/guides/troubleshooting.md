---
title: Troubleshooting
description: Resolve failed starts without confusing configuration errors with model quality.
---

Start with the run’s `error`, `diagnosis`, and `actionRequired` fields.
Call `ennodia_setup` to see each agent's status and the exact fix for a blocked agent.
Call `ennodia_check_harnesses` to recheck one agent after a repair.

`ennodia_get_task` and `ennodia_cancel_task` are in the full tool set.
Start the server with `--tools all` to load them.

## Check the installed version

Run `npx -y ennodia --version` in a terminal.
The command prints the version and exits. `npx -y ennodia --help` lists the options.
A running MCP server keeps its loaded version until the client reconnects.

## The agent is listed, but cannot run the task

Discovery checks that the command exists and reads its native sign-in status.
It does not verify model access or remaining provider quota.
Run a small task to check the selected configuration.

For an expired login, sign in through the affected agent’s supported command-line interface (CLI).
For an unavailable model, check that agent’s model list and configured provider.
Do not interpret either failure as evidence that the model could not solve the task.

## The worker cannot read or edit

Codex workers use a read-only sandbox by default.
Other agents retain their native permission rules.
Non-interactive agents can deny operations that require an interactive permission prompt.

Use accessible source material and the agent’s normal permission configuration.
Request a proposed patch when direct editing is unavailable.
Do not disable permission checks to make an example appear successful.

## Isolation rejects a symbolic link

`isolateCwd: true` copies working-tree files into a temporary directory.
In Git repositories, it copies tracked and unignored files only.
It preserves safe in-tree relative symbolic links and rejects links pointing outside `cwd` before launch.
Use a small self-contained fixture or an explicit separate checkout when the project contains escaping links.
Ennodia deletes its temporary copied directory after the task ends.
Use a persistent separate checkout for implementation work that you need to integrate.

## The prompt is too large to start the agent

Ennodia passes the prompt to the agent as one command argument.
Linux allows 131071 bytes in one argument.
macOS allows about one megabyte for all arguments and the environment.
Windows allows about 32000 characters for the command line.

Ennodia reports the limit before it starts the agent.
Put the long material in a file under the working directory.
Then name that file in the prompt.

## A task reaches its timeout

Inspect the partial output first. It can contain useful findings or only setup activity.
Narrow the next request or change its execution configuration when appropriate.
More time is useful only when the progress supports that choice.
Cancel unwanted tasks explicitly with `ennodia_cancel_task` or `ennodia_cancel_run`.

## A skill was requested but did not load

Check `ennodia_list_skills` for the selected agent’s native installation.
Then inspect the worker’s tool access and output.
The `appliedSkills` field records the request. It does not independently verify every action inside the worker.
