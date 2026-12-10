import { describe, expect, it } from "bun:test";
import { delimiter } from "node:path";
import { assertHarnessSettingsSupported, DEFAULT_TASK_TIMEOUT_MS, harnessAdapters, hasMultimodalInput, openCodeQuotaError, sanitizedDiscoveryPath, withInputGuidance } from "./harnesses";
import { allPriorityHarnessIds } from "./priority";

describe("harness adapters", () => {
  it("exposes OpenCode errors and recognizes only primary native Go quota failures", () => {
    const adapter = harnessAdapters.find(a => a.id === "opencode")!;
    expect(adapter.buildCommand!("opencode", { prompt: "review", model: "opencode-go/kimi-k3.1-pro" }).args).toEqual([
      "run", "--print-logs", "--log-level", "ERROR", "--model", "opencode-go/kimi-k3.1-pro", "--", "review",
    ]);
    const log = 'timestamp=2026-11-11T17:01:04.854Z level=ERROR run=b901e653 message="stream error" providerID=opencode-go modelID=kimi-k3.1-pro session.id=ses_fixture small=false agent=build mode=primary error.error="AI_APICallError: OpenCode Go usage limit reached"';
    expect(openCodeQuotaError(log)).toBe("OpenCode Go usage limit reached");
    expect(openCodeQuotaError(log.replace("OpenCode Go usage limit reached", "Go usage limit exceeded"))).toBe("Go usage limit exceeded");
    for (const text of [log.slice(0, -1), `Quoted: ${log}`, log.replace("small=false", "small=true"), log.replace("mode=primary", "mode=subagent"), log.replace("usage limit reached", "temporary network failure")]) {
      expect(openCodeQuotaError(text)).toBeUndefined();
    }
    expect(adapter.streamFailureReason!(log, "")).toBeUndefined();
  });

  it("runs Kilo Code without auto-approval flags", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "kilo");

    expect(adapter?.buildCommand).toBeDefined();

    const command = adapter?.buildCommand?.("/bin/kilo", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
      model: "provider/model",
    });

    expect(command?.args).toEqual([
      "run",
      "--dir",
      "/tmp/ennodia-fixture",
      "--model",
      "provider/model",
      "--",
      "review this repo",
    ]);
    expect(command?.args).not.toContain("--auto");
    expect(command?.args).not.toContain("--dangerously-skip-permissions");
  });

  it("passes Codex reasoning effort through native model configuration", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");

    expect(adapter?.supportsReasoningEffort).toBe(true);
    const command = adapter?.buildCommand?.("/bin/codex", {
      prompt: "review this repo",
      model: "gpt-5.6-luna",
      reasoningEffort: "max",
    });

    expect(command?.args).toContain("-c");
    expect(command?.args).toContain('model_reasoning_effort="max"');
  });

  it("keeps Codex runs ephemeral by default", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");

    const command = adapter?.buildCommand?.("/bin/codex", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
    });

    expect(command?.args).toEqual([
      "exec",
      "--color",
      "never",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--ephemeral",
      "-C",
      "/tmp/ennodia-fixture",
      "--",
      "review this repo",
    ]);
    expect(command?.args).not.toContain("--json");
  });

  it("uses read-only JSON persistence for a new Codex session", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");

    expect(adapter?.supportsSessionContinuation).toBe(true);
    const command = adapter?.buildCommand?.("/bin/codex", {
      prompt: "continue the review",
      cwd: "/tmp/ennodia-fixture",
      model: "gpt-5.6-luna",
      reasoningEffort: "max",
      persistSession: true,
      continueTaskId: "manager-task-id",
      finalMessagePath: "/tmp/final-message.txt",
    });

    expect(command?.args).toEqual([
      "exec",
      "--color",
      "never",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "-C",
      "/tmp/ennodia-fixture",
      "--model",
      "gpt-5.6-luna",
      "-c",
      'model_reasoning_effort="max"',
      "--json",
      "-o",
      "/tmp/final-message.txt",
      "--",
      "continue the review",
    ]);
    expect(command?.args).not.toContain("--ephemeral");
  });

  it("resumes a Codex session with its exact native ID", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");
    const nativeSessionId = "123e4567-e89b-12d3-a456-426614174000";

    const command = adapter?.buildCommand?.("/bin/codex", {
      prompt: "return the earlier finding",
      cwd: "/tmp/ennodia-fixture",
      model: "gpt-5.6-luna",
      reasoningEffort: "low",
      persistSession: true,
      nativeSessionId,
      finalMessagePath: "/tmp/resumed-message.txt",
    });

    expect(command?.args).toEqual([
      "exec",
      "--color",
      "never",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "-C",
      "/tmp/ennodia-fixture",
      "--model",
      "gpt-5.6-luna",
      "-c",
      'model_reasoning_effort="low"',
      "resume",
      nativeSessionId,
      "--json",
      "-o",
      "/tmp/resumed-message.txt",
      "--",
      "return the earlier finding",
    ]);
    expect(command?.args).not.toContain("--ephemeral");
  });

  it("extracts only a valid native Codex thread.started UUID", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");
    const extractSessionId = adapter?.extractSessionId;
    const nativeSessionId = "123e4567-e89b-12d3-a456-426614174000";

    expect(extractSessionId?.(`A prose mention of ${nativeSessionId}`)).toBeUndefined();
    expect(extractSessionId?.(JSON.stringify({
      type: "thread.started",
      thread_id: "not-a-uuid",
    }))).toBeUndefined();
    expect(extractSessionId?.([
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({ type: "thread.started", thread_id: nativeSessionId }),
    ].join("\n"))).toBe(nativeSessionId);
    expect(extractSessionId?.(JSON.stringify({
      type: "thread.started",
      thread_id: nativeSessionId,
    }).slice(0, -3))).toBeUndefined();
  });

  it("prefers Codex token summaries written to stderr", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "codex");

    const completedTurn = JSON.stringify({
      type: "turn.completed",
      usage: {
        input_tokens: 100,
        cached_input_tokens: 80,
        output_tokens: 7,
      },
    });

    expect(adapter?.extractUsage?.([completedTurn, completedTurn].join("\n"), ""))
      .toEqual({
        tokensUsed: 214,
        inputTokens: 200,
        cachedInputTokens: 160,
        outputTokens: 14,
      });
    expect(adapter?.extractUsage?.([
      completedTurn,
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 5, cached_input_tokens: 6, output_tokens: 1 },
      }),
    ].join("\n"), "")).toBeUndefined();
    expect(adapter?.extractUsage?.(JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: Number.MAX_SAFE_INTEGER + 1, output_tokens: 1 },
    }), "")).toBeUndefined();

    for (const type of ["turn.started", "turn.failed"]) {
      expect(adapter?.extractUsage?.(
        [completedTurn, JSON.stringify({ type })].join("\n"),
        "tokens used\n107\n",
      )).toBeUndefined();
    }

    expect(adapter?.extractUsage?.("tokens used\n1,000\n", "tokens used\n55,173\n"))
      .toEqual({ tokensUsed: 55_173 });
    expect(adapter?.extractUsage?.("answer", "user\ntokens used\n1\nnot a summary\ntokens used\n55,173\n"))
      .toEqual({ tokensUsed: 55_173 });
    expect(adapter?.extractUsage?.("answer", "user\ntokens used\n1\nnot a summary"))
      .toBeUndefined();
    expect(adapter?.extractUsage?.("tokens used\n1,000\n", ""))
      .toEqual({ tokensUsed: 1_000 });
  });

  it("runs Hermes Agent through quiet single-query chat without yolo", () => {
    const adapter = harnessAdapters.find((candidate) =>
      candidate.id === "hermes-agent"
    );

    expect(adapter?.buildCommand).toBeDefined();

    const command = adapter?.buildCommand?.("/bin/hermes", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
      model: "provider/model",
    });

    expect(command?.args).toEqual([
      "chat",
      "--query",
      "review this repo",
      "--quiet",
      "--source",
      "ennodia",
      "--model",
      "provider/model",
    ]);
    expect(command?.args).not.toContain("--yolo");
  });

  it("runs Kiro CLI non-interactively without trusting tools by default", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "kiro");

    expect(adapter?.buildCommand).toBeDefined();

    const command = adapter?.buildCommand?.("/bin/kiro-cli", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
      model: "provider/model",
    });

    expect(command?.args).toEqual([
      "chat",
      "--no-interactive",
      "--trust-tools=",
      "--wrap",
      "never",
      "--model",
      "provider/model",
      "--",
      "review this repo",
    ]);
    expect(command?.args).not.toContain("--trust-all-tools");
  });

  it("runs Cline CLI with auto-approval explicitly disabled", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "cline");

    expect(adapter?.buildCommand).toBeDefined();

    const command = adapter?.buildCommand?.("/bin/cline", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
      model: "provider/model",
    });

    expect(command?.args).toEqual([
      "--auto-approve",
      "false",
      "--json",
      "--cwd",
      "/tmp/ennodia-fixture",
      "--model",
      "provider/model",
      "--",
      "review this repo",
    ]);
    expect(command?.args).not.toContain("--zen");
  });

  it("passes Antigravity prompts as the --print value", () => {
    const adapter = harnessAdapters.find((candidate) =>
      candidate.id === "antigravity"
    );

    expect(adapter?.buildCommand).toBeDefined();

    const command = adapter?.buildCommand?.("/bin/agy", {
      prompt: "review this repo",
      cwd: "/tmp/ennodia-fixture",
      model: "gemini-3.7-flash-high",
      timeoutMs: 12_345,
    });

    expect(command?.args).toEqual([
      "--sandbox",
      "--print",
      "review this repo",
      "--print-timeout",
      "13s",
      "--output-format",
      "stream-json",
      "--add-dir",
      "/tmp/ennodia-fixture",
      "--model",
      "gemini-3.7-flash-high",
    ]);
    expect(command?.stdin).toBeUndefined();
  });

  it("keeps the text Antigravity streamed when the turn ends without a result", () => {
    const agy = harnessAdapters.find((a) => a.id === "antigravity")!;
    const cid = "9ec58bfd-0000-4000-8000-000000000000";
    const step = (fields: Record<string, unknown>) =>
      JSON.stringify({ event: "step_update", step_update: { conversation_id: cid, ...fields } });
    const streamed = [
      JSON.stringify({ event: "init", conversation_id: cid, init: { cwd: "/tmp/x", tools: [] } }),
      step({ step_index: 0, state: "DONE", step_type: "user_input" }),
      step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: "Found two " }),
      step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: "issues so far." }),
      step({ step_index: 2, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", output: "ok" } }),
      step({ step_index: 3, state: "ACTIVE", step_type: "agent_response", text_delta: "Third: the cache key" }),
    ].join("\n");

    // Killed at the time limit: no result event, only streamed steps.
    expect(agy.extractFinalMessage!(streamed)).toBe("Found two issues so far.\n\nThird: the cache key");
    expect(agy.extractSessionId!(streamed)).toBe(cid);
    expect(agy.failureReason!(streamed, "error: interrupted\n")).toBeUndefined();

    // A result that is not SUCCESS fails the task, and its partial response is kept.
    const interrupted = `${streamed}\n${JSON.stringify({ event: "result", result: { conversation_id: cid, status: "INTERRUPTED", response: "Found two issues so far.", error: "print timeout" } })}`;
    expect(agy.failureReason!(interrupted, "")).toBe("print timeout");
    expect(agy.extractFinalMessage!(interrupted)).toBe("Found two issues so far.");
    const emptyError = `${streamed}\n${JSON.stringify({ event: "result", result: { conversation_id: cid, status: "ERROR", response: "" } })}`;
    expect(agy.extractFinalMessage!(emptyError)).toBe("Found two issues so far.\n\nThird: the cache key");

    // Step fields at the top level are read too, and plain text is left to the raw output.
    expect(agy.extractFinalMessage!(JSON.stringify({ event: "step_update", step_type: "agent_response", text_delta: "flat" }))).toBe("flat");
    expect(agy.extractFinalMessage!("plain text answer\n")).toBeUndefined();
    expect(agy.readinessAnswer!("ENNODIA_READY_abc\n")).toBe("ENNODIA_READY_abc\n");
  });

  it("keeps every priority-list harness backed by a real adapter", () => {
    const adapterIds = new Set(harnessAdapters.map((adapter) => adapter.id));

    for (const priorityId of allPriorityHarnessIds()) {
      expect(adapterIds.has(priorityId)).toBe(true);
    }
  });

  it("returns Cline's final text from its JSON events for tasks, not the event stream", () => {
    const cline = harnessAdapters.find((adapter) => adapter.id === "cline")!;
    const events = (finishReason: string) => [
      JSON.stringify({ type: "run_start", text: "Review the plan." }),
      "plain diagnostic line",
      JSON.stringify({ type: "tool_call", name: "read_file" }),
      JSON.stringify({ type: "run_result", finishReason, text: "The plan misses a rollback step." }),
    ].join("\n");

    expect(cline.extractFinalMessage?.(events("completed"))).toBe("The plan misses a rollback step.");
    expect(cline.extractFinalMessage?.(events("aborted"))).toBeUndefined();
    expect(cline.extractFinalMessage?.("not json")).toBeUndefined();
    expect(cline.readinessAnswer?.(events("completed"))).toBe("The plan misses a rollback step.");
  });

  it("scopes Antigravity's native-audio evidence to the observed CLI, model, and sample", () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "antigravity");
    const guidance = adapter?.inputGuidance?.join("\n") ?? "";

    expect(guidance).toContain("headless input is text-only");
    expect(guidance).toContain("agy 1.2.0 and gemini-3.8-flash-medium");
    expect(guidance).toContain("eight-second MP3 loaded through view_file");
    expect(guidance).toContain("spoken words absent from the prompt");
    expect(guidance).toContain("scoped observations, not a universal FLAC/WAV support rule");
    expect(guidance).toContain("keep normal permission settings");
  });

  it("recognizes media paths without inferring verified access for other harnesses", () => {
    for (const prompt of ["Inspect /tmp/sample.MP3", "Inspect /tmp/frame.png", "Listen to this recording.", "Compare these recordings.", "Inspect /tmp/reference.ogg", "Assess voice fidelity."]) {
      expect(hasMultimodalInput(prompt)).toBe(true);
      const guided = withInputGuidance(prompt, harnessAdapters.find((adapter) => adapter.id === "codex"));
      expect(guided.startsWith(prompt)).toBe(true);
      expect(guided).toContain("Missing guidance means unverified access");
      expect(guided).not.toContain("gemini-3.8-flash-medium");
    }
    expect(hasMultimodalInput("Review the release plan and listenPort setting.")).toBe(false);
  });

  it("names every unsupported setting in one error", () => {
    const antigravity = harnessAdapters.find((adapter) => adapter.id === "antigravity")!;
    expect(() => assertHarnessSettingsSupported(antigravity, { nativeSubagents: "disabled", nativeSandbox: "read-only" }))
      .toThrow("Antigravity (antigravity) does not support nativeSubagents control or nativeSandbox control. Omit these settings for this harness.");
    expect(() => assertHarnessSettingsSupported(antigravity, { reasoningEffort: "low" }))
      .toThrow("does not support explicit reasoningEffort. Omit this setting for this harness.");
    const codex = harnessAdapters.find((adapter) => adapter.id === "codex")!;
    expect(() => assertHarnessSettingsSupported(codex, { nativeSubagents: "disabled", nativeSandbox: "read-only", reasoningEffort: "high" })).not.toThrow();
  });

  it("defaults per-task timeout to 10 minutes", () => {
    expect(DEFAULT_TASK_TIMEOUT_MS).toBe(10 * 60 * 1000);
  });

  it("strips node_modules/.bin and relative entries from discovery PATH", () => {
    const raw = [
      "/tmp/project/node_modules/.bin",
      "/tmp/node_modules/.bin",
      ".",
      "./bin",
      "",
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ].join(delimiter);
    expect(sanitizedDiscoveryPath(raw)).toBe(["/opt/homebrew/bin", "/usr/local/bin"].join(delimiter));
  });

  it("runs Claude Code with JSON output and supports stream-json continuation", () => {
    const claude = harnessAdapters.find((a) => a.id === "claude-code")!;
    expect(claude.supportsSessionContinuation).toBe(true);
    const ephemeral = claude.buildCommand!("/bin/claude", { prompt: "review", model: "opus" });
    expect(ephemeral.args).toEqual(["-p", "--output-format", "json", "--no-session-persistence", "--model", "opus", "--", "review"]);

    const persistent = claude.buildCommand!("/bin/claude", { prompt: "review", persistSession: true });
    expect(persistent.args).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--", "review"]);

    const id = "9a2b613c-e57c-4d70-89da-03ca9df557d7";
    const resumed = claude.buildCommand!("/bin/claude", { prompt: "follow up", persistSession: true, nativeSessionId: id });
    expect(resumed.args).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--resume", id, "--", "follow up"]);

    const okStream = [
      JSON.stringify({ type: "system", subtype: "init", session_id: id }),
      JSON.stringify({
        type: "result",
        is_error: false,
        session_id: id,
        result: "Clean answer",
        usage: { input_tokens: 100, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 25 },
      }),
    ].join("\n");
    expect(claude.extractSessionId!(okStream)).toBe(id);
    expect(claude.extractFinalMessage!(okStream)).toBe("Clean answer");
    expect(claude.readinessAnswer!(okStream)).toBe("Clean answer");
    expect(claude.extractUsage!(okStream, "")).toEqual({
      tokensUsed: 175,
      inputTokens: 150,
      cachedInputTokens: 40,
      outputTokens: 25,
    });
    expect(claude.failureReason!(okStream, "")).toBeUndefined();

    const errJson = JSON.stringify({
      type: "result",
      is_error: true,
      api_error: "usage_limit_reached",
      result: "You've hit your 5-hour limit",
    });
    expect(claude.extractFinalMessage!(errJson)).toBeUndefined();
    expect(claude.failureReason!(errJson, "")).toBe("You've hit your 5-hour limit");
  });

  it("supports session continuation and structured extraction for Antigravity, OpenCode, and Kilo", () => {
    const agy = harnessAdapters.find((a) => a.id === "antigravity")!;
    const cid = "46527758-b7b2-4bf8-b027-171417d0719e";
    expect(agy.supportsSessionContinuation).toBe(true);
    expect(agy.buildCommand!("/bin/agy", { prompt: "hi", persistSession: true, nativeSessionId: cid, timeoutMs: 30_000 }).args)
      .toContain("--conversation");
    const agyStream = [
      JSON.stringify({ event: "init", conversation_id: cid }),
      JSON.stringify({ event: "result", result: { conversation_id: cid, status: "SUCCESS", response: "MANGO-7429\n", usage: { input_tokens: 120, output_tokens: 10, cache_read_tokens: 80, total_tokens: 130 } } }),
    ].join("\n");
    expect(agy.extractSessionId!(agyStream)).toBe(cid);
    expect(agy.extractFinalMessage!(agyStream)).toBe("MANGO-7429\n");
    expect(agy.readinessAnswer!(agyStream)).toBe("MANGO-7429\n");
    expect(agy.extractUsage!(agyStream, "")).toEqual({ tokensUsed: 130, inputTokens: 120, cachedInputTokens: 80, outputTokens: 10 });

    for (const id of ["opencode", "kilo"]) {
      const adapter = harnessAdapters.find((a) => a.id === id)!;
      expect(adapter.supportsSessionContinuation).toBe(true);
      const resumed = adapter.buildCommand!(`/bin/${id}`, { prompt: "next", persistSession: true, nativeSessionId: "ses_abc123" });
      expect(resumed.args).toContain("--format");
      expect(resumed.args).toContain("json");
      expect(resumed.args).toContain("-s");
      expect(resumed.args).toContain("ses_abc123");
      const stream = [
        JSON.stringify({ type: "step_start", sessionID: "ses_abc123" }),
        JSON.stringify({ type: "text", sessionID: "ses_abc123", part: { type: "text", text: "Final reply" } }),
        JSON.stringify({ type: "step_finish", sessionID: "ses_abc123", part: { tokens: { total: 200, input: 150, output: 50, cache: { read: 30, write: 0 } } } }),
      ].join("\n");
      expect(adapter.extractSessionId!(stream)).toBe("ses_abc123");
      expect(adapter.extractFinalMessage!(stream)).toBe("Final reply");
      expect(adapter.extractUsage!(stream, "")).toEqual({ tokensUsed: 200, inputTokens: 150, cachedInputTokens: 30, outputTokens: 50 });
    }
  });
});
