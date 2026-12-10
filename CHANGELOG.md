# Changelog

This file records all notable Ennodia changes.

## [0.7.1] - 2026-12-10

### Changed

- Updated the README, repository templates, Code of Conduct, and license metadata.
- Updated the website visual system, OpenGraph preview card, and README handoff visual.

## [0.7.0] - 2026-12-06

### Changed

- `ennodia_run` in `auto` mode starts the three top-ranked runnable agents for the task and compares their answers. Before, it started one agent unless the prompt named a review, a comparison, or a best choice.
- Auto mode starts one agent when only one is runnable, or when a native-audio task needs a probe first. Pass `mode: "single"` or `harnessId` for one agent.
- Routing reads the caller's prompt. The pragmatic contract that Ennodia appends for workers no longer moves a task to code agents or starts Compare.
- A request to change code goes to code agents, even when it names an image or a mobile app. The word "sound" in the sense of "valid" no longer starts a native-audio probe.
- Antigravity tasks read `agy` output as `stream-json`. A task stopped at its time limit returns the text that Antigravity streamed before the stop.
- The Judge and Result Advisor run in a new empty temporary directory, not in the workers' workspace. `ennodia_start_compare` still uses a `cwd` that the caller passes.
- `maxOutputChars: 0` on `ennodia_run` skips Compare and returns the worker outputs. With `compare: true`, Ennodia rejects it before any agent starts.
- Cancelling a `ready` plan withdraws it, and `ennodia_start_advised_plan` then rejects it.

### Fixed

- Compare showed only the start of a long candidate, so the Judge missed an answer at the end. A prompt now shows the start and the end, with a marker for the omitted middle.
- Judge and Result Advisor prompts could exceed the Linux argument limit with five long answers. Each prompt now fits in 120,000 bytes, or 24,000 characters on Windows.
- A candidate that the Result Advisor chose after seeing only part of it was dropped. Ennodia now returns the whole candidate and sets `chosenSourceSeenInPart`.
- One small schema miss in the Advisor's JSON, such as a confidence of `"High"`, turned the whole JSON into the answer. Ennodia now keeps the answer and the readable fields, and records each repair.
- Dropped Judge analysis entries that cite a source ID no candidate has.
- The Compare estimate now counts JSON encoding, candidate labels and metadata, and the Judge analysis in the Advisor prompt.
- Bounded event messages, Plan Advisor issues, and the standard error of a failed Plan Advisor in views. A junk response could produce a view of megabytes before.
- A generated slice ID no longer repeats an ID that the caller gave another slice.
- A failed Compare reports its reason in the run error.
- The diagnosis preview of a failed task shows the extracted answer text, not raw JSON events.

## [0.6.2] - 2026-12-06

### Added

- `ennodia --version` and `ennodia --help`. A person who runs the command by hand gets an answer and the process exits.

### Changed

- A run's answer no longer includes the agent's standard error when standard output has content. Standard error holds tool logs and progress.
- Cline tasks return the final text from Cline's JSON output. They returned the raw event stream before.
- `ennodia_get_compositional_status` reports `compareReady` only after every requested task has stopped running.

### Fixed

- Reported an oversized prompt before starting the agent, with the operating-system limit and what to do. The system reported only "argument list too long" before.
- Kept the status view's `maxOutputChars` out of the ready-made Compare arguments. Compare received each answer cut to 2,000 characters before.
- Returned `finalMessage` in the compositional status view when output is requested.
- Cleared an upgrade lease that is older than any real update, even when another process has taken its PID.
- Stopped standard error text from breaking Judge and Result Advisor JSON parsing in Compare.

### Website and maintenance

- Removed the unused React integration and chart packages from the website. Client JavaScript dropped from 328 kB to 104 kB.
- Updated `oxlint`, `@lucide/astro`, `actions/setup-node`, and `softprops/action-gh-release`.
- Made the release workflow wait up to 30 minutes for npm and move `latest` only after the tarballs are downloadable.

## [0.6.1] - 2026-12-06

### Fixed

