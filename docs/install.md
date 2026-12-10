---
title: Installation for agents
description: A copy-paste installation page for agents that install Ennodia in Codex, Claude Code, OpenCode, Antigravity, and other Model Context Protocol (MCP) clients.
---

This page gives setup instructions to the user's agent.
Install Ennodia as a local Model Context Protocol (MCP) server.
Then connect it to the user's preferred compatible client.

## Copy-Paste prompt

```text
try-ennodia.cherninlab.com
```

The user can send this address in a new or existing agent conversation.
The agent handles the setup steps below.

## Check the environment

1. Identify the user's client and the machine where Ennodia will run.
2. Check that the client can launch a local standard input/output (stdio) MCP server.
3. Check for `npx` with Node.js `18` or newer, or use an official standalone executable.
4. Check for a supported agent command-line interface (CLI) with working provider access.

Use the client's supported configuration method and the tools' official installation instructions.
Preserve existing server entries and unrelated settings.
Use the client's normal permissions.

If the current client cannot launch a local MCP server, explain the missing capability.
Use a compatible local client for Ennodia.
See [Supported Harnesses](/docs/reference/supported-harnesses/) for the worker agents Ennodia can call.

## Install command

Use the npm package for normal MCP client installation:

```sh
npx -y ennodia
```

`npx` downloads the executable for the user's platform.
The executable includes its runtime, dependencies, and bundled skills.
Keep npm optional dependencies enabled so npm can select the platform package.
Run `npx -y ennodia --version` to print the installed version without starting a server.

For installation without npm, download the matching executable from [GitHub Releases](https://github.com/cherninlab/ennodia/releases).
Verify it against the release's `SHA256SUMS` file.
Use its absolute path as the MCP server command, with an empty `args` array.
On macOS and Linux, make the downloaded file executable before starting it.

Standalone targets: macOS arm64 and x64, Linux arm64 and x64, and Windows x64.
Linux builds are available for glibc and musl.

## MCP configuration

Add this server to the user's MCP client configuration:

```json
{
  "mcpServers": {
    "ennodia": {
      "command": "npx",
      "args": ["-y", "ennodia"]
    }
  }
}
```

For source development, install Bun `1.3.14` or newer and use a local Ennodia checkout:

```json
{
  "mcpServers": {
    "ennodia": {
      "command": "bun",
      "args": ["run", "/absolute/path/to/ennodia/src/cli.ts"]
    }
  }
}
```

Ennodia loads eight core tools by default. For Plan Advisor, compositional slices, raw tasks, and skill installation, add `"--tools", "all"` to `args`. See [tool sets](/docs/reference/mcp-tools/#tool-sets).

The configuration above shows the server command and arguments.
Adapt its format to the client's documented configuration method.
Reload the tools or restart the client only when its setup instructions require this step.
Tell the user which step is needed before trying to call Ennodia.

## Get one useful result

Ennodia includes an installation self-check in run results and rechecks.
Its MCP startup instructions carry only installation problems.
The report identifies standalone executables, source checkouts, package installations, and package caches.
It checks the runtime, package version, bundled resources, and filesystem access for temporary workspaces, history, and harness update receipts.
The npm launcher rejects missing or mismatched platform packages before startup.

Report confirmed installation blockers briefly. A running process using an older version needs a reconnect. This does not mean the installation is broken. Do not repeat unchanged warnings.

Call `ennodia_check_harnesses` with `refresh: true` to refresh the installation report and native harness status after a repair. Filesystem access checks do not prove free disk space or future writes. They do not verify provider access or the latest published package version. A global install gives no extra permissions. The user's normal permissions still apply.

Standalone executables contain their core code, runtime, dependencies, and all six bundled skills.
Separate source entrypoints are not required.

After the client exposes Ennodia's tools, start with one small task:

1. Call `ennodia_setup`. Show the user its panel: which agents are ready, and the exact fix for each blocked agent.
2. Choose one ready or unchecked worker for a focused, read-only check from the user's current task.
3. Call `ennodia_run` with `prompt`, `harnessId`, `mode: "single"`, `compare: false`, and the relevant `cwd`.
4. Poll `ennodia_get_run` with the returned `id` as `runId`.
5. Stop when the status is `succeeded`, `failed`, or `cancelled`.
6. Report the useful finding or the specific failure in the user's conversation.

For example, request a read-only check of one function or one documentation claim against its source.
Include the relevant files or task details in the worker prompt.
Request evidence the main agent can inspect.

`ennodia_setup` reads each agent's native sign-in status. It sends no model request.
Model access and provider quota stay unverified until a task runs.
A successful small run verifies the selected worker's configuration.
If provider access is missing, identify the affected worker and its normal login or configuration step.

The first run does not require separate planning, budget estimation, or Compare calls.
These tools remain available for larger tasks.
See [MCP Tools](/docs/reference/mcp-tools/) for exact parameters and identifiers (IDs).

## Installed components

Ennodia is a local MCP server. It lets the user's main agent request help from
other installed agent CLI programs during the same task.

The number of agents is not the primary benefit. Ennodia uses current local
installs, subscriptions, and model choices. It discovers supported CLI programs and
starts child tasks. It also tracks status and output.

Ennodia estimates the input-token budget. A Judge can compare the answers. A
Result Advisor can then recommend one result.

An optional Plan Advisor can propose harness, model, and skill assignments. It
cannot start them. A separate explicit call must start the validated plan.

Ennodia is asynchronous by design. A primary agent can start a run and continue
its main task. It can later poll `ennodia_get_run` for status and estimated
completion time.

The result also contains child task IDs, Compare state, failures, and the final
answer.

Tell the user a real run can take minutes. Compare adds two serial model passes
after the selected child agents finish.

## Example requests

Use Ennodia when the user permits more model work to get a better answer than
one agent usually gives.

```text
Use Ennodia MCP to request a review from multiple available agents.
Compare the answers for this bug fix.
Name the disagreements and return the highest-risk issue first.
```

```text
Use Ennodia MCP to plan this migration with Claude Code, OpenCode, and Antigravity.
Compare the plans and tell me which assumptions each model made.
```

```text
Use Ennodia MCP twice.
Use source-grounded-audit for the first run, but not for the second run.
Compare the results before you recommend the final documentation edit.
```

Compare is model-led. The user does not normally need to judge the parallel
answers. The trace remains available for inspection.

## Optional next steps

- Use [Budgets and Limits](/docs/guides/budgets-and-limits/) before costly
  parallel runs.
- Use [Agent Skills](/docs/guides/agent-skills/) before you pass
  `skillIds` such as `source-grounded-audit`.
- Use [Supported Harnesses](/docs/reference/supported-harnesses/) when a local
  CLI is missing, not runnable, or has the wrong model ID.
- Use [MCP Tools](/docs/reference/mcp-tools/) for exact parameter shapes.
