import type { TaskView } from "./tasks";
import { truncate } from "./internal";
import { openCodeQuotaError } from "./harnesses";

export type TaskOutputPreview = {
  harnessId: string;
  chars: number;
  preview: string;
};

export type TaskDiagnosis = {
  summary: string;
  likelyCause: string;
  suggestions: string[];
  partialOutputPreviews?: TaskOutputPreview[];
};

const PREVIEW_CHARS = 240;

export function diagnoseTasks(tasks: TaskView[]): TaskDiagnosis | undefined {
  const failedTasks = tasks.filter((task) => task.status !== "succeeded");
  if (failedTasks.length === 0) {
    return undefined;
  }

  if (failedTasks.every((task) => task.status === "cancelled")) {
    return undefined;
  }

  const summary = failedTasks.map(summaryLine).join(" ");
  const partialOutputPreviews = failedTasks
    .map(outputPreview)
    .filter(isTaskOutputPreview);

  return {
    summary,
    likelyCause: likelyCause(failedTasks),
    suggestions: suggestions(failedTasks, partialOutputPreviews.length > 0),
    partialOutputPreviews: partialOutputPreviews.length > 0
      ? partialOutputPreviews
      : undefined,
  };
}

function likelyCause(tasks: TaskView[]): string {
  if (tasks.every(hasQuotaError)) {
    return "Provider usage capacity was exhausted. This attempt does not establish solution quality or a cost saving.";
  }
  if (tasks.every(hasAuthenticationError)) {
    return "Agent authentication failed. This attempt did not establish how the selected model would handle the task.";
  }
  if (tasks.every(hasOutdatedCliError)) {
    return "The installed agent CLI is older than the requested model requires. This attempt did not establish how the model would handle the task.";
  }
  if (tasks.every(hasHeadlessPermissionDenial)) {
    const permission = headlessDeniedPermission(tasks[0]!);
    return `The agent tried a tool that needs the ${permission ? `"${permission}" ` : ""}permission, which its headless mode cannot ask for, so it stopped without an answer. This attempt did not measure the model.`;
  }
  if (tasks.every(hasStartupConflictError)) {
    return "The agent CLI stopped during startup because another instance held its local database. This attempt did not reach the model.";
  }
  if (tasks.every((task) => task.timedOut)) {
    if (tasks.some(outputChars) && tasks.some(hasRecentOutput)) {
      return "The task produced output near its deadline but did not return a completed result.";
    }

    if (tasks.some(outputChars)) {
      return "Ennodia stopped the task at its execution deadline after capturing output; the value of that output is not yet assessed.";
    }

    return "Ennodia stopped the task at its execution deadline without captured output. This does not establish whether the model was investigating, blocked, or unable to solve the task.";
  }

  if (tasks.some((task) => task.drainTimedOut)) {
    return "Output drain timed out; captured output may be incomplete.";
  }

  if (tasks.some((task) => !task.timedOut && !task.cancelRequested && task.exitCode !== undefined && task.exitCode !== null && task.exitCode !== 0)) {
    return "Provider command error or bad configuration.";
  }

  if (tasks.some((task) => task.status === "cancelled")) {
    return "Some providers were cancelled before returning an answer.";
  }

  return "Provider failure; inspect task events and captured output for details.";
}

