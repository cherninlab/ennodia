import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { signalOwnedProcess } from "./process";
import { type Skill } from "./skills";
import type { HarnessReadiness } from "./readiness";

export type HarnessKind = "cli" | "app";

export const DEFAULT_TASK_TIMEOUT_MS = 10 * 60 * 1000;

export const REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const;

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export type HarnessRunInput = {
  prompt: string;
  cwd?: string;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  nativeSubagents?: "disabled";
  nativeSandbox?: "read-only" | "workspace-write";
  /** Request native session persistence when the selected adapter supports it. */
  persistSession?: boolean;
  /** Manager-resolved native session ID to resume for a continuation. */
  nativeSessionId?: string;
  /** TaskManager-owned task ID for continuation; adapters do not consume it. */
  continueTaskId?: string;
  timeoutMs?: number;
  skills?: Skill[];
  /** Run the task against an ephemeral isolated copy of cwd instead of cwd
   * itself, so concurrent tasks sharing a cwd cannot clobber each other's
   * file writes. TaskManager keeps safe in-tree symbolic links, refuses links
   * that escape cwd, and deletes the copy when the task becomes terminal. */
  isolateCwd?: boolean;
  /** Ennodia's limits and notes for the worker, set only for adapters that
   * declare systemNotices. Other adapters get them after the prompt. */
  systemNotice?: string;
  /** Scratch file path an adapter can write its clean final message to,
   * separate from the harness's raw stdout (which may include a full
   * transcript). Populated by TaskManager; adapters opt in by referencing it. */
  finalMessagePath?: string;
};

export type HarnessUsage = {
  /** Best-effort, adapter-reported token count. Not guaranteed available or
   * billing-accurate; parsed from each CLI's own text output where possible. */
  tokensUsed?: number;
  /** Native input-token count when the adapter reports a structured breakdown. */
  inputTokens?: number;
  /** Native cached-input count; this is a subset of inputTokens. */
  cachedInputTokens?: number;
  /** Native output-token count when the adapter reports a structured breakdown. */
  outputTokens?: number;
};

export type CommandSpec = {
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
};

export type HarnessAdapter = {
  id: string;
  name: string;
  kind: HarnessKind;
  commandCandidates: string[];
  appPaths?: string[];
  versionArgs?: string[];
  capabilities: string[];
  notes?: string[];
  /** Input preparation guidance, not a guarantee of model or tool access. */
  inputGuidance?: string[];
  /** Whether the adapter can receive an explicit reasoning effort setting. */
  supportsReasoningEffort?: boolean;
  supportsNativeSubagentControl?: boolean;
  supportsNativeSandbox?: boolean;
  /** Whether the adapter supports manager-owned native session continuation. */
  supportsSessionContinuation?: boolean;
  buildCommand?: (commandPath: string, input: HarnessRunInput) => CommandSpec;
  /** Extract only the final answer from structured readiness-probe output. */
  readinessAnswer?: (stdout: string) => string | undefined;
  /** Extract a clean final answer from structured stdout when no finalMessagePath file exists. */
  extractFinalMessage?: (stdout: string) => string | undefined;
  /** Best-effort usage extraction from a finished task's captured output. */
  extractUsage?: (stdout: string, stderr: string) => HarnessUsage | undefined;
  /** Extract a native session ID from captured stdout as it arrives. */
  extractSessionId?: (stdout: string) => string | undefined;
  /** Some public CLIs report a semantic failure with exit code zero. */
  failureReason?: (stdout: string, stderr: string) => string | undefined;
  /** A confirmed native failure that must stop a still-running CLI. */
  streamFailureReason?: (stdout: string, stderr: string) => string | undefined;
  /** The CLI accepts operator instructions separately from the prompt. A
   * worker then reads Ennodia's limits as its session's own, not as text
   * inside the task, which a careful model can distrust. */
  systemNotices?: boolean;
  /** Stderr from a start that stopped because another instance of the same
   * CLI held a shared local resource. The task manager restarts these. */
  startupConflict?: RegExp;
};

/** Checks every harness-specific setting at once and names all unsupported
 * ones in one error, so a caller fixes them in one retry instead of one per
 * setting. Unsupported settings are refused, never dropped: a caller who
 * asked for a sandbox must not get a run without one. */
