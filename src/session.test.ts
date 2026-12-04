import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskManager } from "./tasks";
import { RunManager } from "./runs";
import { CompareManager } from "./compare";
import type { HarnessAdapter, HarnessDiscovery } from "./harnesses";

it("continues only the latest settled owned session and preserves its directory", async () => {
  const ids: Array<string | undefined> = [];
  const controls: Array<string | undefined> = [];
  const adapter: HarnessAdapter = {
    id: "session-fixture", name: "Session fixture", kind: "cli", commandCandidates: [], capabilities: [],
    supportsSessionContinuation: true,
    supportsNativeSubagentControl: true,
    extractSessionId: stdout => stdout.includes("SESSION:owned") ? "owned" : undefined,
    buildCommand: (_path, input) => {
      ids.push(input.nativeSessionId);
      controls.push(input.nativeSubagents);
      return { command: process.execPath, cwd: input.cwd,
        args: ["-e", "console.log('SESSION:owned'); await Bun.sleep(80); console.log('finding')"] };
    },
  };
  const discovery: HarnessDiscovery = { ...adapter, available: true, runnable: true, notes: [], commandPath: process.execPath };
  const manager = new TaskManager();
  try {
    expect(() => manager.start(adapter, discovery, { prompt: "x", continueTaskId: "foreign" })).toThrow("owned");
    expect(() => manager.start(adapter, discovery, { prompt: "x", nativeSessionId: "foreign" })).toThrow("continueTaskId");
    expect(() => manager.start(adapter, discovery, { prompt: "x", persistSession: true, isolateCwd: true })).toThrow("persistent working directory");
    const first = manager.start(adapter, discovery, { prompt: "investigate", cwd: "/tmp", persistSession: true, nativeSubagents: "disabled" }).task;
    expect(() => manager.start(adapter, discovery, { prompt: "continue", continueTaskId: first.id })).toThrow("settled");
    expect((await manager.waitForTerminal(first.id))?.canContinue).toBe(true);
    expect(() => manager.start(adapter, discovery, { prompt: "continue", continueTaskId: first.id, cwd: "/" })).toThrow("same working directory");
    const next = manager.start(adapter, discovery, { prompt: "continue", continueTaskId: first.id }).task;
    expect(next.cwd).toBe("/tmp");
    expect(ids).toEqual([undefined, "owned"]);
    expect(controls).toEqual(["disabled", "disabled"]);
    expect(next.nativeSubagents).toBe("disabled");
    expect(manager.get(first.id)?.canContinue).toBe(false);
    expect(manager.get(first.id)?.continuationTaskId).toBe(next.id);
    expect(() => manager.start(adapter, discovery, { prompt: "overlap", continueTaskId: first.id })).toThrow("latest task");
    expect((await manager.waitForTerminal(next.id))?.canContinue).toBe(true);
  } finally { await manager.shutdown(); }
});

it("keeps a native session reference from an interrupted worker", async () => {
  const adapter: HarnessAdapter = {
    id: "interrupted-session", name: "Interrupted session", kind: "cli", commandCandidates: [], capabilities: [],
    supportsSessionContinuation: true,
    extractSessionId: stdout => stdout.includes("SESSION:partial") ? "partial" : undefined,
    buildCommand: (_path, input) => ({ command: process.execPath,
      args: ["-e", input.nativeSessionId
        ? "console.log('continued')"
        : "console.log('SESSION:partial'); console.log('checkpoint'); await Bun.sleep(2000)"] }),
  };
  const discovery: HarnessDiscovery = { ...adapter, available: true, runnable: true, notes: [], commandPath: process.execPath };
  const manager = new TaskManager();
  try {
    const first = manager.start(adapter, discovery, { prompt: "investigate", persistSession: true, timeoutMs: 100 }).task;
    const stopped = await manager.waitForTerminal(first.id);
    expect(stopped?.timedOut).toBe(true);
    expect(stopped?.stdout).toContain("checkpoint");
    expect(stopped?.canContinue).toBe(true);
    const followup = manager.start(adapter, discovery, { prompt: "continue", continueTaskId: first.id }).task;
    expect((await manager.waitForTerminal(followup.id))?.stdout).toContain("continued");
  } finally { await manager.shutdown(); }
});