function suggestions(
  tasks: TaskView[],
  hasPartialOutput: boolean,
): string[] {
  const result = new Set<string>();

  if (tasks.some(hasQuotaError)) {
    result.add("Preserve partial findings. Check capacity through the provider's supported interface before retrying; do not repeat calls against the exhausted account.");
  }

  if (tasks.some(hasAuthenticationError)) {
    result.add("Sign in through the affected agent's supported CLI, then retry the same task.");
  }

  if (tasks.some(hasOutdatedCliError)) {
    result.add("Update the affected agent CLI through its supported updater, then retry the same task. Choosing a model that the installed version supports also works.");
  }

  if (tasks.some(hasHeadlessPermissionDenial)) {
    result.add("Retry and tell the agent to use its own file tools, without running commands. To allow one specific command, add it to the agent's own permission settings, such as permissions.allow in Antigravity's settings.json.");
  }

  if (tasks.some(hasStartupConflictError)) {
    result.add("Retry the same task. Starting fewer tasks on the same agent at once, or a few seconds apart, avoids the conflict.");
  }

  if (tasks.some((task) => task.timedOut)) {
    result.add("Review captured findings and partial changes before retrying. Check the assigned scope, deadline, tool access, and permissions; continue useful work with an adequate budget instead of repeating the investigation.");
  }

  if (hasPartialOutput) {
    result.add("Inspect partial output and events with ennodia_get_task.");
  }

  if (tasks.some((task) => !task.timedOut && !task.cancelRequested && task.exitCode !== undefined && task.exitCode !== null && task.exitCode !== 0)) {
    result.add("Inspect stderr and task events with ennodia_get_task.");
    if (!tasks.every(task => hasAuthenticationError(task) || hasQuotaError(task) || hasOutdatedCliError(task) || hasStartupConflictError(task) || hasHeadlessPermissionDenial(task))) {
      result.add("Check the requested model and command configuration before retrying.");
    }
  }

  if (tasks.some((task) => task.drainTimedOut)) {
    result.add("Inspect captured output; the process exited but output capture did not fully drain.");
  }

  if (result.size === 0) {
    result.add("Inspect task events with ennodia_get_task.");
  }

  return [...result];
}

/** Only native error envelopes count; quoted tool output is not a quota signal. */
export function hasCodexQuotaError(stdout: string): boolean {
  for (const line of stdout.split("\n")) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const message = event?.type === "error" ? event.message
      : event?.type === "turn.failed" ? event.error?.message : undefined;
    if (typeof message === "string" && /^You've hit your usage limit\b/i.test(message)) return true;
  }
  return false;
}

const CLAUDE_QUOTA_OR_BILLING =
  /^(?:You've hit your (?:usage|\d+[ -]hour|weekly) limit\b|Claude Code can't use your Claude subscription\b|rate limit exceeded\b|Add credits to continue\b)|payment is past due\b/i;

function claudeResultErrorText(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    let event: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object") continue;
      event = parsed as Record<string, unknown>;
    } catch { continue; }
    if (event.type === "result" && event.is_error === true) {
      if (typeof event.result === "string" && event.result.trim()) return event.result.trim();
      if (typeof event.api_error === "string" && event.api_error.trim()) return event.api_error.trim();
    }
  }
  return undefined;
}

/** Recognize Claude Code native JSON result errors and standalone plain-text limit/billing lines. */
export function hasClaudeQuotaError(stdout: string, stderr: string): boolean {
  for (const line of stdout.split(/\r?\n/)) {
    let event: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== "object") continue;
      event = parsed as Record<string, unknown>;
    } catch { continue; }
    if (event.type !== "result" || event.is_error !== true) continue;
    if (
      event.api_error === "usage_limit_reached" ||
      event.api_error_type === "rate_limit_error" ||
      event.api_error_status === 429
    ) {
      return true;
    }
    if (typeof event.result === "string" && CLAUDE_QUOTA_OR_BILLING.test(event.result.trim())) {
      return true;
    }
  }

  const stderrTrimmed = stderr.trim();
  if (stderrTrimmed && CLAUDE_QUOTA_OR_BILLING.test(stderrTrimmed)) {
    return true;
  }

  const stdoutTrimmed = stdout.trim();
  if (!stderrTrimmed && stdoutTrimmed) {
    const nonEmptyLines = stdoutTrimmed.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (nonEmptyLines.length <= 2 && CLAUDE_QUOTA_OR_BILLING.test(stdoutTrimmed)) {
      return true;
    }
  }

  return false;
}

