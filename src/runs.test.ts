import { describe, expect, it } from "bun:test";
import { basename } from "node:path";
import { CompareManager, type CompareView } from "./compare";
import type { HarnessAdapter, HarnessDiscovery } from "./harnesses";
import { planRoute } from "./planner";
import { RunManager } from "./runs";
import { TaskManager } from "./tasks";

describe("RunManager", () => {
  it("bounded waiting leaves work alive and a later wait observes cancellation", async () => {
    const fixture = createFixture([slowDiscovery]);
    try {
      const run = await fixture.manager.start({prompt: "wait", harnessId: slowAdapter.id, compare: false});
      const waiting = await fixture.manager.waitForTerminal(run.id, 5, {includeEvents: false});
      expect(waiting?.status).toBe("executing");
      expect(waiting?.events).toEqual([]);
      const completion = fixture.manager.waitForTerminal(run.id, 1000);
      fixture.manager.cancel(run.id);
      expect((await completion)?.status).toBe("cancelled");
    } finally {
      await fixture.manager.shutdown();
      await fixture.taskManager.shutdown();
    }
  });

  it("waiting returns the completed worker answer", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);
    const run = await fixture.manager.start({prompt: "evidence", harnessId: "agent-a", compare: false});
    const result = await fixture.manager.waitForTerminal(run.id, 1000, {includeEvents: false});
    expect(result?.status).toBe("succeeded");
    expect(result?.finalAnswer?.split("\n\n<ennodia-execution-notice>")[0]).toBe("agent-a:evidence");
    expect(result?.events).toEqual([]);
  });

  it("auto mode starts the three top-ranked agents and compares their answers", async () => {
    const fixture = createFixture(["agent-a", "agent-b", "agent-c", "agent-d"].map((id) => echoDiscovery(id, id)));
    try {
      const auto = await fixture.manager.start({ prompt: "What does this function return?", timeoutMs: 5_000 });
      expect(auto.mode).toBe("auto");
      expect(auto.selectedHarnessIds).toEqual(["agent-a", "agent-b", "agent-c"]);
      const result = await waitForRun(fixture.manager, auto.id);
      expect(result.status).toBe("succeeded");
      expect(result.taskIds).toHaveLength(3);
      expect(result.compareId).toBeDefined();

      const single = await fixture.manager.start({ prompt: "What does this function return?", mode: "single", timeoutMs: 5_000 });
      expect(single.selectedHarnessIds).toEqual(["agent-a"]);
      const all = await fixture.manager.start({ prompt: "What does this function return?", mode: "parallel", compare: false, timeoutMs: 5_000 });
      expect(all.selectedHarnessIds).toHaveLength(4);
      await waitForRun(fixture.manager, single.id);
      await waitForRun(fixture.manager, all.id);
    } finally {
      await fixture.manager.shutdown();
      await fixture.taskManager.shutdown();
    }
  });

  it("routes on the caller's prompt, while the worker still receives the pragmatic contract", async () => {
    const routed: string[] = [];
    const taskManager = new TaskManager();
    const manager = new RunManager({
      taskManager,
      compareManager: new CompareManager(taskManager, async () => ({ adapter: compareAdapter, discovery: compareDiscovery })),
      discoverHarnesses: async () => [echoDiscovery("agent-a", "Agent A")],
      findHarnessAdapter: () => echoAdapter("agent-a", "Agent A"),
      planRoute: (prompt, harnesses, options) => {
        routed.push(prompt);
        return planRoute(prompt, harnesses, options);
      },
    });
    try {
      const started = await manager.start({
        prompt: "Summarize the latest research.",
        harnessId: "agent-a",
        compare: false,
        timeoutMs: 5_000,
        pragmatic: { recipe: "investigate", acceptanceCriteria: "Cite every test file you read." },
      });
      expect(routed).toEqual(["Summarize the latest research."]);
      const result = await waitForRun(manager, started.id);
      expect(result.finalAnswer).toContain("<ennodia-pragmatic-worker-contract>");
    } finally {
      await manager.shutdown();
      await taskManager.shutdown();
    }
  });

  it("runs one task and returns its output without Compare", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);

    const started = await fixture.manager.start({
      prompt: "hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.taskIds).toHaveLength(1);
    expect(result.compareId).toBeUndefined();
    expect(result.finalAnswer?.split("\n\n<ennodia-execution-notice>")[0]).toBe("agent-a:hello");
    expect(result.events.map((event) => event.type)).toContain("task-succeeded");
  });

  it("marks harnessOverridden true only when harnessId is explicitly forced", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);

    const forced = await fixture.manager.start({
      prompt: "hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    await waitForRun(fixture.manager, forced.id);
    expect(fixture.manager.get(forced.id)?.harnessOverridden).toBe(true);

    const planned = await fixture.manager.start({
      prompt: "hello",
      mode: "single",
      compare: false,
      timeoutMs: 5_000,
    });
    await waitForRun(fixture.manager, planned.id);
    expect(fixture.manager.get(planned.id)?.harnessOverridden).toBe(false);
  });

  it("prefers a task's clean finalMessage over its raw stdout for the run's answer", async () => {
    const taskManager = new TaskManager();
    const compareManager = new CompareManager(taskManager, async () => ({
      adapter: compareAdapter,
      discovery: compareDiscovery,
    }));
    const manager = new RunManager({
      taskManager,
      compareManager,
      discoverHarnesses: async () => [echoDiscovery("agent-a", "Agent A")],
      findHarnessAdapter: (id) => id === "agent-a" ? finalMessageEchoAdapter : undefined,
      planRoute,
    });

    const started = await manager.start({
      prompt: "hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.finalAnswer).toBe("clean answer");
  });

  it("keeps a worker's stderr logs out of the answer and uses stderr only when stdout is empty", async () => {
    const scripted = (script: string): HarnessAdapter => ({
      ...echoAdapter("agent-a", "Agent A"),
      buildCommand: (commandPath) => ({ command: commandPath, args: ["-c", script] }),
    });
    for (const [script, expected] of [
      ["printf 'the answer\\n'; printf '| Read src/a.ts\\n| Grep TODO\\n' >&2", "the answer"],
      ["printf 'only on stderr\\n' >&2", "only on stderr"],
    ] as const) {
      const taskManager = new TaskManager();
      const manager = new RunManager({
        taskManager,
        compareManager: new CompareManager(taskManager, async () => ({ adapter: compareAdapter, discovery: compareDiscovery })),
        discoverHarnesses: async () => [echoDiscovery("agent-a", "Agent A")],
        findHarnessAdapter: () => scripted(script),
        planRoute,
      });
      const started = await manager.start({ prompt: "hello", harnessId: "agent-a", compare: false, timeoutMs: 5_000 });
      const result = await waitForRun(manager, started.id);

      expect(result.status).toBe("succeeded");
      expect(result.finalAnswer).toBe(expected);
      await manager.shutdown();
      await taskManager.shutdown();
    }
  });

  it("bounds run events and final answers at zero and tiny limits", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);

    const started = await fixture.manager.start({
      prompt: "hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    await waitForRun(fixture.manager, started.id);

    expect(fixture.manager.get(started.id, { maxEvents: 0 })?.events).toEqual([]);
    expect(fixture.manager.get(started.id, { maxAnswerChars: 0 })?.finalAnswer)
      .toBe("");
    expect(fixture.manager.get(started.id, { maxAnswerChars: 1 })?.finalAnswer)
      .toHaveLength(1);
    expect(fixture.manager.get(started.id, { maxAnswerChars: 2 })?.finalAnswer)
      .toHaveLength(2);
    expect(fixture.manager.get(started.id, { maxAnswerChars: 3 })?.finalAnswer)
      .toHaveLength(3);
  });

  it("retains parallel task evidence through Compare even above the history cap", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      echoDiscovery("agent-b", "Agent B"),
    ], { maxTasks: 1 });

    const started = await fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.taskIds).toHaveLength(2);
    expect(typeof result.compareId).toBe("string");
    expect(result.finalAnswer).toContain("Final answer from synthesizer");
    expect(result.events.map((event) => event.type)).toContain("compare-started");
    expect(result.events.map((event) => event.type)).toContain("compare-succeeded");
  });

  it("prefers the Result Advisor answer over the deprecated synthesis view", async () => {
    const taskManager = new TaskManager();
    const compareView: CompareView = {
      id: "compare-result-advisor",
      status: "succeeded",
      promptPreview: "Compare several code approaches.",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      elapsedMs: 1,
      candidateCount: 2,
      candidates: [],
      remainingMs: 0,
      etaConfidence: "complete",
      analysisAvailable: true,
      advisor: {
        answer: "Preferred Advisor answer.",
        basis: "judge-analysis",
        confidence: "high",
        openQuestions: [],
        keepInMind: [],
        taskId: "advisor-task",
      },
      synthesis: {
        text: "Deprecated synthesis answer.",
        taskId: "advisor-task",
      },
      events: [],
    };
    const compareManager = {
      start: async () => compareView,
      waitForTerminal: async () => compareView,
      get: () => compareView,
      cancel: () => compareView,
    } as unknown as CompareManager;
    const adapters = new Map([
      ["agent-a", echoAdapter("agent-a", "Agent A")],
      ["agent-b", echoAdapter("agent-b", "Agent B")],
    ]);
    const manager = new RunManager({
      taskManager,
      compareManager,
      discoverHarnesses: async () => [
        echoDiscovery("agent-a", "Agent A"),
        echoDiscovery("agent-b", "Agent B"),
      ],
      findHarnessAdapter: (id) => adapters.get(id),
      planRoute,
    });

    const started = await manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.finalAnswer).toBe("Preferred Advisor answer.");
    expect(result.keepInMind).toBeUndefined();
  });

  it("returns a candidate the Result Advisor chose, unchanged, after its reason", async () => {
   for (const seenInPart of [false, true]) {
    const taskManager = new TaskManager();
    let view: CompareView | undefined;
    const compareManager = {
      // The stub chooses the second task and lists both as candidates.
      start: async (input: { taskIds: string[] }) => {
        const candidates = input.taskIds.map((taskId, index) => ({
          id: `task:${taskId}`,
          label: index === 0 ? "Agent A" : "Agent B",
          content: taskManager.get(taskId, { includeOutput: true })?.stdout.trim() ?? "",
        }));
        view = {
          id: "compare-chosen",
          status: "succeeded",
          promptPreview: "Return the complete file.",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          endedAt: new Date().toISOString(),
          elapsedMs: 1,
          candidateCount: candidates.length,
          candidates,
          remainingMs: 0,
          etaConfidence: "complete",
          analysisAvailable: true,
          advisor: {
            answer: "Agent B's file is complete.",
            basis: "judge-analysis",
            confidence: "high",
            openQuestions: [],
            keepInMind: [{
              note: "Agent B's file still needs an integration check.",
              whyItMatters: "A complete file can affect callers outside the reviewed slice.",
              evidence: "The candidates returned file text without integration-test results.",
              sourceIds: [candidates[1]!.id],
              status: "unverified",
            }],
            chosenSourceId: candidates[1]!.id,
            ...(seenInPart ? { chosenSourceSeenInPart: true } : {}),
            taskId: "advisor-task",
          },
          events: [],
        };
        return view;
      },
      waitForTerminal: async () => view,
      get: () => view,
      cancel: () => view,
    } as unknown as CompareManager;
    const adapters = new Map([
      ["agent-a", echoAdapter("agent-a", "Agent A")],
      ["agent-b", echoAdapter("agent-b", "Agent B")],
    ]);
    const manager = new RunManager({
      taskManager,
      compareManager,
      discoverHarnesses: async () => [
        echoDiscovery("agent-a", "Agent A"),
        echoDiscovery("agent-b", "Agent B"),
      ],
      findHarnessAdapter: (id) => adapters.get(id),
      planRoute,
    });

    const started = await manager.start({
      prompt: "Return the complete file.",
      mode: "parallel",
      compare: true,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(manager, started.id);

    expect(result.status).toBe("succeeded");
    const chosen = view!.candidates[1]!.content;
    expect(chosen.length).toBeGreaterThan(0);
    const intro = seenInPart
      ? "Chosen answer from Agent B, unchanged. The Result Advisor read only part of it, because it was long:"
      : "Chosen answer from Agent B, unchanged:";
    expect(result.finalAnswer).toBe(`Agent B's file is complete.\n\n${intro}\n\n${chosen}`);
    expect(result.keepInMind).toEqual(view!.advisor!.keepInMind);
    expect(manager.get(started.id, { maxAnswerChars: 0 })?.keepInMind)
      .toEqual(result.keepInMind);
   }
  });

  it("skips Compare when maxOutputChars is 0 and returns each worker's output", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A"), echoDiscovery("agent-b", "Agent B")]);

    await expect(fixture.manager.start({ prompt: "Compare these.", mode: "parallel", compare: true, maxOutputChars: 0 }))
      .rejects.toThrow("maxOutputChars 0 passes none to Compare");
    expect(fixture.taskManager.list()).toHaveLength(0);

    const started = await fixture.manager.start({ prompt: "Compare these.", mode: "parallel", maxOutputChars: 0, timeoutMs: 5_000 });
    expect(started.budget.estimate.comparePlanned).toBe(false);
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.compareId).toBeUndefined();
    expect(result.finalAnswer).toContain("## Agent A");
    expect(result.finalAnswer).toContain("## Agent B");
    expect(result.events.find((event) => event.type === "compare-skipped")?.message).toContain("maxOutputChars is 0");
  });

  it("runs the Judge and Advisor in a temporary directory, not the workers' cwd", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A"), echoDiscovery("agent-b", "Agent B")]);
    const started = await fixture.manager.start({
      prompt: "Compare these.", mode: "parallel", compare: true, cwd: process.cwd(), timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);
    const compare = fixture.compareManager.get(result.compareId ?? "");
    const judgeCwd = fixture.taskManager.get(compare?.judgeTaskId ?? "")?.cwd ?? "";

    expect(result.status).toBe("succeeded");
    expect(basename(judgeCwd)).toStartWith("ennodia-compare-");
    expect(judgeCwd).not.toBe(process.cwd());
  });

  it("reports why Compare failed", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A"), echoDiscovery("agent-b", "Agent B")], {
      compareAdapter: {
        ...compareAdapter,
        buildCommand: (commandPath, input) => ({
          command: commandPath,
          args: ["-c", "if printf '%s' \"$1\" | grep -q ENNODIA_COMPARE_JUDGE; then printf '{}'; else exit 3; fi", "compare-agent", input.prompt],
        }),
      },
    });
    const started = await fixture.manager.start({ prompt: "Compare these.", mode: "parallel", compare: true, timeoutMs: 5_000 });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("failed");
    expect(result.error).toContain("Compare ended with status failed: Result Advisor task ended with status failed.");
    expect(result.error).toContain("worker outputs are still available");
  });

  it("rejects conflicting Result Advisor aliases before starting child tasks", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      echoDiscovery("agent-b", "Agent B"),
    ]);

    await expect(fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      advisorHarnessId: "codex",
      synthesizerHarnessId: "claude-code",
    })).rejects.toThrow(
      "Conflicting Run fields: advisorHarnessId and deprecated synthesizerHarnessId.",
    );
    await expect(fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      advisorModel: "new-model",
      synthesizerModel: "old-model",
    })).rejects.toThrow(
      "Conflicting Run fields: advisorModel and deprecated synthesizerModel.",
    );

    expect(fixture.taskManager.list()).toHaveLength(0);
  });

  it("accepts matching Result Advisor aliases", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      echoDiscovery("agent-b", "Agent B"),
    ]);

    const started = await fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      advisorHarnessId: "compare-agent",
      synthesizerHarnessId: "compare-agent",
      advisorModel: "same-model",
      synthesizerModel: "same-model",
      timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.finalAnswer).toContain("Final answer from synthesizer");
  });

  it("includes run budget estimates and budget-checked events", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);

    const started = await fixture.manager.start({
      prompt: "hello budget",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
      budget: {
        maxEstimatedInputTokens: 1_000,
        maxChildTasks: 1,
      },
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.budget.exceeded).toBe(false);
    expect(result.budget.estimate.selectedHarnessIds).toEqual(["agent-a"]);
    expect(result.budget.estimate.estimatedTotalInputTokens).toBeGreaterThan(0);
    expect(result.events.some((event) => event.type === "budget-checked")).toBe(true);
  });

  it("evicts old terminal runs after the configured history cap", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")], {
      maxRuns: 1,
    });

    const first = await fixture.manager.start({
      prompt: "first",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    await waitForRun(fixture.manager, first.id);

    const second = await fixture.manager.start({
      prompt: "second",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
    });
    await waitForRun(fixture.manager, second.id);

    expect(fixture.manager.get(first.id)).toBeUndefined();
    expect(fixture.manager.get(second.id)?.status).toBe("succeeded");
  });

  it("fails before starting tasks when budget limits are exceeded", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      echoDiscovery("agent-b", "Agent B"),
    ]);

    await expect(fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      timeoutMs: 5_000,
      budget: {
        maxChildTasks: 1,
      },
    })).rejects.toThrow("Budget limit exceeded");

    expect(fixture.taskManager.list()).toHaveLength(0);
  });

  it("compares surviving outputs when one parallel task fails", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      failingDiscovery,
      echoDiscovery("agent-b", "Agent B"),
    ]);

    const started = await fixture.manager.start({
      prompt: "Compare several implementation options.",
      mode: "parallel",
      compare: true,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.taskIds).toHaveLength(3);
    expect(typeof result.compareId).toBe("string");
    expect(result.finalAnswer).toContain("Final answer from synthesizer");
    expect(result.events.map((event) => event.type)).toContain("task-failed");
    expect(result.failedTaskDiagnosis?.summary).toContain("Failing Agent failed");
    expect(result.failedTaskDiagnosis?.likelyCause).toBe(
      "Provider command error or bad configuration.",
    );
  });

  it("fails visibly when no task succeeds", async () => {
    const fixture = createFixture([failingDiscovery]);

    const started = await fixture.manager.start({
      prompt: "This should fail.",
      harnessId: "failing-agent",
      compare: false,
      timeoutMs: 5_000,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("failed");
    expect(result.compareId).toBeUndefined();
    expect(result.error).toBe("All child tasks failed or were cancelled.");
    expect(result.diagnosis?.summary).toContain("Failing Agent failed");
    expect(result.diagnosis?.suggestions).toContain(
      "Inspect stderr and task events with ennodia_get_task.",
    );
    expect(result.events.map((event) => event.type)).toContain("failed");
  });

  it("diagnoses all-timeout run failures", async () => {
    const fixture = createFixture([slowDiscovery]);

    const started = await fixture.manager.start({
      prompt: "This should time out.",
      harnessId: "slow-agent",
      compare: false,
      timeoutMs: 30,
    });
    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("failed");
    expect(result.diagnosis?.summary).toContain("Slow Agent timed out");
    expect(result.diagnosis?.suggestions).toContain(
      "Review captured findings and partial changes before retrying. Check the assigned scope, deadline, tool access, and permissions; continue useful work with an adequate budget instead of repeating the investigation.",
    );
  });

  it("keeps user-cancelled runs free of failure diagnosis", async () => {
    const fixture = createFixture([slowDiscovery]);

    const started = await fixture.manager.start({
      prompt: "Wait here.",
      harnessId: "slow-agent",
      timeoutMs: 10_000,
    });
    fixture.manager.cancel(started.id);
    await waitForTask(fixture.taskManager, started.taskIds[0]);
    const result = fixture.manager.get(started.id);

    expect(result?.status).toBe("cancelled");
    expect(result?.diagnosis).toBeUndefined();
    expect(result?.failedTaskDiagnosis).toBeUndefined();
  });

  it("emits events incrementally as parallel tasks complete", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      slowDiscovery,
    ]);

    const started = await fixture.manager.start({
      prompt: "Wait here.",
      mode: "parallel",
      compare: false,
      timeoutMs: 10_000,
    });

    let fastTaskDone = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const run = fixture.manager.get(started.id);
      const hasFastTaskEvent = run?.events.some(
        (e) => e.type === "task-succeeded" && e.harnessId === "agent-a"
      );

      if (hasFastTaskEvent) {
        expect(run?.status).toBe("executing");
        fastTaskDone = true;
        break;
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(fastTaskDone).toBe(true);

    fixture.manager.cancel(started.id);
  });

  it("cancels active child tasks", async () => {
    const fixture = createFixture([slowDiscovery]);

    const started = await fixture.manager.start({
      prompt: "Wait here.",
      harnessId: "slow-agent",
      timeoutMs: 10_000,
    });
    const cancelling = fixture.manager.cancel(started.id);
    const task = await waitForTask(fixture.taskManager, started.taskIds[0]);
    const result = fixture.manager.get(started.id);

    expect(cancelling.status).toBe("cancelled");
    expect(result?.status).toBe("cancelled");
    expect(task.status).toBe("cancelled");
    expect(task.cancelRequested).toBe(true);
  });

  it("cancels an active Compare without polling", async () => {
    const fixture = createFixture([
      echoDiscovery("agent-a", "Agent A"),
      echoDiscovery("agent-b", "Agent B"),
    ], {
      compareAdapter: slowAdapter,
      compareDiscovery: slowDiscovery,
    });

    const started = await fixture.manager.start({
      prompt: "Compare several code approaches.",
      mode: "parallel",
      compare: true,
      timeoutMs: 10_000,
    });
    const comparing = await waitForRunCompare(fixture.manager, started.id);

    expect(comparing.status).toBe("comparing");
    expect(comparing.compareId).toBeDefined();

    const cancelled = fixture.manager.cancel(started.id);
    const compare = comparing.compareId
      ? await fixture.compareManager.waitForTerminal(comparing.compareId, 1_000)
      : undefined;

    expect(cancelled.status).toBe("cancelled");
    expect(compare?.status).toBe("cancelled");
  });

  it("propagates skills to run tracing and child tasks", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);
    const skills = [
      {
        id: "test-skill-r",
        name: "test-skill-r",
        version: "1.0.0",
        description: "Verify run behavior",
        instructions: "Run guidelines instructions.",
        hash: "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        source: "project" as const,
        path: "/tmp/test-skill-r.md",
        harnessIds: ["agent-a"],
        installations: [],
        native: true,
      },
    ];

    const started = await fixture.manager.start({
      prompt: "run hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
      skills,
    });

    const result = await waitForRun(fixture.manager, started.id);

    expect(result.status).toBe("succeeded");
    expect(result.appliedSkills).toBeDefined();
    expect(result.appliedSkills).toHaveLength(1);
    expect(result.appliedSkills?.[0].id).toBe("test-skill-r");
    expect(result.appliedSkills?.[0].name).toBe("test-skill-r");
    expect(result.appliedSkills?.[0].version).toBe("1.0.0");
    expect(result.appliedSkills?.[0].hash).toBe("abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd");
    expect(result.appliedSkills?.[0].source).toBe("project");
    expect(result.appliedSkills?.[0].harnessIds).toContain("agent-a");
    expect(result.appliedSkills?.[0].native).toBe(true);
    expect(result.events.some((event) =>
      event.type === "skills-applied" && event.skillIds?.includes("test-skill-r")
    )).toBe(true);

    expect(result.finalAnswer).toContain("Use the installed Agent Skills named: test-skill-r.");
    expect(result.finalAnswer).not.toContain("Run guidelines instructions.");
    expect(result.finalAnswer).toContain("run hello");
  });

  it("rejects requested skills that are not installed for the selected harness", async () => {
    const fixture = createFixture([echoDiscovery("agent-a", "Agent A")]);
    const skills = [
      {
        id: "other-skill",
        name: "other-skill",
        version: "1.0.0",
        description: "Not installed for agent-a",
        instructions: "Other harness only.",
        hash: "abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd",
        source: "project" as const,
        path: "/tmp/other-skill.md",
        harnessIds: ["agent-b"],
        installations: [],
        native: true,
      },
    ];

    await expect(fixture.manager.start({
      prompt: "run hello",
      harnessId: "agent-a",
      compare: false,
      timeoutMs: 5_000,
      skills,
    })).rejects.toThrow("Skill is not installed for agent-a: other-skill");
  });
});