- Passed the enforced task limit to Antigravity as `--print-timeout`. A task without a caller timeout no longer stops at 5 minutes under the 10-minute default.
- Started agents, version checks, sign-in checks, and updaters without the `node_modules/.bin` and relative `PATH` entries that `npx` adds. A project file can no longer run in place of `git` or another tool that an agent calls by name.
- Resolved `brew` and `npm` for explicit harness upgrades from the same cleaned `PATH`.
- Ignored non-text error payloads in native agent events. Such an event no longer fails the run.
- Corrected the tool count in the MCP bundle manifest and the Ennodia IO start command in the docs.

## [0.6.0] - 2026-12-04

### Added

- Native session continuation for Claude Code, Antigravity, OpenCode, and Kilo Code alongside Codex.
- Durable append-only session storage under `~/.ennodia/history/sessions.jsonl` so `continueTaskId` survives MCP server restarts.
- Compact summary mode and `runId` / `detail` options for `ennodia_history`.
- Ad-hoc macOS code signing in `native:build` and the release workflow for `darwin-arm64` and `darwin-x64` executables.

### Changed

- Automatic harness upgrades are now opt-in through `ENNODIA_AUTO_UPDATE=true`. Explicit upgrades remain available through `ennodia_check_harnesses` with `upgrade: true`.
- Raised the default per-task timeout from 5 minutes to 10 minutes and added timeout and Codex-only parameter guidance in tool schemas.
- `ennodia_get_run` now defaults to `compact: true` and omits repeated `installation` and `preflight` payloads during polling.
- `isolateCwd` now copies tracked and unignored working-tree files in Git repositories, rebases safe in-tree relative symlinks, and refuses escaping symlinks.
- Switched Claude Code runs to structured JSON output for clean final answers, usage capture, and accurate capacity classification.
- Updated `@modelcontextprotocol/sdk` and `zod` runtime dependencies, pinned `npm` in the release workflow, and switched Dependabot to the `bun` ecosystem.

### Fixed

- Validated session persistence and continuation up front and surfaced underlying start errors on failed runs.
- Classified Claude Code usage-limit and past-due billing failures as capacity blockers rather than bad configuration.
- Filtered `node_modules/.bin` and relative `PATH` entries during harness discovery so `npx` cannot run project-planted binaries.
- Prevented unreadable skill directories from throwing after `ennodia_run` starts a worker.
- Preserved fenced code blocks inside Compare Judge and Result Advisor JSON output.
- Kept `budget.maxChildTasks` scoped to workers when Compare is active.
- Cleaned up Bun `.bun-build` temporary artifacts after native builds and removed dead links and unused website components.

## [0.5.5] - 2026-11-16

### Fixed

- Handled npm 12 native package metadata output in `npm pack --json` parsing.

## [0.5.4] - 2026-11-16

### Added

- Shipped standalone Ennodia executables for macOS, Linux, and Windows via platform optional npm packages.

### Fixed

- Installed baseline Bun before Windows standalone builds.

## [0.5.3] - 2026-11-12

### Fixed

- Stopped OpenCode tasks promptly on native Go quota errors and blocked repeat calls to the exhausted route.

## [0.5.2] - 2026-11-10

### Fixed

- Removed false readiness blockers and noisy setup warnings.

## [0.5.1] - 2026-11-10

### Fixed

- Waited for public npm package metadata and tarballs before updating the MCP Registry listing.
- Allowed `npm publish` to validate release authentication directly for trusted publishing.

## [0.5.0] - 2026-11-09

### Added

- Installation and harness readiness evidence, native recovery instructions, and an explicit harness recheck tool.
- Readiness preflight before orchestration, with bounded model-access checks and supported harness maintenance.
- Attributed “Keep in mind” notes in comparison results and run history, separate from the chosen answer.
- `ennodia_setup` shows each agent's status and the exact fix for blocked agents, without a model request. It only reads, so clients such as Codex run it without an approval prompt. Hosts that render MCP Apps show it as a card with check buttons. Other hosts get a Markdown panel.

### Changed

- Ennodia stays quiet about its own status. Startup instructions carry only installation problems, and agents mention an agent only when a requested agent is blocked. Discovery returns JSON only, with no setup panel.

### Fixed

