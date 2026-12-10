import { preparePragmaticRun, type PragmaticOptions } from "./pragmatic";
import { randomUUID } from "node:crypto";
import {
  checkBudgetLimits,
  estimateRunBudget,
  type BudgetCheck,
  type BudgetLimits,
} from "./budget";
import type { CompareManager, CompareView, KeepInMindNote } from "./compare";
import { diagnoseTasks, type TaskDiagnosis } from "./diagnosis";
import { HarnessReadinessError, harnessAttention, nativeReadinessFailure, type HarnessAttention, type PreflightReport, type HarnessReadiness, type ReadinessState } from "./readiness";
import type {
  DiscoverHarnessesOptions,
  HarnessAdapter,
  HarnessDiscovery,
  ReasoningEffort,
} from "./harnesses";
import { assertHarnessSettingsSupported } from "./harnesses";
import {
  noopHistorySink,
  type HistorySink,
  type RunHistoryListOptions,
  type RunHistorySnapshot,
} from "./history";
import { errorMessage, preview, tailItems, trimEventMessage, truncate } from "./internal";
import { AUTO_MODE_MAX_HARNESSES, type RoutePlan } from "./planner";
import type { RouteCategory } from "./priority";
import { taskAnswerText, type TaskManager, type TaskView } from "./tasks";
import {
  assertSkillsSupportHarnesses,
  toAppliedSkillInfo,
  type Skill,
  type AppliedSkillInfo,
} from "./skills";

export type RunMode = "auto" | "single" | "parallel";
export type RunCompareMode = "auto" | boolean;
export type RunStatus =
  | "executing"
  | "comparing"
  | "succeeded"
  | "failed"
  | "cancelled";

export type RunEvent = {
  at: string;
  type:
    | "started"
    | "task-started"
    | "task-succeeded"
    | "task-failed"
    | "task-cancelled"
    | "skills-applied"
    | "budget-checked"
    | "compare-skipped"
    | "compare-started"
    | "compare-succeeded"
    | "compare-failed"
    | "succeeded"
    | "failed"
    | "cancelled";
  message?: string;
  taskId?: string;
  compareId?: string;
  harnessId?: string;
  skillIds?: string[];
  elapsedMs?: number;
  remainingMs?: number | null;
};

export type RunStartInput = {
  persistSession?: boolean;
  continueTaskId?: string;
  pragmatic?: PragmaticOptions;
  prompt: string;
  category?: RouteCategory;
  harnessId?: string;
  mode?: RunMode;
  compare?: RunCompareMode;
  cwd?: string;
  isolateCwd?: boolean;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  nativeSubagents?: "disabled";
  nativeSandbox?: "read-only" | "workspace-write";
  timeoutMs?: number;
  refresh?: boolean;
  judgeHarnessId?: string;
  judgeModel?: string;
  advisorHarnessId?: string;
  advisorModel?: string;
  /** @deprecated Use advisorHarnessId. */
  synthesizerHarnessId?: string;
  /** @deprecated Use advisorModel. */
  synthesizerModel?: string;
  maxOutputChars?: number;
  skills?: Skill[];
  budget?: BudgetLimits;
};

export type RunView = {
  installation?: InstallationReport;
  actionRequired?: HarnessAttention[];
  preflight?: PreflightReport;
  coverage?: { requested: number; succeeded: number; failed: number; skipped: number };
  id: string;
  status: RunStatus;
  mode: RunMode;
  compareMode: RunCompareMode;
  pragmatic?: PragmaticOptions;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  nativeSubagents?: "disabled";
  nativeSandbox?: "read-only" | "workspace-write";
  promptPreview: string;
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
  elapsedMs: number;
  plan: RoutePlan;
  /** True when harnessId was explicitly forced, meaning plan.selected /
   * plan.candidates reflect what the auto-router would have chosen and were
   * NOT what actually ran. Check selectedHarnessIds for the harness(es) that
   * actually executed. */
  harnessOverridden: boolean;
  selectedHarnessIds: string[];
  taskIds: string[];
  compareId?: string;
  activeTaskId?: string;
  remainingMs: number | null;
  etaConfidence: "timeout-budget" | "unknown" | "complete";
  finalAnswer?: string;
  finalAnswerChars: number;
  /** Recipient context from Compare, kept separate from answer artifacts. */
  keepInMind?: KeepInMindNote[];
  error?: string;
  diagnosis?: TaskDiagnosis;
  failedTaskDiagnosis?: TaskDiagnosis;
  eventCount: number;
  events: RunEvent[];
  appliedSkills?: AppliedSkillInfo[];
  /** Skills discoverable in cwd's native skill directories but not part of
   * this run's appliedSkills. A harness may self-select these on its own
   * initiative even though this run didn't request them. Populated by
   * EnnodiaCore.startRun; empty when cwd was not provided. */
  unrequestedSkillsPresent?: string[];
  budget: BudgetCheck;
};