it("persists session mappings across TaskManager restarts and prevents parent reuse", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ennodia-session-store-"));
  const storePath = join(dir, "sessions.jsonl");
  const receivedNotices: Array<{ systemNotice?: string; prompt: string; nativeSessionId?: string }> = [];
  const adapter: HarnessAdapter = {
    id: "durable-session", name: "Durable session", kind: "cli", commandCandidates: [], capabilities: [],
    supportsSessionContinuation: true,
    systemNotices: true,
    extractSessionId: stdout => stdout.includes("SESSION:durable") ? "durable-id" : undefined,
    buildCommand: (_path, input) => {
      receivedNotices.push({ systemNotice: input.systemNotice, prompt: input.prompt, nativeSessionId: input.nativeSessionId });
      return {
        command: process.execPath,
        cwd: input.cwd,
        args: ["-e", "console.log('SESSION:durable'); console.log('ok')"],
      };
    },
  };
  const discovery: HarnessDiscovery = { ...adapter, available: true, runnable: true, notes: [], commandPath: process.execPath };
  const firstManager = new TaskManager({ sessionStorePath: storePath });
  const secondManager = new TaskManager({ sessionStorePath: storePath });
  try {
    const first = firstManager.start(adapter, discovery, { prompt: "turn 1", cwd: dir, model: "m1", persistSession: true }).task;
    await firstManager.waitForTerminal(first.id);
    // Simulate restart using a separate TaskManager pointing to the same store.
    expect(secondManager.getContinuationSource(first.id)?.nativeSessionId).toBe("durable-id");
    const second = secondManager.start(adapter, discovery, { prompt: "turn 2", continueTaskId: first.id }).task;
    expect(second.model).toBe("m1");
    await secondManager.waitForTerminal(second.id);
    // Turn 1 uses systemNotice; resumed turn 2 sends fresh limits in the prompt block.
    expect(receivedNotices[0]?.systemNotice).toContain("Execution allowance:");
    expect(receivedNotices[1]?.systemNotice).toBeUndefined();
    expect(receivedNotices[1]?.prompt).toContain("Execution allowance:");
    expect(receivedNotices[1]?.nativeSessionId).toBe("durable-id");
    // Reusing the already-consumed parent turn is rejected on BOTH the original manager and a fresh manager.
    expect(() => firstManager.start(adapter, discovery, { prompt: "dup-orig", continueTaskId: first.id })).toThrow("latest task");
    const thirdManager = new TaskManager({ sessionStorePath: storePath });
    try {
      expect(() => thirdManager.start(adapter, discovery, { prompt: "dup", continueTaskId: first.id })).toThrow("latest task");
    } finally { await thirdManager.shutdown(); }
  } finally {
    await firstManager.shutdown();
    await secondManager.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rejects session persistence up front on unsupported harnesses in RunManager", async () => {
  const unsupported: HarnessAdapter = {
    id: "hermes-agent", name: "Hermes Agent", kind: "cli", commandCandidates: [], capabilities: [],
    buildCommand: () => ({ command: process.execPath, args: ["-e", "console.log('ok')"] }),
  };
  const discovery: HarnessDiscovery = { ...unsupported, available: true, runnable: true, notes: [], commandPath: process.execPath };
  const taskManager = new TaskManager();
  const compareManager = new CompareManager(taskManager, async () => ({ adapter: unsupported, discovery }));
  const runManager = new RunManager({
    taskManager,
    compareManager,
    discoverHarnesses: async () => [discovery],
    findHarnessAdapter: () => unsupported,
    planRoute: () => ({ category: "general", reasons: [], candidates: ["hermes-agent"], selected: "hermes-agent", parallelSuggested: false, compareSuggested: false }),
  });
  try {
    await expect(runManager.start({ prompt: "x", harnessId: "hermes-agent", persistSession: true, compare: false }))
      .rejects.toThrow("does not support session continuation");
    expect(runManager.listViews()).toHaveLength(0);
  } finally { await runManager.shutdown(); await taskManager.shutdown(); }
});
