import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CompareView } from "./compare";
import { truncate } from "./internal";
import type { RunView } from "./runs";
import type { TaskView } from "./tasks";

export type RunHistorySnapshot = {
  version: 1;
  kind: "run";
  recordedAt: string;
  run: RunView;
  tasks: TaskView[];
  compare?: CompareView;
};

export type RunHistoryTaskSummary = {
  id: string;
  harnessId: string;
  model?: string;
  status: TaskView["status"];
  elapsedMs: number;
  timedOut: boolean;
  exitCode?: number | null;
  canContinue?: boolean;
  usage?: TaskView["usage"];
};

export type RunHistorySummary = {
  recordedAt: string;
  runId: string;
  status: RunView["status"];
  mode: RunView["mode"];
  selectedHarnessIds: string[];
  model?: string;
  promptPreview: string;
  createdAt: string;
  endedAt?: string;
  elapsedMs: number;
  taskIds: string[];
  finalAnswer?: string;
  finalAnswerChars: number;
  keepInMind?: RunView["keepInMind"];
  error?: string;
  diagnosis?: { summary: string; likelyCause: string };
  compareStatus?: CompareView["status"];
  tasks: RunHistoryTaskSummary[];
};

export type RunHistoryListOptions = {
  limit?: number;
  runId?: string;
};

export const DEFAULT_HISTORY_SUMMARY_ANSWER_CHARS = 500;

export function summarizeHistorySnapshot(
  snapshot: RunHistorySnapshot,
  maxAnswerChars = DEFAULT_HISTORY_SUMMARY_ANSWER_CHARS,
): RunHistorySummary {
  const { run } = snapshot;
  const answer = run.finalAnswer;
  return {
    recordedAt: snapshot.recordedAt,
    runId: run.id,
    status: run.status,
    mode: run.mode,
    selectedHarnessIds: run.selectedHarnessIds,
    model: run.model,
    promptPreview: run.promptPreview,
    createdAt: run.createdAt,
    endedAt: run.endedAt,
    elapsedMs: run.elapsedMs,
    taskIds: run.taskIds,
    finalAnswer: answer && maxAnswerChars > 0 ? truncate(answer, maxAnswerChars) : undefined,
    finalAnswerChars: run.finalAnswerChars,
    keepInMind: run.keepInMind,
    error: run.error,
    diagnosis: run.diagnosis
      ? { summary: run.diagnosis.summary, likelyCause: run.diagnosis.likelyCause }
      : undefined,
    compareStatus: snapshot.compare?.status,
    tasks: snapshot.tasks.map((task) => ({
      id: task.id,
      harnessId: task.harnessId,
      model: task.model,
      status: task.status,
      elapsedMs: task.elapsedMs,
      timedOut: task.timedOut,
      exitCode: task.exitCode,
      canContinue: task.canContinue,
      usage: task.usage,
    })),
  };
}

export type HistorySink = {
  recordRun(snapshot: RunHistorySnapshot): Promise<void> | void;
  listRuns(
    options?: RunHistoryListOptions,
  ): Promise<RunHistorySnapshot[]> | RunHistorySnapshot[];
};

export type FileHistorySinkOptions = {
  dir?: string;
  maxRuns?: number;
};

export const HISTORY_ENV_VAR = "ENNODIA_HISTORY";
export const HISTORY_DIR_ENV_VAR = "ENNODIA_HISTORY_DIR";
export const DEFAULT_HISTORY_MAX_RUNS = 500;

const HISTORY_FILE = "runs.jsonl";
const COMPACTION_FACTOR = 2;

export const noopHistorySink: HistorySink = {
  recordRun: () => undefined,
  listRuns: () => [],
};

export class FileHistorySink implements HistorySink {
  private readonly dir: string;
  private readonly maxRuns: number;

  constructor(options: FileHistorySinkOptions = {}) {
    this.dir = options.dir ?? defaultHistoryDir();
    this.maxRuns = Math.max(1, options.maxRuns ?? DEFAULT_HISTORY_MAX_RUNS);
  }

  get storageDirectory(): string { return this.dir; }

  async recordRun(snapshot: RunHistorySnapshot): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    // Frame each append with a leading newline so a previous truncated record
    // cannot swallow the next receipt. Keep the delimiter and record in one
    // append; never read/truncate the shared file to repair it.
    // Append-only hot path: an interrupted write can lose at most this
    // snapshot, and concurrent writers (MCP and IO processes share the
    // default directory) cannot clobber each other's lines.
    await appendFile(this.path, `\n${serialize(snapshot)}\n`, { mode: 0o600 });
    await this.compactIfNeeded();
  }

  async listRuns(
    options: RunHistoryListOptions = {},
  ): Promise<RunHistorySnapshot[]> {
    const limit = Math.max(1, options.limit ?? 50);
    const deduped = dedupeByRunId(await this.readChronological());
    const filtered = options.runId
      ? deduped.filter((snapshot) => snapshot.run.id === options.runId)
      : deduped;
    return filtered
      .sort((a, b) =>
        new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime()
      )
      .slice(0, limit);
  }

  private get path(): string {
    return join(this.dir, HISTORY_FILE);
  }

  private async compactIfNeeded(): Promise<void> {
    const snapshots = await this.readChronological();
    if (snapshots.length <= this.maxRuns * COMPACTION_FACTOR) {
      return;
    }

    const retained = dedupeByRunId(snapshots)
      .sort((a, b) =>
        new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime()
      )
      .slice(-this.maxRuns);

    // Atomic replace: rename cannot leave a partially written file behind.
    // A snapshot appended by another process between the read above and the
    // rename below can be dropped; compaction is rare and the append path
    // stays lock-free, so that narrow window is accepted by design.
    const tempPath = join(this.dir, `${HISTORY_FILE}.${randomUUID()}.tmp`);
    await writeFile(tempPath, `${retained.map(serialize).join("\n")}\n`, {
      mode: 0o600,
    });
    await rename(tempPath, this.path);
  }

  private async readChronological(): Promise<RunHistorySnapshot[]> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return [];
      }
      throw error;
    }

    return text
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0)
      .map(parseSnapshot)
      .filter((snapshot): snapshot is RunHistorySnapshot =>
        snapshot !== undefined
      );
  }
}

export function createDefaultHistorySink(
  env: Record<string, string | undefined> = process.env,
): HistorySink {
  if (env[HISTORY_ENV_VAR] === "0") {
    return noopHistorySink;
  }

  return new FileHistorySink({ dir: env[HISTORY_DIR_ENV_VAR] });
}

export function defaultHistoryDir(): string {
  return join(homedir(), ".ennodia", "history");
}

function dedupeByRunId(
  snapshots: RunHistorySnapshot[],
): RunHistorySnapshot[] {
  const byRunId = new Map<string, RunHistorySnapshot>();

  for (const snapshot of snapshots) {
    byRunId.set(snapshot.run.id, snapshot);
  }

  return [...byRunId.values()];
}

function serialize(snapshot: RunHistorySnapshot): string {
  return JSON.stringify(snapshot);
}

function parseSnapshot(line: string): RunHistorySnapshot | undefined {
  try {
    const parsed = JSON.parse(line) as RunHistorySnapshot;
    return parsed?.kind === "run" && parsed.version === 1 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(
    typeof error === "object" &&
      error &&
      "code" in error &&
      error.code === "ENOENT",
  );
}