export type RunViewOptions = {
  includeEvents?: boolean;
  maxEvents?: number;
  maxAnswerChars?: number;
};

export type DiscoverHarnesses = (
  options?: DiscoverHarnessesOptions,
) => Promise<HarnessDiscovery[]>;

export type FindHarnessAdapter = (id: string) => HarnessAdapter | undefined;
export type PlanRoute = (
  prompt: string,
  harnesses: HarnessDiscovery[],
  options?: { category?: RouteCategory },
) => RoutePlan;

export type RunManagerDependencies = {
  getInstallation?: () => InstallationReport;
  taskManager: TaskManager;
  compareManager: CompareManager;
  discoverHarnesses: DiscoverHarnesses;
  findHarnessAdapter: FindHarnessAdapter;
  planRoute: PlanRoute;
  /** comparePlanned tells whether the Judge and Result Advisor routes need checks too. */
  prepareHarnesses?: (harnesses: HarnessDiscovery[], ids: string[], input: RunStartInput, comparePlanned: boolean) => Promise<PreflightReport>;
  describeReadiness?: (harness: HarnessDiscovery, state: ReadinessState, model?: string) => HarnessReadiness;
};

export type RunManagerShutdownOptions = {
  deadlineMs?: number;
};

export type RunManagerOptions = {
  maxRuns?: number;
  historySink?: HistorySink;
};

type InternalRun = {
  actionRequired?: HarnessAttention[];
  preflight?: PreflightReport;
  id: string;
  status: RunStatus;
  mode: RunMode;
  compareMode: RunCompareMode;
  /** maxOutputChars 0 passes no worker output to Compare, so the run skips it. */
  compareOutputSuppressed: boolean;
  pragmatic?: PragmaticOptions;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  nativeSubagents?: "disabled";
  nativeSandbox?: "read-only" | "workspace-write";
  prompt: string;
  plan: RoutePlan;
  harnessOverridden: boolean;
  selectedHarnessIds: string[];
  taskIds: string[];
  compareId?: string;
  finalAnswer?: string;
  keepInMind?: KeepInMindNote[];
  error?: string;
  diagnosis?: TaskDiagnosis;
  failedTaskDiagnosis?: TaskDiagnosis;
  createdAtMs: number;
  updatedAtMs: number;
  endedAtMs?: number;
  events: RunEvent[];
  appliedSkills?: AppliedSkillInfo[];
  budget: BudgetCheck;
  settled?: Promise<void>;
  historyRecorded?: Promise<void>;
};

type EtaSnapshot = {
  activeTaskId?: string;
  remainingMs: number | null;
  etaConfidence: "timeout-budget" | "unknown" | "complete";
};

const DEFAULT_MAX_EVENTS = 100;
const DEFAULT_MAX_ANSWER_CHARS = 80_000;
// Compare keeps at most 200,000 characters of a candidate, the largest
// maxOutputChars. A chosen candidate is read back whole.
const COMPARE_CANDIDATE_VIEW_CHARS = 200_000;
const DEFAULT_SHUTDOWN_DEADLINE_MS = 5_000;
const DEFAULT_MAX_RUNS = 100;
// History snapshots are receipts (final answers + Compare analysis), not
// full transcripts; per-task output is capped well below live-view limits.
const HISTORY_TASK_MAX_OUTPUT_CHARS = 20_000;
const HISTORY_MAX_EVENTS = 50;

export class RunManager {
  private readonly runs = new Map<string, InternalRun>();
  private readonly maxRuns: number;
  private readonly historySink: HistorySink;
  private shuttingDown = false;
  private shutdownPromise?: Promise<void>;

  constructor(
    private readonly dependencies: RunManagerDependencies,
    options: RunManagerOptions = {},
  ) {
    this.maxRuns = Math.max(1, options.maxRuns ?? DEFAULT_MAX_RUNS);
    this.historySink = options.historySink ?? noopHistorySink;
  }

