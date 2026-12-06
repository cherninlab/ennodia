import { pragmaticSchema } from "./pragmatic";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { compositionalSliceSchema } from "./compositional";
import {
  createDefaultEnnodiaCore,
  type EnnodiaCore,
  type EnnodiaCoreShutdownOptions,
} from "./core";
import { renderPlanMermaid } from "./planner";
import { formatHarnessPriorityList } from "./priority";
import { ENNODIA_VERSION } from "./version";
import { REASONING_EFFORTS, sessionContinuationHarnessIds, type HarnessDiscovery } from "./harnesses";
import { DEFAULT_HISTORY_SUMMARY_ANSWER_CHARS, summarizeHistorySnapshot } from "./history";
import { HarnessReadinessError, harnessAttention, type HarnessAttention } from "./readiness";
import type { InstallationReport } from "./installation";
import { ACCESS_TEXT, HARNESS_GUIDE_URL, INSTALL_GUIDE_URL, MCP_APP_MIME_TYPE, SETUP_APP_HTML, SETUP_APP_TOOL_META, SETUP_APP_URI, accessRank, type AccessKey } from "./setup-app";

const defaultCore = createDefaultEnnodiaCore();
const comparePriorityText = formatHarnessPriorityList();
const sessionContinuationText = sessionContinuationHarnessIds().join(", ");

const categorySchema = z
  .enum(["code", "research", "browser", "image", "general"])
  .describe(
    "Optional caller-provided route category. Pass this when you know the task category; Ennodia then skips keyword classification.",
  );

const reasoningEffortSchema = z
  .enum(REASONING_EFFORTS)
  .describe(
    "Codex-only: optional reasoning effort for a Codex worker. Other harnesses reject this setting; omit for non-Codex harnesses.",
  );

const budgetSchema = z
  .object({
    maxEstimatedInputTokens: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Fail before starting if the estimated run input tokens exceed this value.",
      ),
    maxChildTasks: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Fail before starting if routing selects more child harness tasks than this value.",
      ),
  })
  .describe("Optional preflight budget limits for an Ennodia operation.");

export type EnnodiaShutdownOptions = EnnodiaCoreShutdownOptions;

/** Every tool definition is loaded into each session of every agent that
 * has Ennodia configured, even when Ennodia is never called. The core set
 * covers handing work to one agent or a team, Compare, waiting, and
 * cancelling. The full set adds raw tasks, compositional slices, Plan
 * Advisor, budget estimates, and skill installation. */
export const CORE_TOOL_NAMES: readonly string[] = [
  "ennodia_run",
  "ennodia_get_run",
  "ennodia_cancel_run",
  "ennodia_list_harnesses",
  "ennodia_setup",
  "ennodia_check_harnesses",
  "ennodia_list_skills",
  "ennodia_history",
];

/** Clients such as Codex run read-only tools without an approval prompt,
 * so polling a run never stops for approval. Tools that start agents reach
 * model providers, and their workers can change files when the caller allows
 * it, so they claim neither read-only nor harmless. */