- Accept Cline's final JSON answer in readiness probes while rejecting prompt echoes and aborted results.

- Reject unsupported Bun runtimes in the npm launcher before starting the server.
- Preserve approved plans until readiness checks pass and include preflight in budget decisions.
- Correct Hermes detection and report setup-required harnesses before launching work.
- Read terminal-formatted native errors and distinguish expired API keys from depleted credits, with specific recovery actions.
- Clarify selected-route verification and existing authorization so unrelated harness blockers do not hold up usable routes.

### Website and release maintenance

- Publish the conversation examples and landing-page refinements.
- Attach npm provenance to new core and IO releases.
- Update the pinned GitHub Actions for checkout, Node setup, and GitHub Releases.

### Development

- Start Ennodia Mobile in `apps/mobile`: Flutter for Android and iOS, scoped discovery, and a tested setup/undo foundation. Mobile has its own version and is not part of the npm or JSR artifact. Assistant connections and store releases are not available yet.

## [0.4.1] - 2026-09-28

### Added

- Added a Questions page to the docs. It answers setup, data, cost, and time questions in one place.

### Changed

- Rewrote the README around what Ennodia does for you. You keep your agent, and it hands one part of a task to an agent with the ability.
- Changed the package description to match. The npm, JSR, and MCP Registry listings show both.

## [0.4.0] - 2026-09-26

### Added

- Marked tools that only read with the MCP read-only annotation, so clients such as Codex run them without an approval prompt.
- Let the Compare Result Advisor name, in `chosenSourceId`, one candidate that answers the prompt as it stands. `ennodia_run` then returns that candidate's own text, unchanged, after the Advisor's reason. A choice of an unlisted candidate, or of one the Advisor saw only in part, is dropped with an `advisor-choice-ignored` event.

### Changed

- Loaded six core tools by default: about 10,000 characters of tool definitions in each agent session, down from 45,000. Set `ENNODIA_TOOLS=all` or pass `--tools all` for the full set.
- Redesigned the website around an interactive agent graph, with capability strips drawn from recorded runs.

### Removed

- Removed the bug-recall benchmark, the docs-drift and skill-trial examples, and their evidence pages. Studies on public benchmarks will replace them.

### Fixed

- Tagged Ennodia's execution notice and media guidance as separate blocks, so workers do not read them as task content. Claude Code receives them as operator instructions through `--append-system-prompt`.
- Reported an agent CLI that is too old for the requested model as its own cause, not as a bad configuration.
- Named every unsupported harness setting in one error, so a caller fixes them in one retry, not one per setting.
- Reported a tool that a headless agent could not get permission for as its own cause, with the narrow fix, not as a provider failure.
- Restarted an OpenCode task that stopped at startup because another OpenCode run held its local database. A conflict that outlasts three restarts is reported as its own cause.

## [0.3.0] - 2026-09-18

### Added

- Optional Pragmatic beta contracts for cited investigation and unapplied patch proposals, preserving independent workers and comparison.
- Opt-in Codex session continuation, reasoning effort, native sandbox selection and native subagent controls.
- Bounded waits and compact run status responses.

### Changed

- Show execution deadlines and permission context to workers.
- Organize independent attempts and chunked work in the Pragmatic skill. Token savings and equal quality are not established.
- Clarify website categories and copy a complete setup prompt from the installation control.

### Fixed

- Treat interrupted or truncated usage as unknown rather than a complete token total.
- Preserve cancellation evidence after child output drains.
- Report comparison truncation and explicit Codex quota failures.

### Earlier release candidate changes

### Added

- Added three task recipes, two reproducible examples, and recorded development cases.
- Added guides for interpreting results, recovering from failed attempts, and measuring usefulness.
- Added `hasOutput` and `finalMessageChars` to task views, including compact views.

### Changed

- Rebuilt the homepage and README around trying alternatives from the same conversation.
- Organized documentation around first use, practical tasks, evidence, and technical reference.
- Made timeout advice suggest inspecting the attempt before choosing a retry strategy.
- Kept failed attempts visible in published examples without claiming measured savings.

### Fixed