  async start(input: RunStartInput): Promise<RunView> {
    if (this.shuttingDown) {
      throw new Error("RunManager is shutting down.");
    }

    if ((input.persistSession || input.continueTaskId) && (!input.harnessId || input.mode === "parallel" || input.compare === true)) {
      throw new Error("Persistent runs require an explicit harness and one worker without comparison.");
    }
    if (input.persistSession || input.continueTaskId) input = { ...input, mode: "single", compare: false };
    // Route on the caller's words. The pragmatic contract appended below
    // mentions tests and files, which would pull every task to code routes.
    const routingPrompt = input.prompt;
    input = preparePragmaticRun(input);
    if (input.pragmatic && input.nativeSandbox === "workspace-write") throw new Error("Pragmatic recipes do not permit nativeSandbox workspace-write. Use a normal run for authorized edits.");
    validateRunAdvisorAliases(input);

    const harnesses = await this.dependencies.discoverHarnesses({
      refresh: input.refresh,
    });
    const plan = this.dependencies.planRoute(routingPrompt, harnesses, {
      category: input.category,
    });
    const mode = input.mode ?? "auto";
    const compareMode = input.compare ?? "auto";
    assertCompareHasOutput(compareMode, input.maxOutputChars);
    const selectedHarnessIds = selectHarnessIds(input.harnessId, mode, plan);
    const compareOutputSuppressed = input.maxOutputChars === 0;
    const comparePlanned = !compareOutputSuppressed &&
      shouldPlanCompare(compareMode, plan.compareSuggested, selectedHarnessIds.length);

    if (selectedHarnessIds.length === 0) {
      const blocked = harnessAttention(harnesses);
      if (blocked.length) throw new HarnessReadinessError(blocked);
      throw new Error("No runnable harnesses were found.");
    }

    for (const harnessId of selectedHarnessIds) {
      const adapter = this.dependencies.findHarnessAdapter(harnessId);
      if (adapter) {
        this.dependencies.taskManager.validateSessionRequest(adapter, input);
        assertHarnessSettingsSupported(adapter, input);
      }
    }

    if (input.skills && input.skills.length > 0) {
      assertSkillsSupportHarnesses(input.skills, selectedHarnessIds);
    }

    const budget = checkBudgetLimits(
      estimateRunBudget({
        prompt: input.prompt,
        selectedHarnessIds,
        comparePlanned,
        maxOutputChars: input.maxOutputChars,
      }, this.dependencies.findHarnessAdapter),
      input.budget,
    );

    if (budget.exceeded) {
      throw new Error(`Budget limit exceeded: ${budget.issues.join(" ")}`);
    }

    const preflight = await this.dependencies.prepareHarnesses?.(harnesses, selectedHarnessIds, {
      ...input, budget: input.budget?.maxEstimatedInputTokens !== undefined ? { ...input.budget, maxEstimatedInputTokens: input.budget.maxEstimatedInputTokens - budget.estimate.estimatedTotalInputTokens } : input.budget,
    }, comparePlanned);
    const now = Date.now();
    const run: InternalRun = {
      id: randomUUID(),
      status: "executing",
      mode,
      compareMode,
      compareOutputSuppressed,
      pragmatic: input.pragmatic,
      model: input.model,
      reasoningEffort: input.reasoningEffort,
      nativeSubagents: input.nativeSubagents,
      nativeSandbox: input.nativeSandbox,
      prompt: input.prompt,
      plan,
      harnessOverridden: Boolean(input.harnessId),
      selectedHarnessIds,
      taskIds: [],
      createdAtMs: now,
      updatedAtMs: now,
      events: [],
      preflight,
      actionRequired: input.harnessId ? undefined : plan.actionRequired,
      appliedSkills: input.skills?.map(toAppliedSkillInfo),
      budget,
    };

    this.runs.set(run.id, run);
    this.pruneRuns(run.id);
    this.pushEvent(run, {
      type: "started",
      message: `Run started with ${selectedHarnessIds.length} selected harness(es).`,
    });

    if (run.appliedSkills && run.appliedSkills.length > 0) {
      this.pushEvent(run, {
        type: "skills-applied",
        skillIds: run.appliedSkills.map((skill) => skill.id),
        message: `Applied ${run.appliedSkills.length} skill(s).`,
      });
    }

    this.pushEvent(run, {
      type: "budget-checked",
      message: `Estimated ${budget.estimate.estimatedTotalInputTokens} input token(s) across ${budget.estimate.selectedHarnessCount} child task(s).`,
    });

    for (const harnessId of selectedHarnessIds) {
      this.startChildTask(run, harnessId, harnesses, input);
    }

    if (run.taskIds.length === 0) {
      const failureDetails = run.events
        .filter((event) => event.type === "task-failed" && event.message)
        .map((event) => event.harnessId ? `${event.harnessId}: ${event.message}` : event.message!);
      this.failRun(
        run,
        failureDetails.length > 0
          ? `No selected harness could start a task: ${failureDetails.join("; ")}`
          : "No selected harness could start a task.",
      );
      return this.toView(run);
    }

    run.settled = this.run(run, input);
    return this.toView(run);
  }

  listViews(options: RunViewOptions = {}): RunView[] {
    return [...this.runs.values()]
      .sort((a, b) => b.createdAtMs - a.createdAtMs)
      .map((run) => this.toView(run, options));
  }

