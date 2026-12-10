import { z } from "zod";
import {
  checkBudgetLimits,
  estimateTaskBatchBudget,
  type BudgetCheck,
  type BudgetLimits,
} from "./budget";
import type { HarnessAdapter, HarnessDiscovery } from "./harnesses";
import type { RoutePlan } from "./planner";
import type { RouteCategory } from "./priority";
import type { TaskView } from "./tasks";

export type CompositionalSliceInput = {
  id?: string;
  title?: string;
  prompt: string;
  category?: RouteCategory;
  harnessId?: string;
  model?: string;
  skillIds?: string[];
};

export const compositionalSliceSchema: z.ZodType<CompositionalSliceInput> = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .optional()
      .describe(
        "Optional stable slice ID returned with the started task. Must be unique when supplied.",
      ),
    title: z
      .string()
      .trim()
      .min(1)
      .max(160)
      .optional()
      .describe("Optional short human-readable label for this slice."),
    prompt: z
      .string()
      .min(1)
      .describe("Focused task prompt for this slice."),
    category: z
      .enum(["code", "research", "browser", "image", "general"])
      .optional()
      .describe(
        "Optional caller-provided route category for this slice. When supplied, Ennodia skips keyword classification.",
      ),
    harnessId: z
      .string()
      .optional()
      .describe(
        "Optional harness ID for this slice. Omit to let Ennodia plan this slice independently.",
      ),
    model: z
      .string()
      .optional()
      .describe(
        "Optional model override for this slice, passed only to harnesses that support model selection.",
      ),
    skillIds: z
      .array(z.string())
      .optional()
      .describe(
        "Optional installed native skill IDs for this slice. When present, this replaces the batch-level skillIds; use an empty list to run this slice without requested skills.",
      ),
  })
  .describe("One focused unit of compositional work.");

export type ResolvedCompositionalSlice = {
  index: number;
  id: string;
  title?: string;
  prompt: string;
  category?: RouteCategory;
  harnessId: string;
  model?: string;
  skillIds: string[];
  plan: RoutePlan;
};

export type CompositionalSliceSummary = {
  index: number;
  sliceId: string;
  sliceTitle?: string;
  harnessId: string;
  model?: string;
  skillIds: string[];
  routeCategory: RoutePlan["category"];
  routeReasons: string[];
  routeCandidates: string[];
};

export type CompositionalCompareNext = {
  prompt: string;
  taskIds: string[];
  maxOutputChars?: number;
};

export type CompositionalTaskSnapshot = {
  id: string;
  harnessId: string;
  harnessName: string;
  status: TaskView["status"];
  elapsedMs: number;
  remainingMs: number | null;
  etaConfidence: TaskView["etaConfidence"];
  stdoutChars: number;
  stderrChars: number;
  outputTruncated?: boolean;
  captureTruncated?: boolean;
  finalMessageChars?: number;
  finalMessage?: string;
  stdout?: string;
  stderr?: string;
};

export type CompositionalStatusView = {
  requestedTaskIds: string[];
  missingTaskIds: string[];
  readyTaskIds: string[];
  runningTaskIds: string[];
  failedTaskIds: string[];
  cancelledTaskIds: string[];
  emptySucceededTaskIds: string[];
  truncatedTaskIds: string[];
  compareReady: boolean;
  counts: {
    requested: number;
    known: number;
    ready: number;
    running: number;
    failed: number;
    cancelled: number;
    emptySucceeded: number;
    truncated: number;
    missing: number;
  };
  tasks: CompositionalTaskSnapshot[];
  compareNext?: CompositionalCompareNext;
};

export function assertUniqueSliceIds(
  slices: CompositionalSliceInput[],
): void {
  if (slices.length === 0) throw new Error("At least one compositional slice is required.");
  const seen = new Set<string>();

  for (const slice of slices) {
    if (!slice.id) {
      continue;
    }

    if (seen.has(slice.id)) {
      throw new Error(`Duplicate compositional slice ID: ${slice.id}`);
    }

    seen.add(slice.id);
  }
}

export function resolveCompositionalSlices(
  originalPrompt: string,
  slices: CompositionalSliceInput[],
  harnesses: HarnessDiscovery[],
  planRoute: (
    prompt: string,
    harnesses: HarnessDiscovery[],
    options?: { category?: RouteCategory },
  ) => RoutePlan,
  batchSkillIds: string[] = [],
): ResolvedCompositionalSlice[] {
  const ids = sliceIds(slices);
  return slices.map((slice, index) => {
    const plan = planRoute(slice.prompt, harnesses, {
      category: slice.category,
    });
    const harnessId = slice.harnessId ?? plan.selected;

    if (!harnessId) {
      throw new Error(`No runnable harness was found for slice ${index + 1}.`);
    }

    return {
      index,
      id: ids[index]!,
      title: slice.title,
      prompt: compositionalPrompt(originalPrompt, slice, index),
      category: slice.category,
      harnessId,
      model: slice.model,
      skillIds: uniqueSkillIds(
        slice.skillIds === undefined ? batchSkillIds : slice.skillIds,
      ),
      plan,
    };
  });
}

/** A slice without an ID gets slice-<position>. When a caller already used
 * that ID for another slice, the generated one gets a suffix instead. */
function sliceIds(slices: CompositionalSliceInput[]): string[] {
  const used = new Set(slices.flatMap((slice) => slice.id ? [slice.id] : []));
  return slices.map((slice, index) => {
    if (slice.id) return slice.id;
    let id = `slice-${index + 1}`;
    for (let suffix = 2; used.has(id); suffix++) id = `slice-${index + 1}-${suffix}`;
    used.add(id);
    return id;
  });
}