export function assertHarnessSettingsSupported(
  adapter: Pick<HarnessAdapter, "id" | "name" | "supportsReasoningEffort" | "supportsNativeSubagentControl" | "supportsNativeSandbox">,
  input: { reasoningEffort?: ReasoningEffort; nativeSubagents?: "disabled"; nativeSandbox?: "read-only" | "workspace-write" },
): void {
  if (input.nativeSandbox !== undefined && input.nativeSandbox !== "read-only" && input.nativeSandbox !== "workspace-write") {
    throw new Error("Unsupported nativeSandbox setting.");
  }
  const unsupported = [
    input.reasoningEffort !== undefined && !adapter.supportsReasoningEffort ? "explicit reasoningEffort" : undefined,
    input.nativeSubagents !== undefined && !adapter.supportsNativeSubagentControl ? "nativeSubagents control" : undefined,
    input.nativeSandbox !== undefined && !adapter.supportsNativeSandbox ? "nativeSandbox control" : undefined,
  ].filter((setting): setting is string => setting !== undefined);
  if (unsupported.length > 0) {
    throw new Error(`${adapter.name} (${adapter.id}) does not support ${unsupported.join(" or ")}. Omit ${unsupported.length > 1 ? "these settings" : "this setting"} for this harness.`);
  }
}


export type HarnessDiscovery = {
  id: string;
  name: string;
  kind: HarnessKind;
  available: boolean;
  runnable: boolean;
  commandPath?: string;
  appPath?: string;
  version?: string;
  capabilities: string[];
  notes: string[];
  inputGuidance?: string[];
  readiness?: HarnessReadiness;
};

export type DiscoverHarnessesOptions = {
  refresh?: boolean;
  maxAgeMs?: number;
};

type CaptureResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

const DEFAULT_VERSION_TIMEOUT_MS = 2_500;
const DEFAULT_DISCOVERY_CACHE_MS = 30_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let cachedDiscovery:
  | { createdAtMs: number; harnesses: HarnessDiscovery[] }
  | undefined;
let inFlightDiscovery: Promise<HarnessDiscovery[]> | undefined;

/** Ennodia's own guidance is tagged, so workers do not read it as task content. */
export const MEDIA_GUIDANCE_TAG = "ennodia-media-guidance";

export const MULTIMODAL_INPUT_GUIDANCE = [
  "Ennodia passes text prompts and local file paths, not media attachments. Native input depends on the selected harness, model, file tools, permissions, and format. Missing guidance means unverified access.",
  "When native listening or viewing is required, first load one small sample with native file tools. Report the file, inspected range, tool, and content-specific evidence, or the exact blocking error. A transcript, DSP score, or extracted frame is not equivalent evidence.",
  "For media comparisons, use matching excerpts and an original reference. Separate cleanup quality from voice or image fidelity. Report conversions and limitations; a successful process exit does not establish successful media inspection.",
];

export function hasMultimodalInput(prompt: string): boolean {
  return /\b(audio|video|image|multimodal|listen|listening|sound|speech|voice|recordings?|footage)\b|\.(mp3|wav|flac|m4a|aac|opus|ogg|ogv|mp4|mov|webm|png|jpe?g|webp)\b/i.test(prompt);
}

/** Keep preparation instructions out of unrelated work and internal text judges. */
/** Media advice for a prompt that names media files, or undefined. */
export function inputGuidanceNotes(
  prompt: string,
  adapter?: Pick<HarnessAdapter, "inputGuidance">,
): string[] | undefined {
  if (!hasMultimodalInput(prompt) || /^ENNODIA_(?:COMPARE|PLAN_ADVISOR)/.test(prompt)) {
    return undefined;
  }
  return adapter?.inputGuidance ?? MULTIMODAL_INPUT_GUIDANCE;
}

export function withInputGuidance(
  prompt: string,
  adapter?: Pick<HarnessAdapter, "inputGuidance">,
): string {
  const notes = inputGuidanceNotes(prompt, adapter);
  if (!notes) return prompt;
  return `${prompt}\n\n<${MEDIA_GUIDANCE_TAG}>\nFrom Ennodia, not part of the task above. Applies when native media inspection is required.\n${
    notes.map((note) => `- ${note}`).join("\n")
  }\n</${MEDIA_GUIDANCE_TAG}>`;
}