function createFixture(discoveries: HarnessDiscovery[], options: {
  maxRuns?: number;
  maxTasks?: number;
  compareAdapter?: HarnessAdapter;
  compareDiscovery?: HarnessDiscovery;
} = {}): {
  manager: RunManager;
  taskManager: TaskManager;
  compareManager: CompareManager;
} {
  const taskManager = new TaskManager({ maxTasks: options.maxTasks });
  const adapters = new Map<string, HarnessAdapter>(
    [
      echoAdapter("agent-a", "Agent A"),
      echoAdapter("agent-b", "Agent B"),
      echoAdapter("agent-c", "Agent C"),
      echoAdapter("agent-d", "Agent D"),
      failingAdapter,
      slowAdapter,
    ].map((adapter) => [adapter.id, adapter]),
  );
  const compareManager = new CompareManager(taskManager, async () => ({
    adapter: options.compareAdapter ?? compareAdapter,
    discovery: options.compareDiscovery ?? compareDiscovery,
  }));
  const manager = new RunManager({
    taskManager,
    compareManager,
    discoverHarnesses: async () => discoveries,
    findHarnessAdapter: (id) => adapters.get(id),
    planRoute,
  }, options);

  return { manager, taskManager, compareManager };
}

function echoAdapter(id: string, name: string): HarnessAdapter {
  return {
    id,
    name,
    kind: "cli",
    commandCandidates: ["sh"],
    capabilities: ["run-test"],
    buildCommand: (commandPath, input) => ({
      command: commandPath,
      args: [
        "-c",
        "printf '%s:%s\\n' \"$1\" \"$2\"",
        id,
        id,
        input.prompt,
      ],
    }),
  };
}

