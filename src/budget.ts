import { comparePromptLimit, MAX_PROMPT_ANALYSIS_CHARS, MAX_PROMPT_CANDIDATE_CHARS } from "./compare";
import { findHarnessAdapter, withInputGuidance } from "./harnesses";

export type BudgetLimits = {
  maxEstimatedInputTokens?: number;
  maxChildTasks?: number;
};

export type BudgetSubscriptionLimitCheck = {
  harnessId: string;
  status: "known" | "unknown";
  message: string;
};

export type BudgetEstimate = {
  selectedHarnessCount: number;
  selectedHarnessIds: string[];
  comparePlanned: boolean;
  maxOutputCharsPerCandidate: number;
  estimatedPromptTokensPerTask: number;
  estimatedChildTaskInputTokens: number;
  estimatedCompareInputTokens: number;
  estimatedTotalInputTokens: number;
  tokenEstimateRatio: string;
  assumptions: string[];
  subscriptionLimitChecks: BudgetSubscriptionLimitCheck[];
};

export type BudgetCheck = {
  estimate: BudgetEstimate;
  limits?: BudgetLimits;
  exceeded: boolean;
  issues: string[];
};

export type EstimateRunBudgetInput = {
  prompt: string;
  selectedHarnessIds: string[];
  comparePlanned: boolean;
  maxOutputChars?: number;
};

export type EstimateTaskBatchBudgetInput = {
  tasks: {
    prompt: string;
    harnessId: string;
  }[];
  comparePlanned: boolean;
  maxOutputChars?: number;
};

export type EstimateCompareBudgetInput = {
  prompt: string;
  taskCandidateCount: number;
  /** Number of response candidates. Each adds a JSON envelope to the prompts. */
  responseCandidateCount?: number;
  /** Characters the response candidates add: text, label, and metadata, each
   * within its prompt cap (see comparePromptResponseChars). */
  responseCandidateChars: number;
  judgeHarnessId?: string;
  advisorHarnessId?: string;
  /** @deprecated Use advisorHarnessId. */
  synthesizerHarnessId?: string;
  maxOutputChars?: number;
};

const CHARS_PER_TOKEN = 4;
export const DEFAULT_COMPARE_MAX_OUTPUT_CHARS = 80_000;
const COMPARE_JUDGE_OVERHEAD_CHARS = 2_600;
// Includes the recipient notes schema and evidence/uncertainty instructions.
const COMPARE_ADVISOR_OVERHEAD_CHARS = 3_600;
// JSON encoding escapes newlines, quotes, and backslashes in candidate text.
const COMPARE_JSON_EXPANSION = 1.1;
// Source ID, label, metadata, keys, and indentation of one task candidate,
// and the marker of a clipped one.
const COMPARE_CANDIDATE_ENVELOPE_CHARS = 360;
const NATIVE_SKILL_PROMPT_OVERHEAD_CHARS = 220;
// Reserve covers execution allowances and recipient notes guidance for workers.
const EXECUTION_NOTICE_OVERHEAD_CHARS = 2_400;

export function estimateRunBudget(
  input: EstimateRunBudgetInput,
  findAdapter = findHarnessAdapter,
): BudgetEstimate {
  const selectedHarnessIds = [...new Set(input.selectedHarnessIds)];
  const selectedHarnessCount = selectedHarnessIds.length;
  const maxOutputCharsPerCandidate = compareCandidateChars(input.maxOutputChars);
  const estimatedChildTaskInputTokens = selectedHarnessIds.reduce((total, id) =>
    total + estimateTokensFromChars(
      withInputGuidance(input.prompt, findAdapter(id)).length + NATIVE_SKILL_PROMPT_OVERHEAD_CHARS + EXECUTION_NOTICE_OVERHEAD_CHARS,
    ), 0);
  const estimatedPromptTokensPerTask = selectedHarnessCount === 0 ? 0
    : Math.ceil(estimatedChildTaskInputTokens / selectedHarnessCount);
  const estimatedCompareInputTokens = input.comparePlanned
    ? estimateCompareInputTokens({
      promptChars: input.prompt.length,
      candidateChars: selectedHarnessCount * maxOutputCharsPerCandidate,
      candidateCount: selectedHarnessCount,
    })
    : 0;

  return {
    selectedHarnessCount,
    selectedHarnessIds,
    comparePlanned: input.comparePlanned,
    maxOutputCharsPerCandidate,
    estimatedPromptTokensPerTask,
    estimatedChildTaskInputTokens,
    estimatedCompareInputTokens,
    estimatedTotalInputTokens:
      estimatedChildTaskInputTokens + estimatedCompareInputTokens,
    tokenEstimateRatio: `1 token ~= ${CHARS_PER_TOKEN} characters`,
    assumptions: [
      "Budgeting is a preflight input-token estimate, not a provider bill.",
      "Child-task estimates include the user prompt, applicable media input guidance, an execution notice reserve, and Ennodia skill pointer; harness system prompts, file reads, tool calls, and provider-side context are excluded and can make real usage higher.",
      "Output tokens, tool calls, cache behavior, and provider pricing are not known before a run starts.",
      compareEstimateAssumption(),
      "Subscription quota checks use supported CLI/API surfaces only; Ennodia does not inspect private account pages or provider-private APIs.",
    ],
    subscriptionLimitChecks: selectedHarnessIds.map(subscriptionLimitCheck),
  };
}