  get(id: string, options: RunViewOptions = {}): RunView | undefined {
    const run = this.runs.get(id);
    return run ? this.toView(run, options) : undefined;
  }

  cancel(id: string): RunView {
    const run = this.requireRun(id);

    if (!isTerminalRun(run)) {
      this.cancelRun(run, "Run cancelled.");
    }

    return this.toView(run);
  }

  async waitForTerminal(
    id: string,
    timeoutMs?: number,
    options: RunViewOptions = {},
  ): Promise<RunView | undefined> {
    const run = this.runs.get(id);
    if (!run) {
      return undefined;
    }

    const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
    const remaining = () => deadline === undefined ? undefined : Math.max(0, deadline - Date.now());

    if (!isTerminalRun(run) && run.settled) {
      await settleWithDeadline(run.settled, remaining());
    }

    if (run.historyRecorded) {
      await settleWithDeadline(run.historyRecorded, remaining());
    }

    return this.toView(run, options);
  }

  listHistory(
    options?: RunHistoryListOptions,
  ): Promise<RunHistorySnapshot[]> | RunHistorySnapshot[] {
    return this.historySink.listRuns(options);
  }

  async shutdown(options: RunManagerShutdownOptions = {}): Promise<void> {
    this.shuttingDown = true;
    this.shutdownPromise ??= this.performShutdown(
      options.deadlineMs ?? DEFAULT_SHUTDOWN_DEADLINE_MS,
    );
    await this.shutdownPromise;
  }

  private startChildTask(
    run: InternalRun,
    harnessId: string,
    harnesses: HarnessDiscovery[],
    input: RunStartInput,
  ): void {
    const adapter = this.dependencies.findHarnessAdapter(harnessId);
    const discovery = harnesses.find((harness) => harness.id === harnessId);

    if (!adapter || !discovery?.runnable) {
      this.pushEvent(run, {
        type: "task-failed",
        harnessId,
        message: `Harness is not runnable: ${harnessId}.`,
      });
      return;
    }

    try {
      const started = this.dependencies.taskManager.start(adapter, discovery, {
        prompt: input.prompt,
        persistSession: input.persistSession,
        continueTaskId: input.continueTaskId,
        cwd: input.cwd,
        isolateCwd: input.isolateCwd,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        nativeSubagents: input.nativeSubagents,
        nativeSandbox: input.nativeSandbox,
        timeoutMs: input.timeoutMs,
        skills: input.skills,
      }).task;

      run.taskIds.push(started.id);
      this.dependencies.taskManager.retain(started.id);
      this.pushEvent(run, {
        type: "task-started",
        taskId: started.id,
        harnessId,
        message: `Task started through ${started.harnessName}.`,
      });
    } catch (error) {
      this.pushEvent(run, {
        type: "task-failed",
        harnessId,
        message: errorMessage(error),
      });
    }
  }

  private async waitForChildTasks(run: InternalRun): Promise<TaskView[]> {
    const promises = run.taskIds.map(async (taskId) => {
      const task = await this.dependencies.taskManager.waitForTerminal(taskId);
      if (task && run.status !== "cancelled") {
        this.pushEvent(run, eventFromTask(task));
        const state = task.status === "failed" ? nativeReadinessFailure(task.stdout, task.stderr) : undefined;
        if (state) {
          const discovery = (await this.dependencies.discoverHarnesses()).find(h => h.id === task.harnessId);
          if (discovery?.readiness) run.actionRequired = [...(run.actionRequired ?? []).filter(a => a.harnessId !== task.harnessId), { harnessId: task.harnessId, harnessName: task.harnessName, readiness: this.dependencies.describeReadiness?.(discovery, state, task.model) ?? { ...discovery.readiness, state, model: task.model } }];
        }
      }
      return task;
    });

    const tasks = await Promise.all(promises);
    return tasks.filter(isTaskView);
  }