export function compositionalSliceSummaries(
  slices: ResolvedCompositionalSlice[],
): CompositionalSliceSummary[] {
  return slices.map((slice) => ({
    index: slice.index,
    sliceId: slice.id,
    sliceTitle: slice.title,
    harnessId: slice.harnessId,
    model: slice.model,
    skillIds: slice.skillIds,
    routeCategory: slice.plan.category,
    routeReasons: slice.plan.reasons,
    routeCandidates: slice.plan.candidates,
  }));
}

function uniqueSkillIds(skillIds: string[]): string[] {
  return [...new Set(skillIds)];
}

export function estimateCompositionalBudget(
  slices: ResolvedCompositionalSlice[],
  includeCompareEstimate: boolean,
  maxOutputChars: number | undefined,
  budget: BudgetLimits | undefined,
  findAdapter?: (id: string) => HarnessAdapter | undefined,
): BudgetCheck {
  return checkBudgetLimits(
    estimateTaskBatchBudget({
      tasks: slices.map((slice) => ({
        prompt: slice.prompt,
        harnessId: slice.harnessId,
      })),
      comparePlanned: includeCompareEstimate,
      maxOutputChars,
    }, findAdapter),
    budget,
  );
}

export function uniqueTaskIds(taskIds: string[]): string[] {
  return [...new Set(taskIds.map((id) => id.trim()).filter(Boolean))];
}

export function summarizeCompositionalTasks(input: {
  requestedTaskIds: string[];
  tasks: TaskView[];
  prompt?: string;
  minSuccessfulTasksForCompare?: number;
  includeOutput?: boolean;
  maxOutputChars?: number;
}): CompositionalStatusView {
  const tasks = input.tasks;
  const knownIds = new Set(tasks.map((task) => task.id));
  const missingTaskIds = input.requestedTaskIds.filter((taskId) =>
    !knownIds.has(taskId)
  );
  const readyTaskIds = tasks
    .filter((task) => task.status === "succeeded" && !task.captureTruncated && hasTaskEvidence(task))
    .map((task) => task.id);
  const runningTaskIds = tasks
    .filter((task) => task.status === "running")
    .map((task) => task.id);
  const failedTaskIds = tasks
    .filter((task) => task.status === "failed")
    .map((task) => task.id);
  const cancelledTaskIds = tasks
    .filter((task) => task.status === "cancelled")
    .map((task) => task.id);
  const emptySucceededTaskIds = tasks
    .filter((task) => task.status === "succeeded" && !hasTaskEvidence(task))
    .map((task) => task.id);
  const truncatedTaskIds = tasks.filter(task => task.captureTruncated).map(task => task.id);
  // Compare covers every shard. One that is still running would be left out.
  const compareReady = runningTaskIds.length === 0 &&
    readyTaskIds.length >= (input.minSuccessfulTasksForCompare ?? 2);

  return {
    requestedTaskIds: input.requestedTaskIds,
    missingTaskIds,
    readyTaskIds,
    runningTaskIds,
    failedTaskIds,
    cancelledTaskIds,
    emptySucceededTaskIds,
    truncatedTaskIds,
    compareReady,
    counts: {
      requested: input.requestedTaskIds.length,
      known: tasks.length,
      ready: readyTaskIds.length,
      running: runningTaskIds.length,
      failed: failedTaskIds.length,
      cancelled: cancelledTaskIds.length,
      emptySucceeded: emptySucceededTaskIds.length,
      truncated: truncatedTaskIds.length,
      missing: missingTaskIds.length,
    },
    tasks: tasks.map((task) => ({
      id: task.id,
      harnessId: task.harnessId,
      harnessName: task.harnessName,
      status: task.status,
      elapsedMs: task.elapsedMs,
      remainingMs: task.remainingMs,
      etaConfidence: task.etaConfidence,
      stdoutChars: task.stdoutChars,
      stderrChars: task.stderrChars,
      outputTruncated: task.outputTruncated,
      captureTruncated: task.captureTruncated,
      finalMessageChars: task.finalMessageChars,
      finalMessage: input.includeOutput ? task.finalMessage : undefined,
      stdout: input.includeOutput ? task.stdout : undefined,
      stderr: input.includeOutput ? task.stderr : undefined,
    })),
    // maxOutputChars here limits this view. It is not a Compare setting, so
    // it stays out of the ready-made Compare arguments.
    compareNext: input.prompt && compareReady
      ? {
        prompt: input.prompt,
        taskIds: readyTaskIds,
      }
      : undefined,
  };
}

function compositionalPrompt(
  originalPrompt: string,
  slice: CompositionalSliceInput,
  index: number,
): string {
  const lines = [
    "ENNODIA_COMPOSITIONAL_SLICE",
    "",
    "You are one focused shard in a larger Ennodia review.",
    "Stay inside this slice. Keep the answer compact enough for a later Compare pass.",
    "",
    "Overall task:",
    originalPrompt,
    "",
    `Slice ${index + 1}${slice.id ? ` (${slice.id})` : ""}:${
      slice.title ? ` ${slice.title}` : ""
    }`,
    slice.prompt,
  ];

  return lines.join("\n");
}

function hasTaskEvidence(task: TaskView): boolean {
  return task.hasOutput ?? Boolean(task.finalMessage?.trim() ||
    task.finalMessageChars || task.stdoutChars || task.stderrChars);
}