export const harnessAdapters: HarnessAdapter[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    kind: "cli",
    commandCandidates: ["claude"],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "mcp", "non-interactive-cli"],
    notes: ["Runs through the supported Claude Code CLI surface."],
    supportsSessionContinuation: true,
    systemNotices: true,
    readinessAnswer: extractClaudeFinalMessage,
    extractFinalMessage: extractClaudeFinalMessage,
    extractSessionId: extractClaudeSessionId,
    extractUsage: (stdout) => extractClaudeUsage(stdout),
    failureReason: (stdout) => extractClaudeErrorReason(stdout),
    buildCommand: (commandPath, input) => {
      const resuming = Boolean(input.nativeSessionId);
      const persistent = Boolean(input.persistSession || resuming);
      const args = [
        "-p",
        "--output-format",
        persistent ? "stream-json" : "json",
      ];

      if (persistent) {
        args.push("--verbose");
      } else {
        args.push("--no-session-persistence");
      }

      if (resuming) {
        args.push("--resume", input.nativeSessionId!);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      if (input.systemNotice) {
        args.push("--append-system-prompt", input.systemNotice);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "codex",
    name: "Codex CLI",
    kind: "cli",
    commandCandidates: ["codex"],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "mcp", "non-interactive-cli"],
    notes: ["Defaults to read-only sandboxing for Ennodia-launched tasks."],
    supportsReasoningEffort: true,
    supportsSessionContinuation: true,
    supportsNativeSubagentControl: true,
    supportsNativeSandbox: true,
    buildCommand: (commandPath, input) => {
      const resuming = Boolean(input.nativeSessionId);
      const persistent = Boolean(input.persistSession || resuming);
      const args = [
        "exec",
        "--color",
        "never",
        "--sandbox",
        input.nativeSandbox ?? "read-only",
        "--skip-git-repo-check",
      ];

      if (!persistent) {
        args.push("--ephemeral");
      }

      if (input.cwd) {
        args.push("-C", input.cwd);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      if (input.reasoningEffort) {
        args.push("-c", `model_reasoning_effort="${input.reasoningEffort}"`);
      }

      if (input.nativeSubagents === "disabled") args.push("--disable", "multi_agent", "--disable", "multi_agent_v2");

      if (resuming) {
        args.push("resume", input.nativeSessionId!, "--json");
      } else if (persistent) {
        args.push("--json");
      }

      if (input.finalMessagePath) {
        args.push("-o", input.finalMessagePath);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
    extractSessionId: extractCodexSessionId,
    extractUsage: (stdout, stderr) => {
      const jsonUsage = extractCodexJsonUsage(stdout);
      if (jsonUsage) {
        return jsonUsage;
      }

      if (/"type"\s*:\s*"turn\.(?:started|completed|failed)"/.test(stdout)) return undefined;

      const summary = /(?:^|\n)tokens used[ \t]*\r?\n[ \t]*([\d,]+)\s*$/i;
      const match = summary.exec(stderr) ?? summary.exec(stdout);
      if (!match) {
        return undefined;
      }

      const tokensUsed = Number(match[1].replace(/,/g, ""));
      return Number.isFinite(tokensUsed) ? { tokensUsed } : undefined;
    },
  },
  {
    id: "opencode",
    name: "OpenCode",
    kind: "cli",
    commandCandidates: ["opencode"],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "non-interactive-cli"],
    notes: ["Runs through `opencode run` without permission-bypass flags."],
    supportsSessionContinuation: true,
    // Concurrent starts can fail while another instance holds its database.
    startupConflict: /database is locked/i,
    streamFailureReason: (_stdout, stderr) => openCodeQuotaError(stderr),
    extractSessionId: extractOpenCodeSessionId,
    extractFinalMessage: extractOpenCodeFinalMessage,
    extractUsage: (stdout) => extractOpenCodeUsage(stdout),
    buildCommand: (commandPath, input) => {
      const resuming = Boolean(input.nativeSessionId);
      const persistent = Boolean(input.persistSession || resuming);
      // Retryable provider errors otherwise stay in OpenCode's private log.
      const args = ["run", "--print-logs", "--log-level", "ERROR"];

      if (persistent) {
        args.push("--format", "json");
      }

      if (resuming) {
        args.push("-s", input.nativeSessionId!);
      }

      if (input.cwd) {
        args.push("--dir", input.cwd);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "kilo",
    name: "Kilo Code",
    kind: "cli",
    commandCandidates: [
      "kilo",
      "kilocode",
      "kilocode-cli",
      "kilo-code",
      "kilo-code-cli",
    ],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "non-interactive-cli"],
    notes: [
      "Runs through `kilo run` without auto-approval or permission-bypass flags.",
      "Detects Kilo Code command-name variants when they are available on PATH.",
    ],
    supportsSessionContinuation: true,
    extractSessionId: extractOpenCodeSessionId,
    extractFinalMessage: extractOpenCodeFinalMessage,
    extractUsage: (stdout) => extractOpenCodeUsage(stdout),
    buildCommand: (commandPath, input) => {
      const resuming = Boolean(input.nativeSessionId);
      const persistent = Boolean(input.persistSession || resuming);
      const args = ["run"];

      if (persistent) {
        args.push("--format", "json");
      }

      if (resuming) {
        args.push("-s", input.nativeSessionId!);
      }

      if (input.cwd) {
        args.push("--dir", input.cwd);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "hermes-agent",
    name: "Hermes Agent",
    kind: "cli",
    // hermes-agent is the legacy single-query runner, not the chat CLI.
    commandCandidates: ["hermes"],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "non-interactive-cli"],
    notes: [
      "Runs through `hermes chat --query --quiet` without `--yolo`.",
    ],
    buildCommand: (commandPath, input) => {
      const args = [
        "chat",
        "--query",
        input.prompt,
        "--quiet",
        "--source",
        "ennodia",
      ];

      if (input.model) {
        args.push("--model", input.model);
      }

      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "kiro",
    name: "Kiro CLI",
    kind: "cli",
    commandCandidates: ["kiro-cli", "kiro"],
    versionArgs: ["--version"],
    appPaths: ["/Applications/Kiro CLI.app"],
    capabilities: ["reasoning", "code", "agents", "non-interactive-cli"],
    notes: [
      "Runs through `kiro-cli chat --no-interactive` without trusting tools by default.",
    ],
    buildCommand: (commandPath, input) => {
      const args = [
        "chat",
        "--no-interactive",
        "--trust-tools=",
        "--wrap",
        "never",
      ];

      if (input.model) {
        args.push("--model", input.model);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "cline",
    name: "Cline CLI",
    kind: "cli",
    commandCandidates: ["cline", "cline-cli"],
    versionArgs: ["--version"],
    capabilities: ["reasoning", "code", "agents", "non-interactive-cli"],
    notes: [
      "Runs through `cline` with auto-approval explicitly disabled.",
    ],
    readinessAnswer: extractClineFinalMessage,
    // `--json` prints an event stream. A task returns the final text from it.
    extractFinalMessage: extractClineFinalMessage,
    buildCommand: (commandPath, input) => {
      const args = ["--auto-approve", "false", "--json"];

      if (input.cwd) {
        args.push("--cwd", input.cwd);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      args.push("--", input.prompt);
      return { command: commandPath, args, cwd: input.cwd };
    },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    kind: "cli",
    commandCandidates: ["agy"],
    versionArgs: ["--version"],
    appPaths: [
      "/Applications/Antigravity.app",
      "/Applications/Antigravity IDE.app",
    ],
    capabilities: ["ide", "browser-automation", "agents", "non-interactive-cli"],
    inputGuidance: [
      ...MULTIMODAL_INPUT_GUIDANCE,
      "Antigravity headless input is text-only, including stream-json content blocks. Put local paths in the prompt and use the worker's native view_file tool when available; do not send Gemini API attachment blocks to agy. https://antigravity.google/docs/cli/headless/",
      "Observed 2026-09-10 with agy 1.2.0 and gemini-3.8-flash-medium: an eight-second MP3 loaded through view_file and returned spoken words absent from the prompt. Start with a short MP3 probe for this route, then compare matched samples after confirming native access.",
      "In that same case, FLAC was rejected as unsupported MIME audio/x-flac; four WAV samples timed out without output. These are scoped observations, not a universal FLAC/WAV support rule. CLI release notes list broader audio support: https://antigravity.google/changelog",
      "Use native file tools first. Headless command permission denials cannot be approved interactively; report the blocked operation and keep normal permission settings. Do not keep guessing formats or repeat an unchanged failed request.",
    ],
    notes: [
      "Runs through the supported `agy` CLI surface.",
      "Defaults to Antigravity sandbox mode for Ennodia-launched tasks.",
      "Passes the prompt as the value of Antigravity's non-interactive `--print` option.",
      "Reads Antigravity's stream-json output, so a task stopped at its time limit keeps the text it had streamed.",
    ],
    supportsSessionContinuation: true,
    extractSessionId: extractAntigravitySessionId,
    readinessAnswer: (stdout) => extractAntigravityFinalMessage(stdout) ?? stdout,
    extractFinalMessage: extractAntigravityFinalMessage,
    extractUsage: (stdout) => extractAntigravityUsage(stdout),
    failureReason: (stdout, stderr) => {
      const result = extractAntigravityResultPayload(stdout);
      if (result && result.status !== "SUCCESS") {
        return typeof result.error === "string" && result.error.trim()
          ? result.error.trim()
          : `Antigravity ended with status ${String(result.status)}.`;
      }
      const hasAnswer = result
        ? Boolean(extractAntigravityFinalMessage(stdout)?.trim())
        : Boolean(stdout.trim());
      return !hasAnswer && /^jetski: no output produced\b/m.test(stderr)
        ? "Antigravity returned no answer. Check the required tool access in its normal permission settings."
        : undefined;
    },
    buildCommand: (commandPath, input) => {
      const args = [
        "--sandbox",
      ];

      if (input.nativeSessionId) {
        args.push("--conversation", input.nativeSessionId);
      }

      // stream-json reports text as it is produced. Text mode prints the
      // answer only at the end, so a timed-out task returned nothing.
      args.push(
        "--print",
        input.prompt,
        "--print-timeout",
        toGoDuration(input.timeoutMs),
        "--output-format",
        "stream-json",
      );

      if (input.cwd) {
        args.push("--add-dir", input.cwd);
      }

      if (input.model) {
        args.push("--model", input.model);
      }

      return { command: commandPath, args, cwd: input.cwd };
    },
  },
];

/** OpenCode's public --print-logs stderr; never inspect worker stdout here. */
export function openCodeQuotaError(stderr: string): string | undefined {
  for (const line of stderr.split(/\r?\n/)) {
    if (!/^timestamp=\S+ level=ERROR /.test(line) ||
        !/ message="stream error" /.test(line) ||
        !/ small=false /.test(line) || !/ mode=primary /.test(line)) continue;
    // Ignore small/title requests: they can fail while the main agent works.
    const encoded = / error\.error=("(?:[^"\\]|\\.)*")(?= |$)/.exec(line)?.[1];
    if (!encoded) continue;
    let message: string;
    try { message = JSON.parse(encoded); } catch { continue; }
    if (/^AI_APICallError:\s*(?:OpenCode )?Go usage limit (?:reached|exceeded)\b/i.test(message)) {
      return message.replace(/^AI_APICallError:\s*/i, "");
    }
  }
  return undefined;
}

function extractCodexSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (event?.type !== "thread.started") {
      continue;
    }

    const threadId = event.thread_id;
    if (typeof threadId === "string" && UUID_PATTERN.test(threadId)) {
      return threadId;
    }
  }

  return undefined;
}

function extractCodexJsonUsage(stdout: string): HarnessUsage | undefined {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let cachedInputKnown = true;
  let found = false;
  let malformed = false;
  let pendingTurn = false;

  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (event?.type === "turn.started" || event?.type === "turn.failed") pendingTurn = true;
    if (event?.type !== "turn.completed") {
      if (
        !event &&
        /^\s*\{/.test(line) &&
        /"type"\s*:\s*"turn\.completed"/.test(line)
      ) {
        malformed = true;
        break;
      }
      continue;
    }

    if (!isRecord(event.usage)) {
      malformed = true;
      break;
    }

    const input = event.usage.input_tokens;
    const output = event.usage.output_tokens;
    if (!isTokenCount(input) || !isTokenCount(output)) {
      malformed = true;
      break;
    }

    found = true;
    pendingTurn = false;
    inputTokens += input;
    outputTokens += output;
    const cached = event.usage.cached_input_tokens;
    if (cached === undefined) {
      cachedInputKnown = false;
    } else if (!isTokenCount(cached) || cached > input) {
      malformed = true;
      break;
    } else {
      cachedInputTokens += cached;
    }
  }

  if (
    malformed ||
    pendingTurn ||
    !found ||
    !isTokenCount(inputTokens) ||
    !isTokenCount(outputTokens) ||
    !isTokenCount(inputTokens + outputTokens) ||
    (cachedInputKnown && !isTokenCount(cachedInputTokens))
  ) {
    return undefined;
  }

  return {
    tokensUsed: inputTokens + outputTokens,
    inputTokens,
    ...(cachedInputKnown ? { cachedInputTokens } : {}),
    outputTokens,
  };
}

function parseJsonObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export async function discoverHarnesses(
  options: DiscoverHarnessesOptions = {},
): Promise<HarnessDiscovery[]> {
  const now = Date.now();
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_DISCOVERY_CACHE_MS;

  if (
    !options.refresh &&
    cachedDiscovery &&
    now - cachedDiscovery.createdAtMs <= maxAgeMs
  ) {
    return cachedDiscovery.harnesses;
  }

  if (!options.refresh && inFlightDiscovery) {
    return inFlightDiscovery;
  }

  inFlightDiscovery = Promise.all(harnessAdapters.map(discoverHarness)).then(
    (harnesses) => {
      cachedDiscovery = { createdAtMs: Date.now(), harnesses };
      return harnesses;
    },
  );

  try {
    return await inFlightDiscovery;
  } finally {
    inFlightDiscovery = undefined;
  }
}

/** Public CLI JSON contract: docs/cli/cli-reference.mdx in cline/cline. */
function extractClineFinalMessage(stdout: string): string | undefined {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    try {
      const event = JSON.parse(line);
      if (event.type === "run_result") {
        return event.finishReason !== "aborted" && typeof event.text === "string" ? event.text : undefined;
      }
    } catch { /* Ignore diagnostics outside the JSON result. */ }
  }
  return undefined;
}

function extractClaudeResultEvent(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    const event = parseJsonObject(line);
    if (event?.type === "result") {
      return event;
    }
  }
  return undefined;
}

function extractClaudeSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (!event) continue;
    if (
      (event.type === "system" && event.subtype === "init") ||
      event.type === "result"
    ) {
      if (typeof event.session_id === "string" && UUID_PATTERN.test(event.session_id)) {
        return event.session_id;
      }
    }
  }
  return undefined;
}

function extractClaudeFinalMessage(stdout: string): string | undefined {
  const event = extractClaudeResultEvent(stdout);
  if (!event || event.is_error === true) return undefined;
  return typeof event.result === "string" ? event.result : undefined;
}

function extractClaudeErrorReason(stdout: string): string | undefined {
  const event = extractClaudeResultEvent(stdout);
  if (!event || event.is_error !== true) return undefined;
  if (typeof event.result === "string" && event.result.trim()) return event.result.trim();
  if (typeof event.api_error === "string" && event.api_error.trim()) return event.api_error.trim();
  return "Claude Code returned an error result.";
}

function extractClaudeUsage(stdout: string): HarnessUsage | undefined {
  const event = extractClaudeResultEvent(stdout);
  if (!event || !isRecord(event.usage)) return undefined;
  const baseInput = event.usage.input_tokens;
  const output = event.usage.output_tokens;
  if (!isTokenCount(baseInput) || !isTokenCount(output)) return undefined;
  const cacheRead = isTokenCount(event.usage.cache_read_input_tokens) ? event.usage.cache_read_input_tokens : 0;
  const cacheCreate = isTokenCount(event.usage.cache_creation_input_tokens) ? event.usage.cache_creation_input_tokens : 0;
  const inputTokens = baseInput + cacheRead + cacheCreate;
  if (!isTokenCount(inputTokens) || !isTokenCount(inputTokens + output)) return undefined;
  return {
    tokensUsed: inputTokens + output,
    inputTokens,
    cachedInputTokens: cacheRead,
    outputTokens: output,
  };
}

const OPENCODE_SESSION_PATTERN = /^ses_[A-Za-z0-9_-]+$/;

function extractOpenCodeSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (typeof event?.sessionID === "string" && OPENCODE_SESSION_PATTERN.test(event.sessionID)) {
      return event.sessionID;
    }
  }
  return undefined;
}