function hasQuotaError(task: TaskView): boolean {
  if (task.harnessId === "opencode") return Boolean(openCodeQuotaError(task.stderr));
  if (task.harnessId === "codex") return hasCodexQuotaError(task.stdout) || hasCodexQuotaError(task.stderr);
  if (task.harnessId === "claude-code") return hasClaudeQuotaError(task.stdout, task.stderr);
  return false;
}

function diagnosticText(task: TaskView): string {
  const claudeError = task.harnessId === "claude-code" ? claudeResultErrorText(task.stdout) : undefined;
  return claudeError ? `${claudeError}\n${task.stdout}\n${task.stderr}` : `${task.stdout}\n${task.stderr}`;
}

function hasAuthenticationError(task: TaskView): boolean {
  return !task.timedOut && /^(?:Error: )?(?:Failed to authenticate:|OAuth session expired|Authentication failed:|Not logged in\b)/im
    .test(diagnosticText(task));
}

/** Claude Code reports, for example: "does not support this model; version 2.1.280 or newer is required". */
function hasOutdatedCliError(task: TaskView): boolean {
  return !task.timedOut && /does not support this model[;,.]?\s*version\s+\d[\w.-]*\s+or newer is required/i
    .test(diagnosticText(task));
}

/** Antigravity reports, for example: "a tool required the "command"
 * permission that headless mode cannot prompt for, so it was auto-denied". */
const HEADLESS_DENIAL = /required the "?([\w-]+)"? permission that headless mode cannot prompt for/i;

function hasHeadlessPermissionDenial(task: TaskView): boolean {
  return !task.timedOut && HEADLESS_DENIAL.test(`${task.stdout}\n${task.stderr}`);
}

function headlessDeniedPermission(task: TaskView): string | undefined {
  return HEADLESS_DENIAL.exec(`${task.stdout}\n${task.stderr}`)?.[1];
}

/** OpenCode reports "database is locked" when another instance holds its
 * local database at startup. Ennodia restarts these, so a failure here means
 * the conflict outlasted the restarts. */
function hasStartupConflictError(task: TaskView): boolean {
  return !task.timedOut && !task.stdout.trim() && /database is locked/i.test(task.stderr);
}

function summaryLine(task: TaskView): string {
  const status = task.timedOut ? "timed out" : task.status;
  const facts = [
    `${task.harnessName} ${status} after ${formatDuration(task.elapsedMs)}.`,
    `${task.stdoutChars + task.stderrChars} chars captured.`,
  ];

  if (task.exitCode !== undefined && task.exitCode !== null) {
    facts.push(`Exit code ${task.exitCode}.`);
  }

  return facts.join(" ");
}

function outputPreview(task: TaskView): TaskOutputPreview | undefined {
  // A structured stream is easier to read through its extracted text.
  const text = task.finalMessage?.trim() || task.stdout.trim();
  const output = `${text}\n${task.stderr.trim()}`.trim();
  if (!output) {
    return undefined;
  }

  return {
    harnessId: task.harnessId,
    chars: task.stdoutChars + task.stderrChars,
    preview: truncate(output.replace(/\s+/g, " "), PREVIEW_CHARS),
  };
}

function outputChars(task: TaskView): number {
  return task.stdoutChars + task.stderrChars;
}

function hasRecentOutput(task: TaskView): boolean {
  if (!task.lastOutputAt || !task.endedAt) {
    return false;
  }

  return new Date(task.endedAt).getTime() - new Date(task.lastOutputAt).getTime() <
    10_000;
}

function formatDuration(ms: number): string {
  if (ms < 1_000) {
    return `${ms}ms`;
  }

  return `${Math.round(ms / 1_000)}s`;
}

function isTaskOutputPreview(
  preview: TaskOutputPreview | undefined,
): preview is TaskOutputPreview {
  return Boolean(preview);
}