  private async run(run: InternalRun, input: RunStartInput): Promise<void> {
    try {
      const terminalTasks = await this.waitForChildTasks(run);

      if (run.status === "cancelled") {
        return;
      }

      const successfulTasks = terminalTasks.filter((task) =>
        task.status === "succeeded"
      );

      if (successfulTasks.length === 0) {
        this.failRun(
          run,
          "All child tasks failed or were cancelled.",
          safeDiagnoseTasks(terminalTasks),
        );
        return;
      }

      if (run.pragmatic?.recipe === "patch" && successfulTasks.some((task) => task.outputTruncated)) {
        this.failRun(run, "Patch output was truncated. Do not apply partial output. Submit a smaller bounded patch assignment.");
        return;
      }

      run.failedTaskDiagnosis = safeDiagnoseTasks(
        terminalTasks.filter((task) => task.status !== "succeeded"),
      );

      const comparableTaskIds = successfulTasks
        .filter(hasComparableOutput)
        .map((task) => task.id);

      if (this.shouldCompare(run, comparableTaskIds.length)) {
        await this.compareSuccessfulTasks(run, input, comparableTaskIds);
        return;
      }

      if (compareWasExpected(run) && run.compareOutputSuppressed && comparableTaskIds.length >= 2) {
        this.pushEvent(run, {
          type: "compare-skipped",
          message: "Compare skipped because maxOutputChars is 0. The run returns each worker's output.",
        });
      } else if (compareWasExpected(run) && comparableTaskIds.length < 2) {
        this.pushEvent(run, {
          type: "compare-skipped",
          message: "Compare skipped because fewer than two tasks produced output.",
        });
      }

      this.succeedRun(run, formatTaskOutputs(successfulTasks));
    } catch (error) {
      if (run.status !== "cancelled") {
        this.failRun(run, errorMessage(error));
      }
    } finally {
      for (const taskId of run.taskIds) this.dependencies.taskManager.release(taskId);
      this.touch(run);
    }
  }

  private async compareSuccessfulTasks(
    run: InternalRun,
    input: RunStartInput,
    taskIds: string[],
  ): Promise<void> {
    run.status = "comparing";
    this.touch(run);

    const compare = await this.dependencies.compareManager.start({
      prompt: input.prompt,
      taskIds,
      judgeHarnessId: input.judgeHarnessId,
      judgeModel: input.judgeModel,
      advisorHarnessId: input.advisorHarnessId,
      advisorModel: input.advisorModel,
      synthesizerHarnessId: input.synthesizerHarnessId,
      synthesizerModel: input.synthesizerModel,
      // No cwd: the Judge and Advisor compare text in an empty temporary
      // directory, not in the workers' workspace.
      timeoutMs: input.timeoutMs,
      maxOutputChars: input.maxOutputChars,
    });

    run.compareId = compare.id;
    this.pushEvent(run, {
      type: "compare-started",
      compareId: compare.id,
      message: "Compare started for successful task outputs.",
    });

    const result = await this.waitForCompare(run, compare.id);
    if (isRunStatus(run, "cancelled")) {
      return;
    }

    const advice = result.advisor?.answer.trim() ||
      result.synthesis?.text.trim();
    // When the Advisor chose a candidate to use unchanged, the answer carries
    // that candidate's own text after the Advisor's reason.
    const chosen = result.candidates.find((candidate) => candidate.id === result.advisor?.chosenSourceId);
    const chosenIntro = chosen && (result.advisor?.chosenSourceSeenInPart
      ? `Chosen answer from ${chosen.label ?? chosen.id}, unchanged. The Result Advisor read only part of it, because it was long:`
      : `Chosen answer from ${chosen.label ?? chosen.id}, unchanged:`);
    const finalAnswer = advice && chosen
      ? `${advice}\n\n${chosenIntro}\n\n${chosen.content}`
      : advice;
    if (result.status === "succeeded" && finalAnswer) {
      if (result.advisor?.keepInMind?.length) {
        run.keepInMind = result.advisor.keepInMind;
      }
      this.pushEvent(run, {
        type: "compare-succeeded",
        compareId: compare.id,
        message: chosen
          ? `Compare returned the Advisor recommendation and the chosen answer from ${chosen.label ?? chosen.id}.`
          : "Compare returned the Advisor recommendation.",
      });
      this.succeedRun(run, finalAnswer);
      return;
    }

    const reason = [...result.events].reverse().find((event) => event.type === "failed")?.message;
    const message = `Compare ended with status ${result.status}${reason ? `: ${reason}` : "."}`;
    this.pushEvent(run, {
      type: "compare-failed",
      compareId: compare.id,
      message,
    });
    this.failRun(run, `${message} The worker outputs are still available from their task IDs.`);
  }

  private async waitForCompare(
    run: InternalRun,
    compareId: string,
  ): Promise<CompareView> {
    const compare = await this.dependencies.compareManager.waitForTerminal(
      compareId,
      undefined,
      {
        // A chosen candidate is returned whole, even when the Advisor's
        // prompt showed only part of it.
        includeCandidates: true,
        maxCandidateChars: COMPARE_CANDIDATE_VIEW_CHARS,
        includeEvents: true,
        maxEvents: 25,
      },
    );

    if (!compare) {
      throw new Error(`Run child compare disappeared: ${compareId}`);
    }

    if (isRunStatus(run, "cancelled")) {
      return compare;
    }

    return compare;
  }