export function estimateTaskBatchBudget(
  input: EstimateTaskBatchBudgetInput,
  findAdapter = findHarnessAdapter,
): BudgetEstimate {
  const tasks = input.tasks;
  const selectedHarnessIds = tasks.map((task) => task.harnessId);
  const selectedHarnessCount = selectedHarnessIds.length;
  const uniqueHarnessIds = [...new Set(selectedHarnessIds)];
  const maxOutputCharsPerCandidate = compareCandidateChars(input.maxOutputChars);
  const perTaskTokenEstimates = tasks.map((task) =>
    estimateTokensFromChars(withInputGuidance(task.prompt, findAdapter(task.harnessId)).length + NATIVE_SKILL_PROMPT_OVERHEAD_CHARS + EXECUTION_NOTICE_OVERHEAD_CHARS)
  );
  const estimatedChildTaskInputTokens = perTaskTokenEstimates.reduce(
    (total, tokens) => total + tokens,
    0,
  );
  const estimatedPromptTokensPerTask = selectedHarnessCount === 0
    ? 0
    : Math.ceil(estimatedChildTaskInputTokens / selectedHarnessCount);
  const estimatedCompareInputTokens = input.comparePlanned
    ? estimateCompareInputTokens({
      promptChars: tasks.reduce((total, task) => total + task.prompt.length, 0),
      candidateChars: selectedHarnessCount * maxOutputCharsPerCandidate,
      candidateCount: selectedHarnessCount,
    })
    : 0;

  return {
    selectedHarnessCount,
    selectedHarnessIds,
    comparePlanned: input.comparePlanned,
    maxOutputCharsPerCandidate,
    estimatedPromptTokensPerTask,
    estimatedChildTaskInputTokens,
    estimatedCompareInputTokens,
    estimatedTotalInputTokens:
      estimatedChildTaskInputTokens + estimatedCompareInputTokens,
    tokenEstimateRatio: `1 token ~= ${CHARS_PER_TOKEN} characters`,
    assumptions: [
      "Budgeting is a preflight input-token estimate, not a provider bill.",
      "Task-batch estimates count one child task per resolved slice and harness.",
      "estimatedPromptTokensPerTask is the average across slices because slice prompts can differ.",
      "Child-task estimates include slice prompts, applicable media input guidance, an execution notice reserve, and Ennodia skill pointers; harness system prompts, file reads, tool calls, and provider-side context are excluded and can make real usage higher.",
      "Output tokens, tool calls, cache behavior, and provider pricing are not known before a run starts.",
      compareEstimateAssumption(),
      "Subscription quota checks use supported CLI/API surfaces only; Ennodia does not inspect private account pages or provider-private APIs.",
    ],
    subscriptionLimitChecks: uniqueHarnessIds.map(subscriptionLimitCheck),
  };
}