function extractOpenCodeFinalMessage(stdout: string): string | undefined {
  const parts: string[] = [];
  let sawEvent = false;
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (!event || typeof event.type !== "string") continue;
    if (event.type === "step_start" || event.type === "text" || event.type === "step_finish") {
      sawEvent = true;
    }
    if (event.type === "text" && isRecord(event.part) && typeof event.part.text === "string") {
      parts.push(event.part.text);
    }
  }
  if (!sawEvent) return undefined;
  return parts.join("");
}

function extractOpenCodeUsage(stdout: string): HarnessUsage | undefined {
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let totalTokens = 0;
  let found = false;
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (event?.type !== "step_finish" || !isRecord(event.part) || !isRecord(event.part.tokens)) continue;
    const tokens = event.part.tokens;
    const input = tokens.input;
    const output = tokens.output;
    if (!isTokenCount(input) || !isTokenCount(output)) continue;
    const readCache = isRecord(tokens.cache) && isTokenCount(tokens.cache.read) ? tokens.cache.read : 0;
    const total = isTokenCount(tokens.total) ? tokens.total : input + output;
    found = true;
    inputTokens += input;
    outputTokens += output;
    cachedInputTokens += readCache;
    totalTokens += total;
  }
  if (!found || !isTokenCount(inputTokens) || !isTokenCount(outputTokens) || !isTokenCount(totalTokens)) {
    return undefined;
  }
  return {
    tokensUsed: totalTokens,
    inputTokens,
    ...(cachedInputTokens <= inputTokens ? { cachedInputTokens } : {}),
    outputTokens,
  };
}

function extractAntigravitySessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (!event) continue;
    const direct = event.conversation_id;
    if (typeof direct === "string" && UUID_PATTERN.test(direct)) return direct;
    if (event.event === "result" && isRecord(event.result) && typeof event.result.conversation_id === "string" && UUID_PATTERN.test(event.result.conversation_id)) {
      return event.result.conversation_id;
    }
  }
  return undefined;
}

function extractAntigravityResultPayload(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.trim().split(/\r?\n/).reverse()) {
    const event = parseJsonObject(line);
    if (!event) continue;
    if (event.event === "result" && isRecord(event.result)) return event.result;
    if (typeof event.conversation_id === "string" && typeof event.status === "string" && typeof event.response === "string") {
      return event;
    }
  }
  return undefined;
}

/**
 * The answer of a finished turn, or the text streamed before the turn ended.
 * A result without SUCCESS still fails the task through failureReason; its
 * partial response is kept as evidence.
 */
function extractAntigravityFinalMessage(stdout: string): string | undefined {
  const result = extractAntigravityResultPayload(stdout);
  if (result) {
    const response = typeof result.response === "string" ? result.response : undefined;
    if (result.status === "SUCCESS") return response;
    return response?.trim() ? response : antigravityStreamedText(stdout);
  }
  return antigravityStreamedText(stdout);
}