const finalMessageEchoAdapter: HarnessAdapter = {
  id: "agent-a",
  name: "Agent A",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["run-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      'printf "noisy transcript\\n"; [ -n "$1" ] && printf "%s" "clean answer" > "$1"',
      "agent-a",
      input.finalMessagePath ?? "",
    ],
  }),
};

function echoDiscovery(id: string, name: string): HarnessDiscovery {
  return {
    id,
    name,
    kind: "cli",
    available: true,
    runnable: true,
    commandPath: "/bin/sh",
    capabilities: ["run-test"],
    notes: [],
  };
}

const failingAdapter: HarnessAdapter = {
  id: "failing-agent",
  name: "Failing Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["run-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-c", "printf 'failed\\n' >&2; exit 7"],
  }),
};

const failingDiscovery: HarnessDiscovery = {
  id: failingAdapter.id,
  name: failingAdapter.name,
  kind: failingAdapter.kind,
  available: true,
  runnable: true,
  commandPath: "/bin/sh",
  capabilities: failingAdapter.capabilities,
  notes: [],
};

const slowAdapter: HarnessAdapter = {
  id: "slow-agent",
  name: "Slow Agent",
  kind: "cli",
  commandCandidates: [process.execPath],
  capabilities: ["run-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-e", "setTimeout(() => {}, 10_000);"],
  }),
};