export function estimateCompareBudget(
  input: EstimateCompareBudgetInput,
): BudgetEstimate {
  const advisorHarnessId = resolveCompareAdvisorHarnessId(input);
  const maxOutputCharsPerCandidate = compareCandidateChars(input.maxOutputChars);
  const selectedHarnessIds = [
    ...new Set(
      [input.judgeHarnessId, advisorHarnessId ?? input.judgeHarnessId]
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const compareTaskCount = 2;
  const taskCandidateChars = input.taskCandidateCount *
    maxOutputCharsPerCandidate;
  const responseCandidateChars = Math.max(0, input.responseCandidateChars);
  const candidateChars = taskCandidateChars + responseCandidateChars;
  const estimatedCompareInputTokens = estimateCompareInputTokens({
    promptChars: input.prompt.length,
    candidateChars,
    candidateCount: input.taskCandidateCount + (input.responseCandidateCount ?? 0),
  });

  return {
    selectedHarnessCount: compareTaskCount,
    selectedHarnessIds,
    comparePlanned: true,
    maxOutputCharsPerCandidate,
    estimatedPromptTokensPerTask: 0,
    estimatedChildTaskInputTokens: 0,
    estimatedCompareInputTokens,
    estimatedTotalInputTokens: estimatedCompareInputTokens,
    tokenEstimateRatio: `1 token ~= ${CHARS_PER_TOKEN} characters`,
    assumptions: [
      "Budgeting is a preflight input-token estimate, not a provider bill.",
      "Direct Compare starts one Judge task and one Result Advisor task.",
      `Task candidates are estimated at the lower of maxOutputChars and ${MAX_PROMPT_CANDIDATE_CHARS} characters. Response candidates count their text, label, and metadata, each up to its prompt cap.`,
      compareEstimateAssumption(),
      "Output tokens, tool calls, cache behavior, and provider pricing are not known before a run starts.",
      "Subscription quota checks use supported CLI/API surfaces only; Ennodia does not inspect private account pages or provider-private APIs.",
    ],
    subscriptionLimitChecks: selectedHarnessIds.map(subscriptionLimitCheck),
  };
}

export function assertBudgetWithinLimits(budget: BudgetCheck): void {
  if (budget.exceeded) {
    throw new Error(`Budget limit exceeded: ${budget.issues.join(" ")}`);
  }
}

export function checkBudgetLimits(
  estimate: BudgetEstimate,
  limits?: BudgetLimits,
): BudgetCheck {
  const issues: string[] = [];

  if (
    limits?.maxChildTasks !== undefined &&
    estimate.selectedHarnessCount > limits.maxChildTasks
  ) {
    issues.push(
      `Selected ${estimate.selectedHarnessCount} child task(s), above maxChildTasks ${limits.maxChildTasks}.`,
    );
  }

  if (
    limits?.maxEstimatedInputTokens !== undefined &&
    estimate.estimatedTotalInputTokens > limits.maxEstimatedInputTokens
  ) {
    issues.push(
      `Estimated ${estimate.estimatedTotalInputTokens} input token(s), above maxEstimatedInputTokens ${limits.maxEstimatedInputTokens}.`,
    );
  }

  return {
    estimate,
    limits,
    exceeded: issues.length > 0,
    issues,
  };
}

/** Upper bound for the Judge and Advisor prompts. Each prompt is clipped to
 * the platform limit, and the original prompt to a quarter of it. The Advisor
 * prompt also carries the Judge analysis, up to its own cap. */
function estimateCompareInputTokens(input: {
  promptChars: number;
  candidateChars: number;
  candidateCount: number;
}): number {
  const { maxSize } = comparePromptLimit();
  const body = Math.min(input.promptChars, Math.floor(maxSize / 4)) +
    Math.ceil(input.candidateChars * COMPARE_JSON_EXPANSION) +
    input.candidateCount * COMPARE_CANDIDATE_ENVELOPE_CHARS;
  const analysisChars = Math.min(MAX_PROMPT_ANALYSIS_CHARS, Math.floor(maxSize / 4));
  const judgeChars = Math.min(maxSize, body + COMPARE_JUDGE_OVERHEAD_CHARS) + EXECUTION_NOTICE_OVERHEAD_CHARS;
  const advisorChars = Math.min(maxSize, body + COMPARE_ADVISOR_OVERHEAD_CHARS + analysisChars) +
    EXECUTION_NOTICE_OVERHEAD_CHARS;

  return estimateTokensFromChars(judgeChars) +
    estimateTokensFromChars(advisorChars);
}

function compareEstimateAssumption(): string {
  const { maxSize, unit } = comparePromptLimit();
  return `Compare estimates count each candidate at up to ${MAX_PROMPT_CANDIDATE_CHARS} characters, the most one prompt shows, plus 10% for JSON encoding. Each Judge or Advisor prompt is at most ${maxSize} ${unit}, and the Advisor estimate reserves up to ${MAX_PROMPT_ANALYSIS_CHARS} characters for the Judge analysis.`;
}

function resolveCompareAdvisorHarnessId(
  input: EstimateCompareBudgetInput,
): string | undefined {
  if (
    input.advisorHarnessId !== undefined &&
    input.synthesizerHarnessId !== undefined &&
    input.advisorHarnessId !== input.synthesizerHarnessId
  ) {
    throw new Error(
      "Conflicting Compare fields: advisorHarnessId and deprecated synthesizerHarnessId.",
    );
  }

  return input.advisorHarnessId ?? input.synthesizerHarnessId;
}

function estimateTokensFromChars(chars: number): number {
  if (chars <= 0) {
    return 0;
  }

  return Math.ceil(chars / CHARS_PER_TOKEN);
}

function compareCandidateChars(maxOutputChars: number | undefined): number {
  return Math.min(
    maxOutputChars ?? DEFAULT_COMPARE_MAX_OUTPUT_CHARS,
    MAX_PROMPT_CANDIDATE_CHARS,
  );
}

function subscriptionLimitCheck(harnessId: string): BudgetSubscriptionLimitCheck {
  switch (harnessId) {
    case "claude-code":
      return {
        harnessId,
        status: "unknown",
        message:
          "Claude Code exposes per-run budget controls, but Ennodia does not read account subscription quota through a supported local surface yet.",
      };
    case "opencode":
      return {
        harnessId,
        status: "unknown",
        message:
          "OpenCode can report usage statistics, but Ennodia does not infer subscription quota from provider-private account state.",
      };
    case "antigravity":
      return {
        harnessId,
        status: "unknown",
        message:
          "Antigravity exposes installed model choices, but no supported local quota surface is implemented in Ennodia yet.",
      };
    default:
      return {
        harnessId,
        status: "unknown",
        message:
          "No supported local subscription-limit check is implemented for this harness yet.",
      };
  }
}