/** Concatenate agent_response text deltas; separate the text of different steps. */
function antigravityStreamedText(stdout: string): string | undefined {
  let text = "";
  let lastStep: unknown;
  for (const line of stdout.split(/\r?\n/)) {
    const event = parseJsonObject(line);
    if (!event || event.event !== "step_update") continue;
    const step = isRecord(event.step_update) ? event.step_update : event;
    if (step.step_type !== "agent_response" || typeof step.text_delta !== "string") continue;
    if (text && step.step_index !== lastStep && !text.endsWith("\n\n")) {
      text += text.endsWith("\n") ? "\n" : "\n\n";
    }
    text += step.text_delta;
    lastStep = step.step_index;
  }
  return text.trim() ? text : undefined;
}

function extractAntigravityUsage(stdout: string): HarnessUsage | undefined {
  const result = extractAntigravityResultPayload(stdout);
  if (!result || !isRecord(result.usage)) return undefined;
  const input = result.usage.input_tokens;
  const output = result.usage.output_tokens;
  if (!isTokenCount(input) || !isTokenCount(output)) return undefined;
  const cached = isTokenCount(result.usage.cache_read_tokens) ? result.usage.cache_read_tokens : undefined;
  const total = isTokenCount(result.usage.total_tokens) ? result.usage.total_tokens : input + output;
  if (!isTokenCount(total)) return undefined;
  return {
    tokensUsed: total,
    inputTokens: input,
    ...(cached !== undefined && cached <= input ? { cachedInputTokens: cached } : {}),
    outputTokens: output,
  };
}