  private shouldCompare(run: InternalRun, comparableTaskCount: number): boolean {
    if (comparableTaskCount < 2 || run.compareOutputSuppressed) {
      return false;
    }

    if (run.compareMode === true) {
      return true;
    }

    if (run.compareMode === false) {
      return false;
    }

    return run.plan.compareSuggested;
  }

  private toView(
    run: InternalRun,
    options: RunViewOptions = {},
  ): RunView {
    const now = Date.now();
    const end = run.endedAtMs ?? now;
    const eta = this.eta(run);
    const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    const maxAnswerChars = options.maxAnswerChars ?? DEFAULT_MAX_ANSWER_CHARS;
    const finalAnswer = run.finalAnswer;

    return {
      id: run.id,
      status: run.status,
      mode: run.mode,
      compareMode: run.compareMode,
      pragmatic: run.pragmatic,
      model: run.model,
      reasoningEffort: run.reasoningEffort,
      nativeSubagents: run.nativeSubagents,
      nativeSandbox: run.nativeSandbox,
      promptPreview: preview(run.prompt),
      createdAt: new Date(run.createdAtMs).toISOString(),
      updatedAt: new Date(run.updatedAtMs).toISOString(),
      endedAt: run.endedAtMs ? new Date(run.endedAtMs).toISOString() : undefined,
      elapsedMs: Math.max(0, end - run.createdAtMs),
      plan: run.plan,
      harnessOverridden: run.harnessOverridden,
      selectedHarnessIds: run.selectedHarnessIds,
      taskIds: run.taskIds,
      compareId: run.compareId,
      activeTaskId: eta.activeTaskId,
      remainingMs: eta.remainingMs,
      etaConfidence: eta.etaConfidence,
      finalAnswer: finalAnswer ? truncate(finalAnswer, maxAnswerChars) : undefined,
      finalAnswerChars: finalAnswer?.length ?? 0,
      keepInMind: run.keepInMind,
      error: run.error,
      diagnosis: run.diagnosis,
      failedTaskDiagnosis: run.failedTaskDiagnosis,
      actionRequired: run.actionRequired,
      installation: this.dependencies.getInstallation?.(),
      preflight: run.preflight,
      coverage: {
        requested: run.selectedHarnessIds.length + (run.harnessOverridden ? 0 : run.plan.actionRequired?.length ?? 0),
        succeeded: run.taskIds.filter(id => this.dependencies.taskManager.get(id, { includeOutput: false, includeEvents: false })?.status === "succeeded").length,
        failed: run.taskIds.filter(id => ["failed", "cancelled"].includes(this.dependencies.taskManager.get(id, { includeOutput: false, includeEvents: false })?.status ?? "")).length,
        skipped: run.harnessOverridden ? 0 : run.plan.actionRequired?.length ?? 0,
      },
      eventCount: run.events.length,
      events: options.includeEvents === false ? [] : tailItems(run.events, maxEvents),
      appliedSkills: run.appliedSkills,
      budget: run.budget,
    };
  }

  private eta(run: InternalRun): EtaSnapshot {
    if (isTerminalRun(run)) {
      return {
        remainingMs: 0,
        etaConfidence: "complete",
      };
    }

    if (run.status === "comparing" && run.compareId) {
      const compare = this.dependencies.compareManager.get(run.compareId, {
        includeCandidates: false,
        includeEvents: false,
      });

      return {
        activeTaskId: compare?.activeTaskId,
        remainingMs: compare?.remainingMs ?? null,
        etaConfidence: compare?.etaConfidence ?? "unknown",
      };
    }

    const runningTasks = run.taskIds
      .map((taskId) =>
        this.dependencies.taskManager.get(taskId, {
          includeOutput: false,
          includeEvents: false,
        })
      )
      .filter(isRunningTask);

    if (runningTasks.length === 0) {
      return {
        remainingMs: null,
        etaConfidence: "unknown",
      };
    }

    const slowest = runningTasks.reduce((previous, current) =>
      (current.remainingMs ?? 0) > (previous.remainingMs ?? 0) ? current : previous
    );

    return {
      activeTaskId: slowest.id,
      remainingMs: slowest.remainingMs,
      etaConfidence: slowest.etaConfidence,
    };
  }

  private async performShutdown(deadlineMs: number): Promise<void> {
    const taskIds = new Set<string>();

    for (const run of this.runs.values()) {
      if (isTerminalRun(run)) {
        continue;
      }

      for (const taskId of run.taskIds) {
        taskIds.add(taskId);
      }

      if (run.compareId) {
        const compare = this.dependencies.compareManager.get(run.compareId, {
          includeCandidates: false,
          includeEvents: false,
        });

        for (const taskId of compareTaskIds(compare)) {
          taskIds.add(taskId);
        }
      }

      this.cancelRun(run, "Run cancelled by shutdown.");
    }

    await Promise.allSettled(
      [...taskIds].map((taskId) =>
        this.dependencies.taskManager.waitForTerminal(taskId, deadlineMs)
      ),
    );
  }