const slowDiscovery: HarnessDiscovery = {
  id: slowAdapter.id,
  name: slowAdapter.name,
  kind: slowAdapter.kind,
  available: true,
  runnable: true,
  commandPath: process.execPath,
  capabilities: slowAdapter.capabilities,
  notes: [],
};

const compareAdapter: HarnessAdapter = {
  id: "compare-agent",
  name: "Compare Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["compare-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      [
        "if printf '%s' \"$1\" | grep -q ENNODIA_COMPARE_JUDGE; then",
        "  printf '%s\\n' '{\"consensus\":[\"Use the successful outputs.\"],\"contradictions\":[],\"partial_coverage\":[],\"unique_insights\":[],\"blind_spots\":[],\"risks\":[],\"confidence\":\"high\"}'",
        "else",
        "  printf '%s\\n' 'Final answer from synthesizer.'",
        "fi",
      ].join("\n"),
      "compare-agent",
      input.prompt,
    ],
  }),
};

const compareDiscovery: HarnessDiscovery = {
  id: compareAdapter.id,
  name: compareAdapter.name,
  kind: compareAdapter.kind,
  available: true,
  runnable: true,
  commandPath: "/bin/sh",
  capabilities: compareAdapter.capabilities,
  notes: [],
};

async function waitForRun(
  manager: RunManager,
  runId: string,
): Promise<NonNullable<ReturnType<RunManager["get"]>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = manager.get(runId);
    if (
      run &&
      run.status !== "executing" &&
      run.status !== "comparing"
    ) {
      return run;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`Timed out waiting for run ${runId}`);
}

async function waitForRunCompare(
  manager: RunManager,
  runId: string,
): Promise<NonNullable<ReturnType<RunManager["get"]>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = manager.get(runId);
    if (run?.status === "comparing" && run.compareId) {
      return run;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`Timed out waiting for run compare ${runId}`);
}

async function waitForTask(
  manager: TaskManager,
  taskId: string,
): Promise<NonNullable<ReturnType<TaskManager["get"]>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const task = manager.get(taskId);
    if (task && task.status !== "running") {
      return task;
    }

    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error(`Timed out waiting for task ${taskId}`);
}