- Bounded task cancellation and cleaned up owned process groups on macOS and Linux.
- Shut down active workers when the MCP input stream closes.
- Canceled earlier workers when a later raw or compositional task cannot start.
- Bounded version probes so one stalled CLI does not block discovery.
- Protected positional prompts from being parsed as CLI options.
- Retained active run evidence until comparison and receipt capture finish.
- Rejected invalid Judge JSON and bounded all selected comparison candidates.
- Recognized final-file answers in compact task and compositional views.
- Applied output limits to final messages as well as captured streams.
- Preserved new history receipts after a truncated previous line.
- Rejected unintended browser origins, forged local hosts, and non-JSON chat requests in Ennodia IO.
- Distinguished expired agent authentication from evidence about model quality.
- Marked Antigravity's explicit no-output error as failed, even with exit code zero.
- Isolated skill-discovery tests from developer home directories.

## [0.2.0] - 2026-08-20

### Added

- Added a Plan Advisor lifecycle that proposes and validates an inert work plan.
- Added digest-bound plan execution with inventory and skill checks before launch.
- Added typed Result Advisor output after the Compare Judge.
- Added skill selection for each compositional slice.
- Added controlled-English policy, an Ennodia termbase, and deterministic checks.

### Changed

- Renamed the public Compare result role to Result Advisor.
- Kept the old `synthesizer` fields as deprecated compatibility aliases.
- Made isolated tasks reject symbolic links before process launch.
- Made omitted `cwd` isolation use the server process directory.
- Made Ennodia IO depend on the matching core package version.
- Updated the release workflow to publish npm, JavaScript Registry (JSR),
  Ennodia IO, and Model Context Protocol (MCP) Registry metadata.
- Updated the README, documentation, website, package metadata, and release instructions.

### Fixed

- Prevented phantom running tasks after a synchronous process spawn failure.
- Prevented ambiguous skill content from receiving incorrect harness support.
- Bound advised-plan authorization and launch to one discovered runtime inventory.
- Corrected Result Advisor model selection when the Judge uses another harness.
- Prevented model-authored slice prompts from becoming harness command options.
- Made each advised plan single-use after successful authorization.
- Canceled earlier workers when a later advised-plan task cannot start.

## [0.1.1] - 2026-07-07

### Changed

- Simplified the agent installation prompt to `try-ennodia.cherninlab.com`.

## [0.1.0] - 2026-07-06

### Added

- Added `server.json` and `mcpName` metadata for MCP Registry compatibility.
- Added `SoftwareApplication` structured data and default social images to the website.
- Added unqualified npm installation commands to the documentation.
- Added package publication steps to [CONTRIBUTING.md](./CONTRIBUTING.md).

### Fixed

- Made `FileHistorySink` append run history in JSON Lines format.
- Made retention compaction replace the history file atomically.
- Limited each history output stream to 20,000 characters and 50 events.

---

## [0.1.0-rc.2] - 2026-07-06

### Added

- Added the `@cherninlab/ennodia-io` package for local Hypertext Transfer
  Protocol (HTTP) and TypeScript integrations.
- Added compositional workflows for focused multi-agent review.
- Added local budget checks and preflight estimate tools.
- Added Agent Skill discovery, loading, and bundled review skills.
- Added `CompareManager` for model-led comparison of task output.
- Added custom styles, logos, and an agent font to the Astro and Starlight website.

---

## [0.1.0-rc.1] - 2026-06-22

### Added

- Added adapters for local command-line interface (CLI) programs, including
  Codex CLI, Claude Code, Cline, Kiro CLI, OpenCode, and Hermes Agent.
- Improved the comparison interface and route planning.
- Expanded benchmark documentation and release procedures.
- Added Starlight style overrides and a new website layout.

---

## [0.1.0-rc.0] - 2026-06-22

### Added

- Added the bug-recall benchmark with four diagnostic fixtures.
- Standardized CLI entry points and MCP handshake tests.
- Added GitHub Actions workflows for CI, release, and website deployment.

---

## [0.0.1] - 2026-06-19

### Added

- Added the core `TaskManager`, `CompareManager`, and `RunManager` classes.
- Added thin local harness adapters, task scheduling, history storage, and the stdio MCP server.