export function sessionContinuationHarnessIds(): string[] {
  return harnessAdapters.filter((adapter) => adapter.supportsSessionContinuation).map((adapter) => adapter.id);
}

/** Drop npm/npx local `node_modules/.bin` and relative PATH entries so project
 * files cannot impersonate installed agent CLIs during discovery. */
export function sanitizedDiscoveryPath(envPath = process.env.PATH ?? ""): string {
  return envPath
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) =>
      entry.length > 0 &&
      isAbsolute(entry) &&
      !/(?:^|[\\/])node_modules[\\/]\.bin(?:[\\/]|$)/i.test(entry)
    )
    .join(delimiter);
}

/** Environment for every process Ennodia starts: version probes, sign-in
 * checks, updaters and workers. An agent resolves `git`, `node` and its other
 * tools by name, so it must not inherit the local bin directories that
 * npm/npx put first on PATH. */
export function childEnvironment(
  extra: Record<string, string | undefined> = {},
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = { ...env };
  // Windows matches the variable name without regard to case. Clean each
  // spelling in place; adding a second key would leave the choice to the OS.
  const windows = process.platform === "win32";
  for (const key of Object.keys(result)) {
    const value = result[key];
    if ((key === "PATH" || (windows && key.toUpperCase() === "PATH")) && typeof value === "string") {
      result[key] = sanitizedDiscoveryPath(value);
    }
  }
  return { ...result, ...extra };
}