  private cancelRun(run: InternalRun, message: string): void {
    run.status = "cancelled";
    run.endedAtMs = Date.now();
    this.pushEvent(run, { type: "cancelled", message });

    for (const taskId of run.taskIds) {
      const task = this.dependencies.taskManager.get(taskId, {
        includeOutput: false,
        includeEvents: false,
      });
      if (task?.status === "running") {
        this.dependencies.taskManager.cancel(taskId);
      }
    }

    if (run.compareId) {
      this.dependencies.compareManager.cancel(run.compareId);
    }
    this.recordHistory(run, true);
    this.pruneRuns(run.id);
  }

  private succeedRun(run: InternalRun, finalAnswer: string): void {
    run.status = "succeeded";
    run.finalAnswer = finalAnswer;
    run.endedAtMs = Date.now();
    this.pushEvent(run, {
      type: "succeeded",
      message: "Run completed.",
    });
    this.recordHistory(run);
    this.pruneRuns(run.id);
  }

  private failRun(
    run: InternalRun,
    message: string,
    diagnosis?: TaskDiagnosis,
  ): void {
    run.status = "failed";
    run.error = message;
    run.diagnosis = diagnosis;
    run.endedAtMs = Date.now();
    this.pushEvent(run, {
      type: "failed",
      message,
    });
    this.recordHistory(run);
    this.pruneRuns(run.id);
  }

  private recordHistory(run: InternalRun, settleChildren = false): void {
    if (settleChildren) {
      const compare = run.compareId ? this.dependencies.compareManager.get(run.compareId) : undefined;
      const ids = [...new Set([...run.taskIds, ...(compare ? compareTaskIds(compare) : [])])]
        .filter(id => this.dependencies.taskManager.get(id, { includeOutput: false, includeEvents: false }));
      // Cancellation is visible immediately, but its durable evidence must
      // include output drained during termination. Retain it until capture.
      for (const id of ids) this.dependencies.taskManager.retain(id);
      run.historyRecorded = Promise.all(ids.map(id =>
        this.dependencies.taskManager.waitForTerminal(id)
      )).then(() => this.captureHistory(run)).catch(() => undefined).finally(() => {
        for (const id of ids) this.dependencies.taskManager.release(id);
      });
      return;
    }
    run.historyRecorded = this.captureHistory(run).catch(() => undefined);
  }

  private async captureHistory(run: InternalRun): Promise<void> {
    const tasks = run.taskIds
      .map((taskId) =>
        this.dependencies.taskManager.get(taskId, {
          includeOutput: true,
          includeEvents: true,
          maxOutputChars: HISTORY_TASK_MAX_OUTPUT_CHARS,
          maxEvents: HISTORY_MAX_EVENTS,
        })
      )
      .filter(isTaskView);
    const compare = run.compareId
      ? this.dependencies.compareManager.get(run.compareId, {
          includeCandidates: true,
          includeEvents: true,
          maxEvents: HISTORY_MAX_EVENTS,
        })
      : undefined;

    await this.historySink.recordRun({
        version: 1,
        kind: "run",
        recordedAt: new Date().toISOString(),
        run: this.toView(run, {
          includeEvents: true,
          maxAnswerChars: DEFAULT_MAX_ANSWER_CHARS,
          maxEvents: DEFAULT_MAX_EVENTS,
        }),
        tasks,
        compare,
      });
  }

  private pruneRuns(protectedRunId?: string): void {
    const overflow = this.runs.size - this.maxRuns;
    if (overflow <= 0) {
      return;
    }

    const removable = [...this.runs.values()]
      .filter((run) => run.id !== protectedRunId && isTerminalRun(run))
      .sort((a, b) => a.createdAtMs - b.createdAtMs);

    for (const run of removable.slice(0, overflow)) {
      this.runs.delete(run.id);
    }
  }

  private requireRun(id: string): InternalRun {
    const run = this.runs.get(id);
    if (!run) {
      throw new Error(`Unknown run: ${id}`);
    }

    return run;
  }

  private pushEvent(run: InternalRun, event: Omit<RunEvent, "at">): void {
    run.events.push({
      at: new Date().toISOString(),
      ...event,
      message: event.message === undefined ? undefined : trimEventMessage(event.message),
    });
    this.touch(run);
  }

  private touch(run: InternalRun): void {
    run.updatedAtMs = Date.now();
  }
}