export function toolAnnotations(name: string): { readOnlyHint: boolean; openWorldHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean } {
  if (/^ennodia_(?:list_|get_|history$|plan$|estimate_|setup$)/.test(name)) return { readOnlyHint: true, openWorldHint: false };
  if (name.startsWith("ennodia_cancel_")) return { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  if (name === "ennodia_install_skills") return { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  return { readOnlyHint: false, openWorldHint: true };
}

export const TOOL_SETS = ["core", "all"] as const;
export type ToolSet = (typeof TOOL_SETS)[number];

export type EnnodiaServerOptions = {
  /** Defaults to "core". */
  tools?: ToolSet;
};

export function createEnnodiaServer(
  core: EnnodiaCore = defaultCore,
  options: EnnodiaServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: "ennodia",
    version: ENNODIA_VERSION,
  }, { instructions: serverInstructions(core.getInstallation?.()) });

  // Keep each registration, so the core set can drop the others below, and
  // add the annotations that tell clients which calls only read.
  const registered = new Map<string, RegisteredTool>();
  const registerTool = server.registerTool.bind(server) as (name: string, config: { annotations?: object }, ...rest: unknown[]) => RegisteredTool;
  server.registerTool = ((name: string, config: { annotations?: object }, ...rest: unknown[]) => {
    const handler = rest[rest.length - 1] as (...args: unknown[]) => Promise<unknown>;
    rest[rest.length - 1] = async (...args: unknown[]) => {
      try { return await handler(...args); }
      catch (error) {
        if (error instanceof HarnessReadinessError) {
          const installation = core.getInstallation?.();
          return { ...jsonResult({ error: error.message, installation, actionRequired: error.actionRequired, coverage: { started: 0 } }), isError: true };
        }
        throw error;
      }
    };
    const tool = registerTool(name, { ...config, annotations: { ...toolAnnotations(name), ...config.annotations } }, ...rest);
    registered.set(name, tool);
    return tool;
  }) as McpServer["registerTool"];

  server.registerTool(
    "ennodia_list_harnesses",
    {
      title: "List Ennodia harnesses",
      description:
        "Discover supported agents and cached readiness for routing. Do not summarize it for the user; for setup or status requests call ennodia_setup. Read inputGuidance before media work.",
      inputSchema: {
        refresh: z
          .boolean()
          .default(false)
          .describe(
            "Re-scan available harnesses instead of returning the short-lived discovery cache.",
          ),
      },
    },
    async ({ refresh }) => jsonResult(await core.listHarnesses({ refresh })),
  );

  // Read-only, so clients such as Codex show setup without an approval prompt.
  server.registerTool("ennodia_setup", {
    title: "Show Ennodia setup",
    description: "Show the user Ennodia's agents: each agent's status and the exact fix for blocked ones. Refreshes native sign-in status without model requests. Hosts that render MCP Apps show a card with check buttons; others get a Markdown panel to show the user.",
    _meta: SETUP_APP_TOOL_META,
  }, async () => {
    const harnesses = await core.listHarnesses({ refresh: true });
    const installation = core.getInstallation?.(true);
    return setupResult({ installation, harnesses, actionRequired: harnessAttention(harnesses) }, harnesses, installation);
  });

  server.registerTool("ennodia_check_harnesses", {
    title: "Recheck or upgrade Ennodia harnesses",
    description: "Recheck selected harnesses and return compact diagnostics. Target affected harnessIds; unrelated blockers do not prevent work. verify makes an optional real model call; a timeout leaves access unverified and does not block tasks. upgrade runs supported updaters before rechecking. Never switch account/provider/model silently. Show a brief changed result; use ennodia_setup only when the user asks for the full setup view.",
    inputSchema: {
      harnessIds: z.array(z.string().min(1)).min(1).optional().describe("Harnesses to recheck. Omit for all installed harnesses."),
      model: z.string().min(1).optional().describe("Exact model to verify on the selected route."),
      cwd: z.string().optional().describe("Workspace identity for the readiness receipt; probes run in an empty temporary directory."),
      refresh: z.boolean().default(true).describe("Invalidate cached readiness and recheck native status."),
      verify: z.boolean().default(false).describe("Verify each selected route with a bounded real model request. Uses provider capacity."),
      upgrade: z.boolean().default(false).describe("Run supported updaters now, then rediscover and recheck. Deferred while Ennodia tasks are active."),
    },
  }, async input => {
    const result = await core.checkHarnesses(input);
    return jsonResult(result);
  });

  // Hosts that render MCP Apps show this card for the two tools above.
  // Other hosts ignore the resource and keep the Markdown panel.
  server.registerResource("ennodia-setup", SETUP_APP_URI, {
    title: "Ennodia setup",
    description: "Setup card for hosts that render MCP Apps.",
    mimeType: MCP_APP_MIME_TYPE,
  }, async () => ({ contents: [{ uri: SETUP_APP_URI, mimeType: MCP_APP_MIME_TYPE, text: SETUP_APP_HTML, _meta: { ui: { prefersBorder: true, permissions: { clipboardWrite: {} } } } }] }));

  server.registerTool(
    "ennodia_list_skills",
    {
      title: "List Ennodia skills",
      description:
        "Discover prompt-only skills from project, user, and built-in skill directories without returning full instruction text.",
      inputSchema: {
        cwd: z
          .string()
          .optional()
          .describe("Optional working directory to locate project-specific skills."),
      },
    },
    async ({ cwd }) => jsonResult(await core.listSkills(cwd)),
  );

  server.registerTool(
    "ennodia_install_skills",
    {
      title: "Install Ennodia skills",
      description:
        "Install bundled Ennodia Agent Skills into native harness skill directories. Defaults to dryRun so clients can inspect planned writes before applying them.",
      inputSchema: {
        skillIds: z
          .array(z.string())
          .optional()
          .describe(
            "Bundled skill IDs to install. Omit to install every bundled Ennodia skill.",
          ),
        harnessIds: z
          .array(z.enum(["codex", "claude-code", "opencode", "antigravity"]))
          .optional()
          .describe(
            "Native harness skill locations to install into. Omit to target Codex, Claude Code, OpenCode, and Antigravity.",
          ),
        scope: z
          .enum(["project", "user"])
          .default("project")
          .describe("Install into project-local or user-global skill directories."),
        cwd: z
          .string()
          .optional()
          .describe("Project directory used when scope is project."),
        overwrite: z
          .boolean()
          .default(false)
          .describe("Replace an existing skill folder at the target path."),
        dryRun: z
          .boolean()
          .default(true)
          .describe("Preview planned writes without copying files. Set false to install."),
      },
    },
    async (input) => jsonResult(await core.installSkills(input)),
  );

  server.registerTool(
    "ennodia_plan",
    {
      title: "Plan an Ennodia route",
      description:
        "Classify a prompt and preview the route Ennodia would take without starting any child process. Use before ennodia_run when you want to inspect routing.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("The task to classify and route."),
        category: categorySchema.optional(),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before planning."),
        includeMermaid: z
          .boolean()
          .default(true)
          .describe("Include the presentational Mermaid route diagram."),
      },
    },
    async ({ prompt, category, refresh, includeMermaid }) => {
      const plan = await core.plan(prompt, { category, refresh });
      return jsonResult(includeMermaid
        ? { ...plan, mermaid: renderPlanMermaid(plan) }
        : plan);
    },
  );

  server.registerTool(
    "ennodia_start_plan_advice",
    {
      title: "Start Ennodia Plan Advisor",
      description:
        "Ask one Advisor to propose a bounded team of harness, model, and skill assignments. This starts only the Advisor task: its output is strict, inert plan data that Ennodia validates and never executes automatically. Poll ennodia_get_plan_advice, then explicitly call ennodia_start_advised_plan with the returned digest.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("The work for which the Advisor should propose a team."),
        cwd: z
          .string()
          .optional()
          .describe(
            "Optional target working directory used only to discover available skills. The Advisor task runs in a separate empty temporary directory.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe(
            "Re-scan harnesses before freezing the Advisor inventory snapshot.",
          ),
        advisorHarnessId: z
          .string()
          .optional()
          .describe(
            `Harness to run the Plan Advisor. Omit to use the default priority: ${comparePriorityText}.`,
          ),
        advisorModel: z
          .string()
          .optional()
          .describe("Optional model override for the Plan Advisor task."),
        allowedHarnessIds: z
          .array(z.string().min(1))
          .min(1)
          .max(64)
          .optional()
          .describe(
            "Worker harness IDs the Advisor may select. Omit to allow every runnable public Ennodia adapter.",
          ),
        allowedModels: z
          .record(z.string().min(1), z.array(z.string().min(1)).max(128))
          .optional()
          .describe(
            "Exact caller-approved worker model IDs by harness. A model omitted by the Advisor uses that harness's default.",
          ),
        maxSlices: z
          .number()
          .int()
          .min(1)
          .max(64)
          .optional()
          .describe("Maximum explicit worker slices the Advisor may propose."),
        maxSkillsPerSlice: z
          .number()
          .int()
          .min(0)
          .max(64)
          .optional()
          .describe("Maximum installed native skills assigned to one slice."),
        maxTotalSkillAssignments: z
          .number()
          .int()
          .min(0)
          .max(1_024)
          .optional()
          .describe("Maximum skill assignments across the complete plan."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Timeout for the single Plan Advisor task in milliseconds, capped at one hour.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.startPlanAdvice(input)),
  );

  server.registerTool(
    "ennodia_list_plan_advice",
    {
      title: "List Ennodia plan advice",
      description:
        "List recent Plan Advisor requests started by this Ennodia MCP server process.",
      inputSchema: {
        includeProposal: z
          .boolean()
          .default(false)
          .describe("Include the untrusted model-authored proposal when available."),
        includePlan: z
          .boolean()
          .default(false)
          .describe("Include the validated inert execution plan when ready."),
        includeEvents: z
          .boolean()
          .default(false)
          .describe("Include bounded Plan Advisor event history."),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(25)
          .describe(
            "Maximum Plan Advisor events per item when includeEvents is true.",
          ),
      },
    },
    async (options) => jsonResult(core.listPlanAdvice(options)),
  );

  server.registerTool(
    "ennodia_get_plan_advice",
    {
      title: "Get Ennodia plan advice",
      description:
        "Inspect Plan Advisor status, validation issues, frozen inventory identity, proposal, validated plan, digest, budgets, events, and ETA. A plan can be launched only when status is ready. An authorized plan has status consumed and cannot run again.",
      inputSchema: {
        adviceId: z
          .string()
          .min(1)
          .describe("Plan advice ID returned by ennodia_start_plan_advice."),
        includeProposal: z
          .boolean()
          .default(true)
          .describe("Include the untrusted model-authored proposal when available."),
        includePlan: z
          .boolean()
          .default(true)
          .describe("Include the validated inert execution plan when ready."),
        includeEvents: z
          .boolean()
          .default(true)
          .describe("Include bounded Plan Advisor event history."),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(100)
          .describe("Maximum Plan Advisor events to include. Use 0 to omit events."),
      },
    },
    async ({ adviceId, ...options }) => {
      const advice = core.getPlanAdvice(adviceId, options);
      if (!advice) {
        throw new Error(`Unknown plan advice: ${adviceId}`);
      }

      return jsonResult(advice);
    },
  );

  server.registerTool(
    "ennodia_cancel_plan_advice",
    {
      title: "Cancel Ennodia plan advice",
      description: "Cancel a running Plan Advisor request and its Advisor task, or withdraw a ready plan so it can no longer be executed.",
      inputSchema: {
        adviceId: z
          .string()
          .min(1)
          .describe("Plan advice ID returned by ennodia_start_plan_advice."),
      },
    },
    async ({ adviceId }) => jsonResult(core.cancelPlanAdvice(adviceId)),
  );

  server.registerTool(
    "ennodia_start_advised_plan",
    {
      title: "Start an Ennodia advised plan",
      description:
        "Explicitly launch the exact validated worker plan from a ready Plan Advisor request. Ennodia re-checks the caller-supplied digest, current harness and skill inventory, caller allowlisted model assignments, and budget before starting the first worker task; any mismatch fails closed with zero launches. A plan is single-use after authorization. Provider model availability remains unverified until the harness runs.",
      inputSchema: {
        adviceId: z
          .string()
          .min(1)
          .describe("Ready plan advice ID returned by ennodia_start_plan_advice."),
        expectedPlanDigest: z
          .string()
          .min(1)
          .describe(
            "Exact planDigest returned by ennodia_get_plan_advice for explicit, stale-plan-safe execution.",
          ),
        cwd: z
          .string()
          .optional()
          .describe(
            "Working directory for worker tasks. Omit to reuse the directory whose skills were inventoried.",
          ),
        isolateCwd: z
          .boolean()
          .optional()
          .describe(
            "Run each worker against an ephemeral isolated copy of cwd so parallel writes cannot clobber each other. In Git repositories, copies tracked and unignored working-tree files only. Preserves safe in-tree relative symlinks and refuses symlinks escaping cwd before task spawn. The execution path is reported as the task cwd for traceability and deleted when the task becomes terminal.",
          ),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Per-worker timeout in milliseconds, capped at one hour.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.startAdvisedPlan(input)),
  );

  server.registerTool(
    "ennodia_estimate_budget",
    {
      title: "Estimate Ennodia budget",
      description:
        "Estimate the input-token budget for a planned Ennodia run and report whether optional limits would be exceeded before starting child tasks.",
      inputSchema: {
        model: z.string().optional().describe("Optional model override. Omit to use the selected harness default."),
        pragmatic: pragmaticSchema.optional(),
        prompt: z
          .string()
          .min(1)
          .describe("The user task to route and estimate."),
        category: categorySchema.optional(),
        harnessId: z
          .string()
          .optional()
          .describe(
            "Force one harness by ID for the estimate, such as opencode or claude-code.",
          ),
        mode: z
          .enum(["auto", "single", "parallel"])
          .default("auto")
          .describe(
            "auto estimates the three top-ranked runnable harnesses plus Compare (one harness when only one is runnable or for a native-audio probe); single estimates one selected harness; parallel estimates every candidate harness.",
          ),
        compare: z
          .union([z.literal("auto"), z.boolean()])
          .default("auto")
          .describe(
            "Whether the Judge + Result Advisor comparison should be included in the estimate. auto includes it when two or more harnesses are selected, except for a native-audio probe.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before planning the estimate."),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .optional()
          .describe(
            "Maximum characters from each successful task output assumed for Judge + Result Advisor input. Use 0 to estimate no Compare, as ennodia_run then skips it.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.estimateRun(input)),
  );

  server.registerTool(
    "ennodia_estimate_compositional_budget",
    {
      title: "Estimate compositional Ennodia budget",
      description:
        "Resolve focused compositional slices to harnesses and estimate child-task and later Judge + Result Advisor budget without starting child processes.",
      inputSchema: {
        pragmatic: pragmaticSchema.optional(),
        prompt: z
          .string()
          .min(1)
          .describe(
            "Overall task or question that every slice belongs to.",
          ),
        slices: z
          .array(compositionalSliceSchema)
          .min(1)
          .max(50)
          .describe(
            "Focused work slices. Each slice resolves to at most one child task.",
          ),
        cwd: z
          .string()
          .optional()
          .describe(
            "Optional working directory used to validate requested native skills.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before resolving slice routes."),
        skillIds: z
          .array(z.string())
          .optional()
          .describe(
            "Default installed native skill IDs for slices that omit slice.skillIds. A slice-level list, including [], replaces this default.",
          ),
        includeCompareEstimate: z
          .boolean()
          .default(true)
          .describe(
            "Include a later Judge + Result Advisor pass in the returned preflight budget estimate.",
          ),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .optional()
          .describe(
            "Maximum characters per successful slice output assumed for a later Judge + Result Advisor estimate.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.estimateCompositional(input)),
  );

  server.registerTool(
    "ennodia_start",
    {
      title: "Start an Ennodia task",
      description:
        "Start raw child harness tasks without a run-level Judge + Result Advisor pass. Use for debugging, direct harness calls, or manual comparison workflows; prefer ennodia_run for normal end-to-end use.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("The task to send to the selected local harness or harnesses. For native media, first read ennodia_list_harnesses inputGuidance, specify local paths and a harness/model, then verify one small sample before comparison. Ennodia sends text, not media attachments."),
        category: categorySchema.optional(),
        harnessId: z
          .string()
          .optional()
          .describe(
            "Force one harness by ID, such as codex or claude-code. Omit to let Ennodia pick from the plan.",
          ),
        mode: z
          .enum(["single", "parallel"])
          .default("single")
          .describe(
            "single starts the selected or top-ranked harness; parallel starts every planned candidate.",
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory for child harness commands."),
        isolateCwd: z
          .boolean()
          .optional()
          .describe(
            "Run each task against an ephemeral isolated copy of cwd instead of cwd itself. In Git repositories, copies tracked and unignored working-tree files only. Preserves safe in-tree relative symlinks and refuses symlinks escaping cwd before task spawn. The temporary copy is deleted when the task becomes terminal.",
          ),
        model: z
          .string()
          .optional()
          .describe("Optional model override passed through to harnesses that support it."),
        reasoningEffort: reasoningEffortSchema.optional(),
        nativeSubagents: z.literal("disabled").optional().describe("Codex-only: disable Codex built-in subagent tools for workers. Other harnesses reject this setting; omit for non-Codex harnesses. Does not block external commands or affect Judge/Advisor tasks."),
        nativeSandbox: z.enum(["read-only", "workspace-write"]).optional().describe("Codex-only: worker native sandbox. Defaults to read-only on every turn, including continuation. Request workspace-write only for authorized edits. Other harnesses reject this setting; omit for non-Codex harnesses."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Per-task timeout in milliseconds (default 600000 / 10 min, max 3600000). Omit to use the default; avoid values below 300000 for non-trivial code or review tasks.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before planning and starting tasks."),
        skillIds: z
          .array(z.string())
          .optional()
          .describe(
            "Installed native skill IDs to request from the selected harness. Returned metadata does not prove that the agent loaded the skill.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.startTasks(input)),
  );

  server.registerTool(
    "ennodia_start_compositional",
    {
      title: "Start compositional Ennodia tasks",
      description:
        "Start one focused child task per slice for compositional reviews. Poll the returned task IDs, then pass useful completed task IDs to ennodia_start_compare for a Judge + Result Advisor comparison.",
      inputSchema: {
        pragmatic: pragmaticSchema.optional(),
        prompt: z
          .string()
          .min(1)
          .describe(
            "Overall task or question that every slice belongs to.",
          ),
        slices: z
          .array(compositionalSliceSchema)
          .min(1)
          .max(50)
          .describe(
            "Focused work slices. Each slice starts at most one child task.",
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory for child harness commands."),
        isolateCwd: z
          .boolean()
          .optional()
          .describe(
            "Run each slice's task against an ephemeral isolated copy of cwd instead of cwd itself, so slices that write files cannot clobber each other. In Git repositories, copies tracked and unignored working-tree files only. Preserves safe in-tree relative symlinks and refuses symlinks escaping cwd before task spawn. The reported task cwd is an execution trace; its temporary directory is deleted when the task becomes terminal.",
          ),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Per-slice task timeout in milliseconds. Defaults to the task manager timeout and is capped at one hour.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before resolving slice routes."),
        skillIds: z
          .array(z.string())
          .optional()
          .describe(
            "Default installed native skill IDs for slices that omit slice.skillIds. A slice-level list, including [], replaces this default.",
          ),
        includeCompareEstimate: z
          .boolean()
          .default(true)
          .describe(
            "Include a later Judge + Result Advisor pass in the returned preflight budget estimate.",
          ),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .optional()
          .describe(
            "Maximum characters per successful slice output assumed for a later Judge + Result Advisor estimate.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => {
      const result = await core.startCompositional(input);

      return jsonResult({
        ...result,
        compareNext: {
          tool: "ennodia_start_compare",
          ...result.compareNext,
        },
      });
    },
  );

  server.registerTool(
    "ennodia_run",
    {
      title: "Run Ennodia",
      description:
        "Start a high-level Ennodia orchestration. Set pragmatic for evidence-focused investigation or patch proposals with one or more independent workers. Use Plan Advisor for tailored model and skill assignments. Use this as the default entrypoint: it plans routing, starts local harness tasks, compares successful outputs, and returns a run ID. By default it asks the three top-ranked agents and compares their answers; pass mode single or harnessId for one agent. Runs usually take minutes; use ennodia_get_run with waitMs: 30000 and includeEvents: false until terminal, then consume and verify its answer. A wait timeout does not cancel or finish the run.",
      inputSchema: {
        pragmatic: pragmaticSchema.optional(),
        prompt: z
          .string()
          .min(1)
          .describe("The user task to route to local AI harnesses. Include relevant Keep in mind constraints, evidence, and unresolved assumptions in this prompt. For native media, first read ennodia_list_harnesses inputGuidance, specify local paths and a harness/model, then verify one small sample with mode single and compare false. Ennodia sends text, not media attachments."),
        category: categorySchema.optional(),
        harnessId: z
          .string()
          .optional()
          .describe(
            "Force one harness by ID, such as codex or claude-code. Omit to let Ennodia plan.",
          ),
        mode: z
          .enum(["auto", "single", "parallel"])
          .default("auto")
          .describe(
            "auto starts the three top-ranked runnable harnesses for the task and compares their answers (one harness when only one is runnable or for a native-audio probe); single runs one selected harness; parallel runs every candidate harness. Pass mode single or harnessId when one agent is enough.",
          ),
        compare: z
          .union([z.literal("auto"), z.boolean()])
          .default("auto")
          .describe(
            "Whether to run the Judge + Result Advisor after tasks finish. auto compares when two or more harnesses run and at least two produce output, except for a native-audio probe.",
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory for child harness commands."),
        isolateCwd: z
          .boolean()
          .optional()
          .describe(
            "Run each selected harness against an ephemeral isolated copy of cwd instead of cwd itself. In Git repositories, copies tracked and unignored working-tree files only. Preserves safe in-tree relative symlinks and refuses symlinks escaping cwd before task spawn. The temporary copy is deleted when the task becomes terminal.",
          ),
        model: z
          .string()
          .optional()
          .describe("Optional model override passed to the selected task harnesses."),
        persistSession: z.boolean().optional().describe(`Opt in to native session persistence (${sessionContinuationText}). Requires one explicit harness and a persistent cwd. Other harnesses reject this setting. Default tasks remain ephemeral.`),
        continueTaskId: z.string().optional().describe("Continue the latest settled persistent task using its Ennodia task ID. Survives MCP restarts when history is enabled. Working directory and harness stay the same; each follow-up gets a new task and execution allowance."),
        reasoningEffort: reasoningEffortSchema.optional(),
        nativeSubagents: z.literal("disabled").optional().describe("Codex-only: disable Codex built-in subagent tools for workers. Other harnesses reject this setting; omit for non-Codex harnesses. Does not block external commands or affect Judge/Advisor tasks."),
        nativeSandbox: z.enum(["read-only", "workspace-write"]).optional().describe("Codex-only: worker native sandbox. Defaults to read-only on every turn, including continuation. Request workspace-write only for authorized edits. Other harnesses reject this setting; omit for non-Codex harnesses."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Per-task timeout in milliseconds (default 600000 / 10 min, max 3600000). Omit to use the default; avoid values below 300000 for non-trivial code or review tasks.",
          ),
        refresh: z
          .boolean()
          .default(false)
          .describe("Re-scan harnesses before planning the run."),
        judgeHarnessId: z
          .string()
          .optional()
          .describe(
            `Harness to use as the comparison Judge. Omit to use the default priority: ${comparePriorityText}.`,
          ),
        judgeModel: z
          .string()
          .optional()
          .describe("Optional model override for the comparison Judge."),
        advisorHarnessId: z
          .string()
          .optional()
          .describe(
            "Harness that runs the Result Advisor after the Judge. Defaults to the judge harness selection.",
          ),
        advisorModel: z
          .string()
          .optional()
          .describe("Optional model override for the Result Advisor."),
        synthesizerHarnessId: z
          .string()
          .optional()
          .describe(
            "Deprecated alias for advisorHarnessId. Do not send both fields with different values.",
          ),
        synthesizerModel: z
          .string()
          .optional()
          .describe(
            "Deprecated alias for advisorModel. Do not send both fields with different values.",
          ),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .optional()
          .describe(
            "Maximum characters Compare keeps from each successful task output (default 80,000). Judge and Result Advisor prompts show at most 24,000 characters of each, keeping the start and end. Use 0 to skip Compare and return the worker outputs.",
          ),
        skillIds: z
          .array(z.string())
          .optional()
          .describe(
            "Installed native skill IDs to request from child harnesses. Returned metadata does not prove that an agent loaded the skill.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.startRun(input)),
  );

  server.registerTool(
    "ennodia_list_runs",
    {
      title: "List Ennodia runs",
      description: "List high-level Ennodia runs started by this MCP server process.",
      inputSchema: {
        includeEvents: z
          .boolean()
          .default(false)
          .describe("Include bounded run event history for each listed run."),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(25)
          .describe("Maximum run events to include per run when includeEvents is true."),
        maxAnswerChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(2_000)
          .describe(
            "Maximum final-answer characters to include per run. Use 0 to omit answer text.",
          ),
      },
    },
    async (options) => jsonResult(core.listRuns(options)),
  );

  server.registerTool(
    "ennodia_history",
    {
      title: "List durable Ennodia run history",
      description:
        "Read terminal run receipts persisted under the local Ennodia history directory. Returns compact summaries by default; pass runId and detail: 'full' to inspect a complete receipt and Judge disagreement analysis.",
      inputSchema: {
        limit: z
          .number()
          .int()
          .positive()
          .max(500)
          .default(20)
          .describe("Maximum persisted runs to return, newest first."),
        runId: z
          .string()
          .min(1)
          .optional()
          .describe("Optional run ID to inspect a single persisted run."),
        detail: z
          .enum(["summary", "full"])
          .default("summary")
          .describe("summary returns compact run records with bounded answer previews; full returns complete persisted snapshots including task outputs and Compare analysis."),
        maxAnswerChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(DEFAULT_HISTORY_SUMMARY_ANSWER_CHARS)
          .describe("Maximum final-answer characters per run in summary mode. Use 0 to omit answer text."),
      },
    },
    async ({ limit, runId, detail, maxAnswerChars }) => {
      const snapshots = await core.listRunHistory({ limit, runId });
      return jsonResult(
        detail === "full"
          ? snapshots
          : snapshots.map((snapshot) => summarizeHistorySnapshot(snapshot, maxAnswerChars)),
      );
    },
  );

  server.registerTool(
    "ennodia_get_run",
    {
      title: "Get Ennodia run",
      description:
        "Inspect a run or wait up to waitMs for completion, including task-specific keepInMind notes when Compare returns them. Defaults to compact: true; prefer waitMs: 30000 and includeEvents: false while awaiting results. A nonterminal response means work continues; do not claim its findings were consumed.",
      inputSchema: {
        runId: z.string().min(1).describe("Run ID returned by ennodia_run."),
        compact: z.boolean().default(true).describe("Omit repeated routing, budget, installation, preflight, prompt preview and skill metadata. Preserve status, timing, task IDs, answers, coverage, actionRequired and errors. Answer and event limits still apply. Use false for full diagnostics."),
        waitMs: z.number().int().min(0).max(300000).default(0).describe("Wait for a terminal state without cancelling or extending the run. Use 30000 for ordinary polling. Longer waits require a client tool timeout greater than waitMs."),
        includeEvents: z
          .boolean()
          .default(true)
          .describe("Include bounded run event history."),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(100)
          .describe("Maximum run events to include. Use 0 to omit events."),
        maxAnswerChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(80_000)
          .describe(
            "Maximum final-answer characters to include. Use 0 to omit answer text.",
          ),
      },
    },
    async ({ runId, waitMs, compact, ...options }) => {
      const run = waitMs > 0
        ? await core.waitForRun(runId, waitMs, options)
        : core.getRun(runId, options);
      if (!run) {
        throw new Error(`Unknown run: ${runId}`);
      }

      const result = compact
        ? Object.fromEntries(Object.entries(run).filter(([key]) =>
          !["plan", "budget", "promptPreview", "appliedSkills", "unrequestedSkillsPresent", "installation", "preflight"].includes(key)
        ))
        : run;
      return jsonResult(result);
    },
  );

  server.registerTool(
    "ennodia_cancel_run",
    {
      title: "Cancel Ennodia run",
      description:
        "Cancel a high-level run and any active child task, Judge, or Result Advisor.",
      inputSchema: {
        runId: z.string().min(1).describe("Run ID returned by ennodia_run."),
      },
    },
    async ({ runId }) => jsonResult(core.cancelRun(runId)),
  );

  server.registerTool(
    "ennodia_list_tasks",
    {
      title: "List Ennodia tasks",
      description: "List tasks started by this Ennodia MCP server process.",
      inputSchema: {
        includeOutput: z
          .boolean()
          .default(false)
          .describe("Include bounded stdout, stderr, and finalMessage previews for each task."),
        includeEvents: z
          .boolean()
          .default(false)
          .describe("Include bounded task event history for each task."),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(4_000)
          .describe(
            "Maximum characters in each task output field: stdout, stderr, and finalMessage. Use 0 to omit output text.",
          ),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(25)
          .describe("Maximum task events to include per task when includeEvents is true."),
      },
    },
    async (options) => jsonResult(core.listTasks(options)),
  );

  server.registerTool(
    "ennodia_get_compositional_status",
    {
      title: "Get compositional Ennodia status",
      description:
        "Inspect a batch of compositional shard tasks, group running and terminal states, and return successful task IDs ready for Judge + Result Advisor comparison.",
      inputSchema: {
        taskIds: z
          .array(z.string().min(1).describe("Task ID returned by a compositional start."))
          .min(1)
          .max(100)
          .describe("Shard task IDs to inspect."),
        prompt: z
          .string()
          .optional()
          .describe(
            "Optional comparison prompt to include in the returned compareNext object.",
          ),
        minSuccessfulTasksForCompare: z
          .number()
          .int()
          .positive()
          .max(100)
          .default(2)
          .describe(
            "Minimum successful non-empty task outputs required before compareReady is true. compareReady also waits until no requested task is still running.",
          ),
        includeOutput: z
          .boolean()
          .default(false)
          .describe("Include bounded stdout, stderr, and finalMessage previews for each known task."),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(2_000)
          .describe(
            "Maximum characters in each task output field when includeOutput is true, including finalMessage.",
          ),
      },
    },
    async (input) => {
      const status = core.getCompositionalStatus(input);

      return jsonResult({
        ...status,
        compareNext: status.compareNext
          ? {
            tool: "ennodia_start_compare",
            ...status.compareNext,
          }
          : undefined,
      });
    },
  );

  server.registerTool(
    "ennodia_start_compare",
    {
      title: "Start Ennodia Judge + Result Advisor",
      description:
        "Compare completed Ennodia task outputs or caller-supplied responses. The Judge maps agreements, contradictions, and risks; the Result Advisor then combines that analysis into the final answer. Returns a Compare ID to inspect with ennodia_get_compare.",
      inputSchema: {
        prompt: z
          .string()
          .min(1)
          .describe("Original user task or question the candidate responses answer. Compare judges candidate text, not attached media. For media quality, first obtain native inspection evidence with files/ranges/tool details; keep transcription or DSP scores distinct from listening or viewing."),
        taskIds: z
          .array(z.string().min(1).describe("Completed Ennodia task ID."))
          .default([])
          .describe(
            "IDs of completed tasks from this server session to include as candidates.",
          ),
        responses: z
          .array(
            z.object({
              id: z
                .string()
                .min(1)
                .describe("Stable candidate ID used in judge analysis."),
              label: z
                .string()
                .optional()
                .describe("Human-readable candidate label."),
              text: z.string().describe("Candidate response text to compare."),
              metadata: z
                .record(z.string(), z.unknown())
                .optional()
                .describe("Optional structured metadata to retain with the candidate."),
            }),
          )
          .default([])
          .describe(
            "Freeform text responses to compare directly when you do not have task IDs.",
          ),
        judgeHarnessId: z
          .string()
          .optional()
          .describe(
            `Harness to use as the comparison Judge. Omit to use the default priority: ${comparePriorityText}.`,
          ),
        judgeModel: z
          .string()
          .optional()
          .describe("Optional model override for the comparison Judge."),
        advisorHarnessId: z
          .string()
          .optional()
          .describe(
            "Harness that runs the Result Advisor after the Judge. Defaults to the judge harness selection.",
          ),
        advisorModel: z
          .string()
          .optional()
          .describe("Optional model override for the Result Advisor."),
        synthesizerHarnessId: z
          .string()
          .optional()
          .describe(
            "Deprecated alias for advisorHarnessId. Do not send both fields with different values.",
          ),
        synthesizerModel: z
          .string()
          .optional()
          .describe(
            "Deprecated alias for advisorModel. Do not send both fields with different values.",
          ),
        cwd: z
          .string()
          .optional()
          .describe("Working directory for the Judge and Result Advisor tasks. Without one, they run in a new empty temporary directory."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .max(60 * 60 * 1000)
          .optional()
          .describe(
            "Per-child timeout for Judge and Result Advisor tasks in milliseconds, capped at one hour.",
          ),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .optional()
          .describe(
            "Maximum characters Compare keeps from each task output (default 80,000). Judge and Result Advisor prompts show at most 24,000 characters of each candidate, keeping the start and end. Use 0 to leave task output out and compare responses only.",
          ),
        budget: budgetSchema.optional(),
      },
    },
    async (input) => jsonResult(await core.startCompare(input)),
  );

  server.registerTool(
    "ennodia_list_compares",
    {
      title: "List Ennodia Judge + Advisor comparisons",
      description:
        "List Judge + Result Advisor comparisons started by this Ennodia MCP server process.",
      inputSchema: {
        includeCandidates: z
          .boolean()
          .default(false)
          .describe("Include bounded candidate response previews for each comparison."),
        includeEvents: z
          .boolean()
          .default(false)
          .describe("Include bounded Judge + Result Advisor event history."),
        maxCandidateChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(2_000)
          .describe(
            "Maximum characters to include per candidate. Use 0 to omit candidate text.",
          ),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(25)
          .describe(
            "Maximum comparison events to include when includeEvents is true.",
          ),
      },
    },
    async (options) => jsonResult(core.listCompares(options)),
  );

  server.registerTool(
    "ennodia_get_compare",
    {
      title: "Get Ennodia Judge + Result Advisor comparison",
      description:
        "Inspect comparison status, candidate inputs, Judge analysis, Result Advisor answer and keepInMind notes with evidence and uncertainty, child task IDs, degradation state, and ETA.",
      inputSchema: {
        compareId: z
          .string()
          .min(1)
          .describe("Compare ID returned by ennodia_start_compare or ennodia_run."),
        includeCandidates: z
          .boolean()
          .default(true)
          .describe("Include bounded candidate response previews."),
        includeEvents: z
          .boolean()
          .default(true)
          .describe("Include bounded Judge + Result Advisor event history."),
        maxCandidateChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(8_000)
          .describe(
            "Maximum characters to include per candidate. Use 0 to omit candidate text.",
          ),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(100)
          .describe("Maximum comparison events to include. Use 0 to omit events."),
      },
    },
    async ({ compareId, ...options }) => {
      const compare = core.getCompare(compareId, options);
      if (!compare) {
        throw new Error(`Unknown compare: ${compareId}`);
      }

      return jsonResult(compare);
    },
  );

  server.registerTool(
    "ennodia_cancel_compare",
    {
      title: "Cancel Ennodia Judge + Result Advisor comparison",
      description:
        "Cancel a running Judge + Result Advisor comparison and its active child task.",
      inputSchema: {
        compareId: z
          .string()
          .min(1)
          .describe("Compare ID returned by ennodia_start_compare or ennodia_run."),
      },
    },
    async ({ compareId }) => jsonResult(core.cancelCompare(compareId)),
  );

  server.registerTool(
    "ennodia_get_task",
    {
      title: "Get Ennodia task",
      description: "Inspect task status, captured output, events, and ETA.",
      inputSchema: {
        taskId: z
          .string()
          .min(1)
          .describe(
            "Task ID returned by a raw, compositional, advised-plan, run, Plan Advisor, or Compare start.",
          ),
        includeOutput: z
          .boolean()
          .default(true)
          .describe("Include bounded stdout, stderr, and finalMessage previews."),
        includeEvents: z
          .boolean()
          .default(true)
          .describe("Include bounded task event history."),
        maxOutputChars: z
          .number()
          .int()
          .nonnegative()
          .max(200_000)
          .default(20_000)
          .describe(
            "Maximum characters in each output field: stdout, stderr, and finalMessage. Use 0 to omit output text.",
          ),
        maxEvents: z
          .number()
          .int()
          .nonnegative()
          .max(300)
          .default(100)
          .describe("Maximum task events to include. Use 0 to omit events."),
      },
    },
    async ({ taskId, ...options }) => {
      const task = core.getTask(taskId, options);
      if (!task) {
        throw new Error(`Unknown task: ${taskId}`);
      }

      return jsonResult(task);
    },
  );

  server.registerTool(
    "ennodia_cancel_task",
    {
      title: "Cancel Ennodia task",
      description: "Cancel a running task by task ID.",
      inputSchema: {
        taskId: z
          .string()
          .min(1)
          .describe(
            "Task ID returned by a raw, compositional, advised-plan, run, Plan Advisor, or Compare start.",
          ),
      },
    },
    async ({ taskId }) => jsonResult(core.cancelTask(taskId)),
  );

  // Removing before connect sends no list-changed notification.
  if ((options.tools ?? "core") === "core") {
    for (const [name, tool] of registered) {
      if (!CORE_TOOL_NAMES.includes(name)) tool.remove();
    }
  }

  return server;
}

export async function shutdownEnnodia(
  options: EnnodiaShutdownOptions = {},
): Promise<void> {
  await defaultCore.shutdown(options);
}

/** Startup instructions load into every session that has Ennodia configured,
 * so they stay short and keep Ennodia quiet until there is something to fix. */
export function serverInstructions(installation?: InstallationReport): string {
  const lines = [
    "Ennodia hands work to the user's other local agents. Do not open with Ennodia's status or list agents the user did not ask about: ennodia_run checks the agents it selects before starting.",
    "For a confirmed blocker on a requested agent, state its cause and native recovery action in one short line. Do not repeat unchanged warnings or automatically retry checks. After recovery, recheck that harness and model. If agents were skipped (actionRequired), say so in one line. Unrelated blockers must not hold up usable agents.",
    "For setup or status requests, call ennodia_setup and show its panel. Hosts that render MCP Apps show it as a card; then add one line at most.",
    "Unverified means model access is unknown, not failed; the requested task can verify it. Use a separate model probe only when needed. A reload notice after an update is not a broken installation; mention it once when relevant. Never collect credentials in chat, switch account/provider/model silently, or claim a check ran when it did not. Follow existing authorization; add no approval step of your own.",
  ];
  if (installation?.status === "broken") lines.push(`Ennodia's installation is broken: ${installation.limitations.join(" ")} Tell the user before starting work and link ${INSTALL_GUIDE_URL}.`);
  else if (installation?.status === "limited") lines.push(`Installation notes, to mention only when they affect the request: ${installation.limitations.join(" ")}`);
  return lines.join("\n");
}

function accessKey(route: HarnessDiscovery | HarnessAttention): AccessKey {
  return "id" in route && !route.runnable ? "missing" : route.readiness?.state ?? "unverified";
}

/** Keep the JSON text contract intact for clients that parse tool text, and
 * add the panel an agent shows when the host has no card: each agent's status
 * in plain words, then the exact sign-in commands. */
function setupResult(value: unknown, routes: (HarnessDiscovery | HarnessAttention)[], installation?: InstallationReport) {
  const cell = (text: string) => text.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
  const lines = ["## Ennodia agents"];
  if (installation && installation.status !== "healthy") {
    lines.push("", installation.status !== "broken" && installation.restartRequired ? "Ennodia update ready:" : `Installation ${installation.status}:`, ...installation.limitations.map(limit => `- ${limit}`));
    if (!installation.restartRequired || installation.status === "broken") lines.push("", `[Installation guide](${INSTALL_GUIDE_URL})`);
  }
  const rows = routes.map(route => {
    const key = accessKey(route);
    return { name: "id" in route ? route.name : route.harnessName, model: route.readiness?.model, message: route.readiness?.message, key, command: key === "login-required" ? route.readiness?.recovery?.command ?? [] : [] };
  }).sort((a, b) => accessRank(a.key) - accessRank(b.key));
  if (rows.length) lines.push("", "| Agent | Status | Next step |", "| --- | --- | --- |");
  else lines.push("", `No supported agents were found. Install one with the [harness guide](${HARNESS_GUIDE_URL}).`);
  for (const row of rows) {
    const next = row.key === "missing" ? `${ACCESS_TEXT.missing.next} [Install guide](${HARNESS_GUIDE_URL})` : row.key === "unverified" && row.message ? row.message : ACCESS_TEXT[row.key].next;
    lines.push(`| ${cell(row.name + (row.model ? ` · ${row.model}` : ""))} | ${ACCESS_TEXT[row.key].label} | ${cell(next)} |`);
  }
  // Only a login blocker calls for a command. Other blockers need credits or a new key.
  for (const row of rows.filter(row => row.command.length)) {
    const command = row.command.map(arg => /^[A-Za-z0-9_./:@=+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
    const fence = "`".repeat(Math.max(3, ...[...command.matchAll(/`+/g)].map(match => match[0].length + 1)));
    lines.push("", `Sign in to ${row.name} in a terminal:`, "", `${fence}sh\n${command}\n${fence}`);
  }
  if (rows.some(row => accessRank(row.key) === 0)) lines.push("", "Keep sign-in and API keys in each agent's own CLI, never in this chat.");
  return { content: [...jsonResult(value).content, { type: "resource" as const, resource: { uri: "ennodia://setup", mimeType: "text/markdown", text: lines.join("\n") } }] };
}

function jsonResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2),
      },
    ],
  };
}