export function findHarnessAdapter(id: string): HarnessAdapter | undefined {
  return harnessAdapters.find((adapter) => adapter.id === id);
}

async function discoverHarness(
  adapter: HarnessAdapter,
): Promise<HarnessDiscovery> {
  const safePath = sanitizedDiscoveryPath();
  const commandPath = (safePath ? adapter.commandCandidates
    .map((candidate) => Bun.which(candidate, { PATH: safePath }))
    .find((match): match is string => Boolean(match)) : undefined)
    // GUI/MCP launches may omit native install roots; keep every existing safe PATH candidate first.
    ?? (process.platform === "darwin" ? adapter.commandCandidates
      .map((candidate) => Bun.which(candidate, {
        PATH: ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")].join(":"),
      }))
      .find((match): match is string => Boolean(match)) : undefined);

  const appPath = adapter.appPaths?.find((path) => existsSync(path));
  let version: string | undefined;
  const notes = [...(adapter.notes ?? [])];
  if (commandPath) {
    try {
      version = await readVersion(commandPath, adapter);
    } catch (error) {
      notes.push(`Version check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const available = Boolean(commandPath || appPath);
  const runnable = Boolean(commandPath && adapter.buildCommand);

  return {
    id: adapter.id,
    name: adapter.name,
    kind: adapter.kind,
    available,
    runnable,
    commandPath,
    appPath,
    version,
    capabilities: adapter.capabilities,
    notes,
    ...(adapter.inputGuidance ? { inputGuidance: [...adapter.inputGuidance] } : {}),
  };
}

async function readVersion(
  commandPath: string,
  adapter: HarnessAdapter,
): Promise<string | undefined> {
  if (!adapter.versionArgs) {
    return undefined;
  }

  const result = await capture(commandPath, adapter.versionArgs, {
    timeoutMs: DEFAULT_VERSION_TIMEOUT_MS,
  });
  if (result.timedOut) throw new Error("Version probe timed out.");
  if (result.exitCode !== 0) throw new Error(`Version probe exited with code ${result.exitCode}.`);

  const text = `${result.stdout}\n${result.stderr}`.trim();
  return text.split(/\r?\n/).find((line) => line.trim())?.trim();
}

async function capture(
  command: string,
  args: string[],
  options: { timeoutMs: number },
): Promise<CaptureResult> {
  const child = Bun.spawn({
    cmd: [command, ...args],
    env: childEnvironment(),
    stdout: "pipe",
    stderr: "pipe",
    detached: process.platform !== "win32",
  });

  let timedOut = false;
  let timeout: Timer | undefined;
  const readers = [child.stdout.getReader(), child.stderr.getReader()];
  const output = ["", ""];
  const drained = Promise.all(readers.map(async (reader, index) => {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        output[index] = (output[index] + decoder.decode(value, { stream: true })).slice(0, 8_000);
      }
      output[index] += decoder.decode();
    } catch { /* cancellation closes a stalled pipe */ }
    finally { reader.releaseLock(); }
  }));

  try {
    const exitCode = await Promise.race([
      Promise.all([drained, child.exited]).then(([, code]) => code),
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => {
          timedOut = true;
          signalOwnedProcess(child, "SIGKILL");
          for (const reader of readers) void reader.cancel().catch(() => undefined);
          resolve(null);
        }, options.timeoutMs);
      }),
    ]);
    return { stdout: output[0], stderr: output[1], exitCode, timedOut };
  } finally {
    clearTimeout(timeout);
    if (!timedOut) signalOwnedProcess(child, "SIGKILL");
  }
}

function toGoDuration(timeoutMs = DEFAULT_TASK_TIMEOUT_MS): string {
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  return `${seconds}s`;
}