export function selectHarnessIds(
  harnessId: string | undefined,
  mode: RunMode,
  plan: RoutePlan,
): string[] {
  if (harnessId) {
    return [harnessId];
  }

  if (mode === "parallel") {
    return plan.candidates;
  }

  if (mode === "single") {
    return plan.selected ? [plan.selected] : [];
  }

  if (plan.parallelSuggested) {
    return plan.candidates.slice(0, AUTO_MODE_MAX_HARNESSES);
  }

  return plan.selected ? [plan.selected] : [];
}

/** compare true with maxOutputChars 0 would start Compare with no text. */
export function assertCompareHasOutput(compareMode: RunCompareMode, maxOutputChars: number | undefined): void {
  if (compareMode === true && maxOutputChars === 0) {
    throw new Error("compare true needs worker output, and maxOutputChars 0 passes none to Compare. Use a positive maxOutputChars, or compare false.");
  }
}

export function shouldPlanCompare(
  compareMode: RunCompareMode,
  compareSuggested: boolean,
  selectedHarnessCount: number,
): boolean {
  if (selectedHarnessCount < 2) {
    return false;
  }

  if (compareMode === true) {
    return true;
  }

  if (compareMode === false) {
    return false;
  }

  return compareSuggested;
}

function eventFromTask(task: TaskView): Omit<RunEvent, "at"> {
  if (task.status === "succeeded") {
    return {
      type: "task-succeeded",
      taskId: task.id,
      harnessId: task.harnessId,
      message: `${task.harnessName} succeeded.`,
      elapsedMs: task.elapsedMs,
      remainingMs: task.remainingMs,
    };
  }

  if (task.status === "cancelled") {
    return {
      type: "task-cancelled",
      taskId: task.id,
      harnessId: task.harnessId,
      message: `${task.harnessName} was cancelled.`,
      elapsedMs: task.elapsedMs,
      remainingMs: task.remainingMs,
    };
  }

  return {
    type: "task-failed",
    taskId: task.id,
    harnessId: task.harnessId,
    message: `${task.harnessName} ended with status ${task.status}.`,
    elapsedMs: task.elapsedMs,
    remainingMs: task.remainingMs,
  };
}

function taskOutputText(task: TaskView): string {
  return taskAnswerText(task);
}

function hasComparableOutput(task: TaskView): boolean {
  return taskOutputText(task).length > 0;
}

function formatTaskOutputs(tasks: TaskView[]): string {
  if (tasks.length === 1) {
    return taskOutputText(tasks[0]);
  }

  return tasks
    .map((task) =>
      [
        `## ${task.harnessName} (${task.id})`,
        taskOutputText(task) || "(no output)",
      ].join("\n\n")
    )
    .join("\n\n");
}

function compareWasExpected(run: InternalRun): boolean {
  return run.compareMode === true ||
    (run.compareMode === "auto" && run.plan.compareSuggested);
}

function safeDiagnoseTasks(tasks: TaskView[]): TaskDiagnosis | undefined {
  try {
    return diagnoseTasks(tasks);
  } catch {
    return undefined;
  }
}

function isTaskView(task: TaskView | undefined): task is TaskView {
  return Boolean(task);
}

function isRunningTask(task: TaskView | undefined): task is TaskView {
  return task?.status === "running";
}

function compareTaskIds(compare: CompareView | undefined): string[] {
  if (!compare) {
    return [];
  }

  return [
    ...new Set([
      compare.judgeTaskId,
      compare.advisorTaskId,
      compare.synthesizerTaskId,
    ].filter((taskId): taskId is string => Boolean(taskId))),
  ];
}

function validateRunAdvisorAliases(input: RunStartInput): void {
  validateRunAliasPair(
    "advisorHarnessId",
    input.advisorHarnessId,
    "synthesizerHarnessId",
    input.synthesizerHarnessId,
  );
  validateRunAliasPair(
    "advisorModel",
    input.advisorModel,
    "synthesizerModel",
    input.synthesizerModel,
  );
}

function validateRunAliasPair(
  preferredName: string,
  preferredValue: string | undefined,
  legacyName: string,
  legacyValue: string | undefined,
): void {
  if (
    preferredValue !== undefined &&
    legacyValue !== undefined &&
    preferredValue !== legacyValue
  ) {
    throw new Error(
      `Conflicting Run fields: ${preferredName} and deprecated ${legacyName}.`,
    );
  }
}

function isTerminalRun(run: InternalRun): boolean {
  return (
    run.status === "succeeded" ||
    run.status === "failed" ||
    run.status === "cancelled"
  );
}

function isRunStatus(run: InternalRun, status: RunStatus): boolean {
  return run.status === status;
}

async function settleWithDeadline(
  settled: Promise<void>,
  timeoutMs?: number,
): Promise<void> {
  if (timeoutMs === undefined) {
    await settled;
    return;
  }

  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    void settled.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
import type { InstallationReport } from "./installation";
