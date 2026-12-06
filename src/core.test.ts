import { describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnnodiaCore } from "./core";
import type { HarnessAdapter, HarnessDiscovery } from "./harnesses";
import { FileHistorySink } from "./history";
import type { RoutePlan } from "./planner";

describe("EnnodiaCore", () => {
  it("rejects patch answers truncated in final files or captured streams", async () => {
    for (const finalFile of [false, true]) {
      const adapter: HarnessAdapter = {
        ...coreAdapter,
        buildCommand: (_path, input) => ({
          command: process.execPath,
          args: ["-e", finalFile
            ? "await Bun.write(process.argv[1], 'x'.repeat(200001))"
            : "process.stdout.write('x'.repeat(200001))", input.finalMessagePath ?? ""],
        }),
      };
      const core = new EnnodiaCore({
        discoverHarnesses: async () => [coreDiscovery],
        findHarnessAdapter: () => adapter,
        planRoute: () => coreRoutePlan,
      });
      try {
        const run = await core.startRun({
          prompt: "Propose a patch", harnessId: adapter.id, model: "fixture-model",
          pragmatic: { recipe: "patch", acceptanceCriteria: "Complete diff" },
        });
        const result = await waitForRun(core, run.id);
        expect(result.status).toBe("failed");
        expect(result.error).toContain("Patch output was truncated");
        expect(result.finalAnswer).toBeUndefined();
        expect(core.getTask(result.taskIds[0]!)?.outputTruncated).toBe(true);
      } finally {
        await core.shutdown();
      }
    }
  });

  it("uses the same Pragmatic contract for budget preflight and one-worker execution", async () => {
    let capturedModel: string | undefined;
    const adapter: HarnessAdapter = {
      ...coreAdapter,
      buildCommand: (path, input) => {
        capturedModel = input.model;
        return coreAdapter.buildCommand!(path, input);
      },
    };
    const core = new EnnodiaCore({
      discoverHarnesses: async () => [coreDiscovery],
      findHarnessAdapter: (id) => id === adapter.id ? adapter : undefined,
      planRoute: () => ({ ...coreRoutePlan, parallelSuggested: true, compareSuggested: true }),
    });
    const input = {
      prompt: "Inspect the log",
      harnessId: "core-agent",
      model: "fixture-small",
      pragmatic: { recipe: "investigate" as const, acceptanceCriteria: "Cite the exact error" },
      mode: "single" as const,
      compare: false as const,
    };
    try {
      const estimated = await core.estimateRun(input);
      const plain = await core.estimateRun({ prompt: input.prompt, harnessId: input.harnessId, compare: false });
      expect(estimated.budget.estimate.estimatedTotalInputTokens).toBeGreaterThan(plain.budget.estimate.estimatedTotalInputTokens);
      await expect(core.startRun({ ...input, budget: { maxEstimatedInputTokens: plain.budget.estimate.estimatedTotalInputTokens } })).rejects.toThrow("Budget limit exceeded");
      expect(core.listTasks()).toHaveLength(0);
      const started = await core.startRun(input);
      expect(started.budget).toEqual(estimated.budget);
      const result = await waitForRun(core, started.id);
      expect(result.status).toBe("succeeded");
      expect(result.mode).toBe("single");
      expect(result.compareMode).toBe(false);
      expect(result.compareId).toBeUndefined();
      expect(result.model).toBe("fixture-small");
      expect(capturedModel).toBe("fixture-small");
      expect(result.pragmatic).toEqual(input.pragmatic);
      expect(result.finalAnswer).toContain("Cite the exact error");
      expect(result.finalAnswer?.match(/<ennodia-pragmatic-worker-contract>/g)).toHaveLength(1);
      expect(core.listTasks()).toHaveLength(1);
      expect(core.listTasks()[0]?.usage).toBeUndefined();
    } finally {
      await core.shutdown();
    }
  });

  it("propagates worker reasoning effort and keeps it in run and task receipts", async () => {
    const core = createCodexFixtureCore();

    try {
      const raw = await core.startTasks({
        prompt: "Inspect the log",
        harnessId: "codex",
        model: "gpt-5.6-luna",
        reasoningEffort: "low",
        timeoutMs: 5_000,
      });
      const rawTask = await core.taskManager.waitForTerminal(raw.tasks[0]!.id, 10_000);
      expect(rawTask?.model).toBe("gpt-5.6-luna");
      expect(rawTask?.reasoningEffort).toBe("low");

      const started = await core.startRun({
        prompt: "Inspect the log",
        harnessId: "codex",
        model: "gpt-5.6-luna",
        reasoningEffort: "max",
        compare: false,
        timeoutMs: 5_000,
      });
      const result = await core.waitForRun(started.id, 10_000);

      expect(result?.status).toBe("succeeded");
      expect(result?.model).toBe("gpt-5.6-luna");
      expect(result?.reasoningEffort).toBe("max");
      const task = result?.taskIds[0] ? core.getTask(result.taskIds[0]) : undefined;
      expect(task?.model).toBe("gpt-5.6-luna");
      expect(task?.reasoningEffort).toBe("max");
    } finally {
      await core.shutdown();
    }
  });

  it("keeps manager state isolated per core instance", async () => {
    const first = createFixtureCore();
    const second = createFixtureCore();

    const started = await first.startRun({
      prompt: "hello core",
      harnessId: "core-agent",
      compare: false,
      timeoutMs: 5_000,
    });
    const finished = await waitForRun(first, started.id);

    expect(finished.status).toBe("succeeded");
    expect(finished.finalAnswer?.split("\n\n<ennodia-execution-notice>")[0]).toBe("core:hello core");
    expect(first.listTasks()).toHaveLength(1);
    expect(second.listTasks()).toHaveLength(0);

    await first.shutdown();
    await second.shutdown();
  });

  it("resolves runnable harnesses through the core adapter registry", async () => {
    const core = createFixtureCore();

    const resolved = await core.resolveRunnableHarness("core-agent");

    expect(resolved.adapter.id).toBe("core-agent");
    expect(resolved.discovery.runnable).toBe(true);

    await core.shutdown();
  });

  it("waits for a run to reach a terminal state", async () => {
    const core = createFixtureCore();

    const started = await core.startRun({
      prompt: "wait for me",
      compare: false,
      timeoutMs: 5_000,
    });
    const finished = await core.waitForRun(started.id, 10_000);

    expect(finished?.status).toBe("succeeded");
    expect(finished?.finalAnswer?.split("\n\n<ennodia-execution-notice>")[0]).toBe("core:wait for me");

    await core.shutdown();
  });

  it("estimates a run without starting child processes", async () => {
    const core = createFixtureCore();

    const estimate = await core.estimateRun({ prompt: "estimate me" });

    expect(estimate.selectedHarnessIds).toEqual(["core-agent"]);
    expect(estimate.budget.exceeded).toBe(false);
    expect(estimate.budget.estimate.estimatedTotalInputTokens).toBeGreaterThan(0);
    expect(core.listTasks()).toHaveLength(0);

    await core.shutdown();
  });

  it("routes run estimates on the caller's prompt, not on the pragmatic contract", async () => {
    const routed: string[] = [];
    const core = new EnnodiaCore({
      discoverHarnesses: async () => [coreDiscovery],
      findHarnessAdapter: (id) => id === coreAdapter.id ? coreAdapter : undefined,
      planRoute: (prompt) => {
        routed.push(prompt);
        return coreRoutePlan;
      },
    });
    const pragmatic = { recipe: "investigate" as const, acceptanceCriteria: "Cite every test file you read." };
    const withContract = await core.estimateRun({ prompt: "Summarize the latest research.", pragmatic });
    const without = await core.estimateRun({ prompt: "Summarize the latest research." });
    expect(routed).toEqual(["Summarize the latest research.", "Summarize the latest research."]);
    // The estimate still counts the contract that the worker receives.
    expect(withContract.budget.estimate.estimatedTotalInputTokens).toBeGreaterThan(without.budget.estimate.estimatedTotalInputTokens);
    await core.shutdown();
  });

  it("plans no Compare in run estimates when maxOutputChars is 0, as ennodia_run does", async () => {
    const second: HarnessAdapter = { ...coreAdapter, id: "core-second" };
    const core = new EnnodiaCore({
      discoverHarnesses: async () => [coreDiscovery, { ...coreDiscovery, id: second.id }],
      findHarnessAdapter: (id) => id === coreAdapter.id ? coreAdapter : id === second.id ? second : undefined,
      planRoute: () => ({ ...coreRoutePlan, candidates: [coreAdapter.id, second.id], parallelSuggested: true, compareSuggested: true }),
    });
    const planned = await core.estimateRun({ prompt: "Compare the answers." });
    const skipped = await core.estimateRun({ prompt: "Compare the answers.", maxOutputChars: 0 });

    expect(planned.selectedHarnessIds).toEqual([coreAdapter.id, second.id]);
    expect(planned.budget.estimate.comparePlanned).toBe(true);
    expect(skipped.budget.estimate.comparePlanned).toBe(false);
    expect(skipped.budget.estimate.estimatedCompareInputTokens).toBe(0);
    await expect(core.estimateRun({ prompt: "Compare the answers.", compare: true, maxOutputChars: 0 }))
      .rejects.toThrow("maxOutputChars 0 passes none to Compare");
    await core.shutdown();
  });

  it("rejects unknown harnesses in run estimates", async () => {
    const core = createFixtureCore();

    await expect(
      core.estimateRun({ prompt: "estimate me", harnessId: "missing-harness" }),
    ).rejects.toThrow("Unknown harness: missing-harness");

    await core.shutdown();
  });

  it("uses injected adapter media guidance for every budget preflight before starting workers", async () => {
    let commandBuilds = 0;
    const adapter: HarnessAdapter = {
      ...coreAdapter,
      inputGuidance: [
        "Inspect the original audio with native tools and report the exact range and audible evidence. ".repeat(200),
      ],
      buildCommand: (commandPath, input) => {
        commandBuilds += 1;
        return coreAdapter.buildCommand!(commandPath, input);
      },
    };
    const core = new EnnodiaCore({
      discoverHarnesses: async () => [coreDiscovery],
      findHarnessAdapter: (id) => id === adapter.id ? adapter : undefined,
      planRoute: () => coreRoutePlan,
    });
    const defaultCore = createFixtureCore();
    const prompt = "Listen to /tmp/reference.mp3 and describe the spoken delivery.";
    const budget = { maxEstimatedInputTokens: 1_000 };
    const runInput = { prompt, harnessId: adapter.id, compare: false as const, budget };
    const compositionalInput = {
      prompt: "Assess the recording.",
      slices: [{ harnessId: adapter.id, prompt }],
      includeCompareEstimate: false,
      budget,
    };

    try {
      // This limit admits global fallback guidance, but cannot fit this adapter's guidance alone.
      expect((await defaultCore.estimateRun(runInput)).budget.exceeded).toBe(false);
      const guidanceTokens = Math.ceil(adapter.inputGuidance![0].length / 4);
      expect(guidanceTokens).toBeGreaterThan(budget.maxEstimatedInputTokens);

      for (const estimate of [
        await core.estimateRun(runInput),
        await core.estimateCompositional(compositionalInput),
      ]) {
        expect(estimate.budget.exceeded).toBe(true);
        expect(estimate.budget.estimate.estimatedTotalInputTokens).toBeGreaterThanOrEqual(guidanceTokens);
        expect(estimate.budget.issues.join(" ")).toContain("maxEstimatedInputTokens 1000");
      }

      await expect(core.startRun(runInput)).rejects.toThrow("Budget limit exceeded");
      await expect(core.startTasks({ prompt, harnessId: adapter.id, budget }))
        .rejects.toThrow("Budget limit exceeded");
      await expect(core.startCompositional(compositionalInput))
        .rejects.toThrow("Budget limit exceeded");
      expect(commandBuilds).toBe(0);
      expect(core.listTasks()).toHaveLength(0);
      expect(core.listRuns()).toHaveLength(0);
    } finally {
      await core.shutdown();
      await defaultCore.shutdown();
    }
  });

  it("starts raw task batches behind a budget preflight", async () => {
    const core = createFixtureCore();

    await expect(
      core.startTasks({
        prompt: "too many tasks",
        budget: { maxChildTasks: 0 },
      }),
    ).rejects.toThrow("Budget limit exceeded");
    expect(core.listTasks()).toHaveLength(0);

    const started = await core.startTasks({
      prompt: "start me",
      timeoutMs: 5_000,
    });

    expect(started.tasks).toHaveLength(1);
    expect(started.budget.exceeded).toBe(false);

    const task = await core.taskManager.waitForTerminal(
      started.tasks[0].id,
      10_000,
    );
    expect(task?.status).toBe("succeeded");

    await core.shutdown();
  });

  it("flags skills discoverable in cwd but not requested by this task batch", async () => {
    const core = createCodexFixtureCore();
    const cwd = await mkdtemp(join(tmpdir(), "ennodia-unrequested-skill-"));

    try {
      const skillDir = join(cwd, ".agents", "skills", "leftover-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        [
          "---",
          "name: leftover-skill",
          "description: A skill left over from another run.",
          "---",
          "Instructions.",
        ].join("\n"),
      );

      const started = await core.startTasks({
        prompt: "start me",
        cwd,
        timeoutMs: 5_000,
      });

      expect(started.unrequestedSkillsPresent).toEqual(["leftover-skill"]);

      await core.taskManager.waitForTerminal(started.tasks[0].id, 10_000);
    } finally {
      await core.shutdown();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("does not flag a skill as unrequested once it's part of skillIds", async () => {
    const core = createCodexFixtureCore();
    const cwd = await mkdtemp(join(tmpdir(), "ennodia-requested-skill-"));

    try {
      const skillDir = join(cwd, ".agents", "skills", "wanted-skill");
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(
        join(skillDir, "SKILL.md"),
        [
          "---",
          "name: wanted-skill",
          "description: A skill this run actually wants.",
          "---",
          "Instructions.",
        ].join("\n"),
      );

      const started = await core.startTasks({
        prompt: "start me",
        cwd,
        skillIds: ["wanted-skill"],
        timeoutMs: 5_000,
      });

      expect(started.unrequestedSkillsPresent).toEqual([]);

      await core.taskManager.waitForTerminal(started.tasks[0].id, 10_000);
    } finally {
      await core.shutdown();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("applies compositional skills per slice with explicit override semantics", async () => {
    const core = createMixedSkillFixtureCore();
    const cwd = await mkdtemp(join(tmpdir(), "ennodia-slice-skills-"));

    try {
      writeNativeSkill(cwd, ".agents/skills", "codex-batch");
      writeNativeSkill(cwd, ".claude/skills", "claude-slice");
      writeNativeSkill(cwd, ".agents/skills", "unrequested-skill");

      const estimate = await core.estimateCompositional({
        prompt: "overall goal",
        cwd,
        skillIds: ["codex-batch", "codex-batch"],
        slices: [
          { id: "inherited", harnessId: "codex", prompt: "use the batch skill" },
          {
            id: "overridden",
            harnessId: "claude-code",
            prompt: "use the slice skill",
            skillIds: ["claude-slice"],
          },
          {
            id: "disabled",
            harnessId: "claude-code",
            prompt: "use no requested skills",
            skillIds: [],
          },
        ],
      });

      expect(estimate.slices.map((slice) => slice.skillIds)).toEqual([
        ["codex-batch"],
        ["claude-slice"],
        [],
      ]);

      const started = await core.startCompositional({
        prompt: "overall goal",
        cwd,
        skillIds: ["codex-batch"],
        slices: [
          { id: "inherited", harnessId: "codex", prompt: "use the batch skill" },
          {
            id: "overridden",
            harnessId: "claude-code",
            prompt: "use the slice skill",
            skillIds: ["claude-slice"],
          },
          {
            id: "disabled",
            harnessId: "claude-code",
            prompt: "use no requested skills",
            skillIds: [],
          },
        ],
        timeoutMs: 5_000,
      });

      expect(
        started.tasks.map((item) =>
          item.task.appliedSkills?.map((skill) => skill.id)
        ),
      ).toEqual([["codex-batch"], ["claude-slice"], []]);
      expect(started.unrequestedSkillsPresent).toEqual(["unrequested-skill"]);

      for (const item of started.tasks) {
        await core.taskManager.waitForTerminal(item.task.id, 10_000);
      }

      await expect(
        core.estimateCompositional({
          prompt: "overall goal",
          cwd,
          skillIds: ["codex-batch"],
          slices: [
            {
              harnessId: "claude-code",
              prompt: "inherit an incompatible batch skill",
            },
          ],
        }),
      ).rejects.toThrow(
        "Skill is not installed for claude-code: codex-batch",
      );
    } finally {
      await core.shutdown();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reports an overridden batch skill as unrequested when no slice uses it", async () => {
    const core = createMixedSkillFixtureCore();
    const cwd = await mkdtemp(join(tmpdir(), "ennodia-overridden-skills-"));

    try {
      writeNativeSkill(cwd, ".agents/skills", "unused-batch");
      writeNativeSkill(cwd, ".claude/skills", "used-slice");

      const started = await core.startCompositional({
        prompt: "overall goal",
        cwd,
        skillIds: ["unused-batch"],
        slices: [
          {
            harnessId: "claude-code",
            prompt: "override the batch selection",
            skillIds: ["used-slice"],
          },
        ],
        timeoutMs: 5_000,
      });

      expect(started.unrequestedSkillsPresent).toEqual(["unused-batch"]);
      await core.taskManager.waitForTerminal(started.tasks[0].task.id, 10_000);
    } finally {
      await core.shutdown();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("runs compositional slices and reports Compare readiness", async () => {
    const core = createFixtureCore();

    await expect(
      core.startCompositional({
        prompt: "overall goal",
        slices: [
          { id: "dup", prompt: "first" },
          { id: "dup", prompt: "second" },
        ],
      }),
    ).rejects.toThrow("Duplicate compositional slice ID: dup");

    await expect(core.startCompositional({ prompt: "goal", slices: [] })).rejects.toThrow("At least one");
    // A generated ID must not take an ID the caller gave another slice.
    const collided = await core.estimateCompositional({
      prompt: "goal",
      slices: [{ id: "slice-2", prompt: "first" }, { prompt: "second" }, { prompt: "third" }],
    });
    expect(collided.slices.map((slice) => slice.sliceId)).toEqual(["slice-2", "slice-2-2", "slice-3"]);
    const assignment = {
      prompt: "overall goal",
      pragmatic: { recipe: "investigate" as const, acceptanceCriteria: "Cite exact paths" },
      slices: [
        { id: "alpha", title: "Alpha", prompt: "look at alpha", model: "alpha-model", skillIds: [] },
        { prompt: "look at beta", model: "beta-model", skillIds: [] },
      ],
      timeoutMs: 5_000,
    };
    const estimate = await core.estimateCompositional(assignment);
    await expect(core.startCompositional({ ...assignment, budget: { maxChildTasks: 1 } })).rejects.toThrow("Budget limit exceeded");
    expect(core.listTasks()).toHaveLength(0);
    const started = await core.startCompositional(assignment);
    expect(started.budget).toEqual(estimate.budget);
    expect(started.tasks.map(({task}) => task.model)).toEqual(["alpha-model", "beta-model"]);

    expect(started.tasks.map((item) => item.sliceId)).toEqual([
      "alpha",
      "slice-2",
    ]);
    expect(started.compareNext.taskIds).toHaveLength(2);

    for (const taskId of started.compareNext.taskIds) {
      const task = await core.taskManager.waitForTerminal(taskId, 10_000);
      expect(task?.stdout).toContain("Cite exact paths");
    }

    const status = core.getCompositionalStatus({
      taskIds: [...started.compareNext.taskIds, "missing-task"],
      prompt: "overall goal",
    });

    expect(status.missingTaskIds).toEqual(["missing-task"]);
    expect(status.readyTaskIds).toHaveLength(2);
    expect(status.compareReady).toBe(true);
    expect(status.compareNext?.taskIds).toEqual(status.readyTaskIds);

    await core.shutdown();
  });

  it("persists terminal run history across core restarts", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ennodia-core-history-"));
    try {
      const first = createHistoryFixtureCore(new FileHistorySink({ dir }));
      const started = await first.startRun({
        prompt: "compare the fixture outputs",
        pragmatic: { recipe: "investigate", acceptanceCriteria: "Cite independent evidence" },
        mode: "parallel",
        compare: true,
        judgeHarnessId: "history-a",
        synthesizerHarnessId: "history-a",
        model: "history-model",
        reasoningEffort: "max",
        timeoutMs: 5_000,
      });
      const finished = await first.waitForRun(started.id, 10_000);

      expect(finished?.status).toBe("succeeded");
      expect(finished?.taskIds).toHaveLength(2);
      expect(finished?.compareId).toBeDefined();
      expect(finished?.finalAnswer).toBe("synthesized history answer");
      await first.shutdown();

      const second = createHistoryFixtureCore(new FileHistorySink({ dir }));
      const history = await second.listRunHistory({ limit: 1 });

      expect(history).toHaveLength(1);
      expect(history[0].run.finalAnswer).toBe("synthesized history answer");
      expect(history[0].run.model).toBe("history-model");
      expect(history[0].run.reasoningEffort).toBe("max");
      expect(history[0].tasks.every((task) => task.model === "history-model")).toBe(true);
      expect(history[0].tasks.every((task) => task.reasoningEffort === "max")).toBe(true);
      expect(history[0].compare?.analysis?.consensus).toEqual([
        "Both agents completed the fixture.",
      ]);
      expect(history[0].tasks.every((task) => !("env" in task))).toBe(true);

      await second.shutdown();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("still returns the run ID when a project skills directory is unreadable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ennodia-unreadable-skills-"));
    const blockedSkills = join(dir, ".agents", "skills");
    mkdirSync(blockedSkills, { recursive: true });
    chmodSync(blockedSkills, 0o000);
    const core = createFixtureCore();
    try {
      const started = await core.startRun({
        prompt: "run despite unreadable skills dir",
        harnessId: coreAdapter.id,
        cwd: dir,
        compare: false,
        timeoutMs: 5_000,
      });
      expect(started.id).toBeTruthy();
      expect(started.taskIds).toHaveLength(1);
      const finished = await core.waitForRun(started.id, 5_000);
      expect(finished?.status).toBe("succeeded");
    } finally {
      chmodSync(blockedSkills, 0o755);
      await core.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

function createFixtureCore(): EnnodiaCore {
  return new EnnodiaCore({
    discoverHarnesses: async () => [coreDiscovery],
    findHarnessAdapter: (id) => id === coreAdapter.id ? coreAdapter : undefined,
    planRoute: () => coreRoutePlan,
  });
}

function createCodexFixtureCore(): EnnodiaCore {
  const adapter: HarnessAdapter = {
    ...coreAdapter,
    id: "codex",
    supportsReasoningEffort: true,
  };
  const discovery: HarnessDiscovery = {
    ...coreDiscovery,
    id: adapter.id,
  };
  const plan: RoutePlan = {
    ...coreRoutePlan,
    candidates: [adapter.id],
    selected: adapter.id,
  };

  return new EnnodiaCore({
    discoverHarnesses: async () => [discovery],
    findHarnessAdapter: (id) => id === adapter.id ? adapter : undefined,
    planRoute: () => plan,
  });
}

function createMixedSkillFixtureCore(): EnnodiaCore {
  const adapters = ["codex", "claude-code"].map((id) => ({
    ...coreAdapter,
    id,
    name: id,
  }));

  return new EnnodiaCore({
    discoverHarnesses: async () =>
      adapters.map((adapter) => ({
        ...coreDiscovery,
        id: adapter.id,
        name: adapter.name,
      })),
    findHarnessAdapter: (id) => adapters.find((adapter) => adapter.id === id),
    planRoute: () => ({
      ...coreRoutePlan,
      candidates: adapters.map((adapter) => adapter.id),
      selected: "codex",
    }),
  });
}

function writeNativeSkill(cwd: string, parent: string, id: string): void {
  const skillDir = join(cwd, parent, id);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    [
      "---",
      `name: ${id}`,
      `description: Native fixture skill ${id}.`,
      "---",
      "Instructions.",
    ].join("\n"),
  );
}

function createHistoryFixtureCore(historySink: FileHistorySink): EnnodiaCore {
  const adapters = [historyAdapter("history-a"), historyAdapter("history-b")];
  return new EnnodiaCore({
    historySink,
    discoverHarnesses: async () =>
      adapters.map((adapter) => ({
        id: adapter.id,
        name: adapter.name,
        kind: adapter.kind,
        available: true,
        runnable: true,
        commandPath: "/bin/sh",
        capabilities: adapter.capabilities,
        notes: [],
      })),
    findHarnessAdapter: (id) => adapters.find((adapter) => adapter.id === id),
    planRoute: () => ({
      category: "general",
      reasons: ["test compare route"],
      candidates: ["history-a", "history-b"],
      selected: "history-a",
      parallelSuggested: true,
      compareSuggested: true,
    }),
  });
}

const coreAdapter: HarnessAdapter = {
  id: "core-agent",
  name: "Core Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["core-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      "printf 'core:%s' \"$1\"",
      "core-agent",
      input.prompt,
    ],
  }),
};

function historyAdapter(id: string): HarnessAdapter {
  return {
    id,
    name: id,
    kind: "cli",
    commandCandidates: ["sh"],
    capabilities: ["core-test"],
    supportsReasoningEffort: true,
    buildCommand: (commandPath, input) => ({
      command: commandPath,
      args: [
        "-c",
        [
          "case \"$1\" in",
          "*ENNODIA_COMPARE_JUDGE*) printf '%s' '{\"consensus\":[\"Both agents completed the fixture.\"],\"contradictions\":[],\"partial_coverage\":[],\"unique_insights\":[],\"blind_spots\":[],\"risks\":[],\"confidence\":\"high\"}' ;;",
          "*ENNODIA_COMPARE_SYNTHESIZER*) printf '%s' 'synthesized history answer' ;;",
          "*) printf '%s:%s' \"$2\" \"$1\" ;;",
          "esac",
        ].join("\n"),
        "history-agent",
        input.prompt,
        id,
      ],
    }),
  };
}

const coreDiscovery: HarnessDiscovery = {
  id: coreAdapter.id,
  name: coreAdapter.name,
  kind: coreAdapter.kind,
  available: true,
  runnable: true,
  commandPath: "/bin/sh",
  capabilities: coreAdapter.capabilities,
  notes: [],
};

const coreRoutePlan: RoutePlan = {
  category: "general",
  reasons: ["test route"],
  candidates: ["core-agent"],
  selected: "core-agent",
  parallelSuggested: false,
  compareSuggested: false,
};

async function waitForRun(
  core: EnnodiaCore,
  runId: string,
): Promise<NonNullable<ReturnType<EnnodiaCore["getRun"]>>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = core.getRun(runId);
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
