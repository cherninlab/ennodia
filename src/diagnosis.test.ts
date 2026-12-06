import { describe, expect, it } from "bun:test";
import { diagnoseTasks, hasCodexQuotaError } from "./diagnosis";
import type { TaskView } from "./tasks";

describe("diagnoseTasks", () => {
  it("distinguishes native capacity errors from model and configuration failures", () => {
    const message = "You've hit your usage limit. Try again later.";
    for (const event of [{type: "error", message}, {type: "turn.failed", error: {message}}]) {
      const stdout = JSON.stringify(event);
      expect(hasCodexQuotaError(stdout)).toBe(true);
      const diagnosis = diagnoseTasks([taskView({harnessId: "codex", stdout})]);
      expect(diagnosis?.likelyCause).toContain("capacity was exhausted");
      expect(diagnosis?.suggestions.join(" ")).not.toContain("Check the requested model");
    }
    expect(hasCodexQuotaError(JSON.stringify({type: "item.completed", item: {type: "command_execution", aggregated_output: message}}))).toBe(false);
    expect(hasCodexQuotaError(message)).toBe(false);
    expect(diagnoseTasks([taskView({harnessId: "codex", stderr: JSON.stringify({type:"error", message})})])?.likelyCause).toContain("capacity was exhausted");
  });
  it("diagnoses timed-out tasks with no output", () => {
    const diagnosis = diagnoseTasks([
      taskView({
        harnessName: "OpenCode",
        status: "failed",
        timedOut: true,
      }),
    ]);

    expect(diagnosis?.summary).toContain("OpenCode timed out");
    expect(diagnosis?.likelyCause).toContain("Ennodia stopped the task at its execution deadline");
    expect(diagnosis?.suggestions).toContain(
      "Review captured findings and partial changes before retrying. Check the assigned scope, deadline, tool access, and permissions; continue useful work with an adequate budget instead of repeating the investigation.",
    );
  });

  it("previews the extracted text of a structured stream, not its raw events", () => {
    const stdout = JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", text_delta: "Partial finding" } });
    const diagnosis = diagnoseTasks([taskView({ harnessId: "antigravity", status: "failed", timedOut: true, stdout, finalMessage: "Partial finding", stderr: "error: interrupted" })]);
    expect(diagnosis?.partialOutputPreviews?.[0]?.preview).toBe("Partial finding error: interrupted");
  });

  it("does not diagnose deadline termination as a bad command configuration", () => {
    const diagnosis = diagnoseTasks([taskView({ timedOut: true, exitCode: 143 })]);
    expect(diagnosis?.suggestions.join(" ")).not.toContain("Check the requested model and command configuration");
    expect(diagnosis?.likelyCause).not.toContain("Provider command error");
  });

  it("includes partial output previews for timed-out tasks with output", () => {
    const diagnosis = diagnoseTasks([
      taskView({
        harnessId: "opencode",
        harnessName: "OpenCode",
        status: "failed",
        timedOut: true,
        stdout: "partial recommendation",
        stdoutChars: "partial recommendation".length,
        lastOutputAt: "2026-06-21T12:00:09.000Z",
        endedAt: "2026-06-21T12:00:10.000Z",
      }),
    ]);

    expect(diagnosis?.likelyCause).toContain("produced output near its deadline");
    expect(diagnosis?.partialOutputPreviews?.[0]).toEqual({
      harnessId: "opencode",
      chars: "partial recommendation".length,
      preview: "partial recommendation",
    });
  });

  it("diagnoses non-zero exits with stderr", () => {
    const diagnosis = diagnoseTasks([
      taskView({
        harnessName: "Claude Code",
        status: "failed",
        exitCode: 7,
        stderr: "model not found",
        stderrChars: "model not found".length,
      }),
    ]);

    expect(diagnosis?.likelyCause).toBe(
      "Provider command error or bad configuration.",
    );
    expect(diagnosis?.suggestions).toContain(
      "Inspect stderr and task events with ennodia_get_task.",
    );
  });

  it("skips diagnosis for intentional user cancellation", () => {
    const diagnosis = diagnoseTasks([
      taskView({
        status: "cancelled",
        cancelRequested: true,
      }),
    ]);

    expect(diagnosis).toBeUndefined();
  });

  it("distinguishes an expired agent login from an unsuccessful model attempt", () => {
    const diagnosis = diagnoseTasks([taskView({
      stdout: "Failed to authenticate: OAuth session expired and could not be refreshed\n",
    })]);
    expect(diagnosis?.likelyCause).toContain("authentication failed");
    expect(diagnosis?.suggestions.join(" ")).toContain("Sign in");
  });

  it("distinguishes an outdated agent CLI from a model or configuration failure", () => {
    const diagnosis = diagnoseTasks([taskView({
      harnessId: "claude-code",
      stdout: "API Error: 400 Claude Code 2.1.267 does not support this model; version 2.1.280 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.\n",
    })]);
    expect(diagnosis?.likelyCause).toContain("older than the requested model requires");
    expect(diagnosis?.suggestions.join(" ")).toContain("Update the affected agent CLI");
    expect(diagnosis?.suggestions.join(" ")).not.toContain("Check the requested model and command configuration");
  });

  it("names a permission that a headless agent could not ask for", () => {
    const diagnosis = diagnoseTasks([taskView({
      harnessId: "antigravity",
      exitCode: 0,
      stderr: "jetski: no output produced — a tool required the \"command\" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json.\n",
    })]);
    expect(diagnosis?.likelyCause).toContain("needs the \"command\" permission, which its headless mode cannot ask for");
    expect(diagnosis?.likelyCause).toContain("did not measure the model");
    expect(diagnosis?.suggestions.join(" ")).toContain("use its own file tools, without running commands");
  });

  it("reports a startup conflict that outlasted Ennodia's restarts", () => {
    const diagnosis = diagnoseTasks([taskView({
      harnessId: "opencode",
      stderr: "Error: Unexpected error\n\ndatabase is locked\n",
      startupRestarts: 3,
    })]);
    expect(diagnosis?.likelyCause).toContain("another instance held its local database");
    expect(diagnosis?.suggestions.join(" ")).toContain("Starting fewer tasks on the same agent at once");
    expect(diagnosis?.suggestions.join(" ")).not.toContain("Check the requested model and command configuration");
  });

  it("diagnoses Claude Code JSON and plain-text usage-limit and billing failures as capacity exhaustion", () => {
    const cases = [
      JSON.stringify({
        type: "result",
        is_error: true,
        api_error_status: 429,
        api_error_type: "rate_limit_error",
        api_error: "usage_limit_reached",
        result: "You've hit your 5-hour limit · resets 2:40pm (Europe/Amsterdam)",
      }),
      JSON.stringify({
        type: "result",
        is_error: true,
        result: "Claude Code can't use your Claude subscription, usually because a payment is past due",
      }),
      "You've hit your 5-hour limit · resets 2:40pm (Europe/Amsterdam)\n",
      "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing\n",
    ];
    for (const stdout of cases) {
      const diagnosis = diagnoseTasks([taskView({ harnessId: "claude-code", harnessName: "Claude Code", stdout })]);
      expect(diagnosis?.likelyCause).toContain("capacity was exhausted");
      expect(diagnosis?.suggestions.join(" ")).not.toContain("Check the requested model");
    }
    const prose = "Summary:\nLine 2\nYou've hit your 5-hour limit is an example message in the docs.\n";
    expect(diagnoseTasks([taskView({ harnessId: "claude-code", stdout: prose })])?.likelyCause)
      .toBe("Provider command error or bad configuration.");
  });
});

function taskView(overrides: Partial<TaskView> = {}): TaskView {
  const now = "2026-06-21T12:00:00.000Z";

  return {
    id: "task-1",
    harnessId: "agent",
    harnessName: "Agent",
    status: "failed",
    cancelRequested: false,
    cwd: "/tmp",
    command: ["agent"],
    promptPreview: "prompt",
    createdAt: now,
    updatedAt: now,
    endedAt: "2026-06-21T12:00:10.000Z",
    elapsedMs: 10_000,
    timeoutMs: 10_000,
    remainingMs: 0,
    etaConfidence: "complete",
    exitCode: 1,
    timedOut: false,
    drainTimedOut: false,
    stdoutChars: 0,
    stderrChars: 0,
    eventCount: 0,
    stdout: "",
    stderr: "",
    events: [],
    ...overrides,
  };
}
