import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  symlinkSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { harnessAdapters, type HarnessAdapter, type HarnessDiscovery } from "./harnesses";
import { argumentLimitProblem, taskAnswerText, TaskManager, type TaskSpawn } from "./tasks";

describe("TaskManager", () => {
  it("fails promptly on a fragmented OpenCode quota log even when the CLI stays alive or exits zero", async () => {
    const opencode = harnessAdapters.find(a => a.id === "opencode")!;
    const log = 'timestamp=2026-11-11T17:01:04.854Z level=ERROR run=b901e653 message="stream error" providerID=opencode-go modelID=kimi-k3.1-pro session.id=ses_fixture small=false agent=build mode=primary error.error="AI_APICallError: OpenCode Go usage limit reached"';
    for (const hang of [true, false]) {
      const manager = new TaskManager();
      const fixture: HarnessAdapter = { ...opencode, buildCommand: () => ({ command: process.execPath, args: ["-e", `
        process.on('SIGTERM', () => {});
        process.stderr.write(${JSON.stringify(log.slice(0, -1))});
        setTimeout(() => {
          process.stderr.write('"\\n');
          ${hang ? "setInterval(() => {}, 1000);" : "process.exit(0);"}
        }, 40);
      `] }) };
      try {
        const { task } = manager.start(fixture, bunDiscovery, { prompt: "review", timeoutMs: 1_800_000 });
        const result = await waitForTask(manager, task.id);
        expect(result.status).toBe("failed");
        expect(result.timedOut).toBe(false);
        expect(result.cancelRequested).toBe(false);
        expect(result.elapsedMs).toBeLessThan(2_000);
        expect(result.events.filter(e => e.type === "error" && e.message === "OpenCode Go usage limit reached")).toHaveLength(1);
        expect(result.events.some(e => e.message?.includes("Timed out after"))).toBe(false);
        expect(() => process.kill(result.pid!, 0)).toThrow();
      } finally { await manager.shutdown(); }
    }
  });

  it("rejects explicit reasoning effort for unsupported harnesses before spawning", () => {
    let spawned = false;
    const manager = new TaskManager({
      spawn: () => {
        spawned = true;
        throw new Error("spawn should not be reached");
      },
    });

    expect(() => manager.start(echoAdapter, echoDiscovery, {
      prompt: "hello",
      reasoningEffort: "low",
    })).toThrow("does not support explicit reasoningEffort");
    expect(spawned).toBe(false);
    expect(manager.list()).toEqual([]);
  });

  it("captures stdout, stderr, exit status, and task events", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(echoAdapter, echoDiscovery, {
      prompt: "hello",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(result.timeoutSource).toBe("caller");
    expect(Date.parse(result.deadlineAt!) - Date.parse(result.createdAt)).toBe(5_000);
    expect(result.stdout).toStartWith("stdout:hello\n\n<ennodia-execution-notice>");
    expect(result.stdout).toContain("5000 ms from task launch (caller supplied)");
    expect(result.stdout).toContain(`Deadline (UTC): ${result.deadlineAt}.`);
    expect(result.stdout).toContain("Check actual UTC time");
    expect(result.stdout).toContain("remaining work, and a justified continuation budget");
    expect(result.stdout).toContain("not automatically inherited");
    expect(result.stdout).toContain('"Keep in mind" section');
    expect(result.stdout).toContain("Distinguish reported facts, inferences, and unverified concerns");
    expect(result.stdout).toContain("Preserve exact artifacts and strict output schemas");
    expect(result.stderr).toBe("stderr:trace\n");
    expect(result.stdoutChars).toBe(result.stdout.length);
    expect(result.stderrChars).toBe(result.stderr.length);
    expect(result.events.map((event) => event.type)).toContain("started");
    expect(result.events.map((event) => event.type)).toContain("exit");
  });

  it("can send prompts through stdin for CLIs that do not accept prompt args", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(stdinEchoAdapter, shellDiscovery, {
      prompt: "from stdin",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    expect(result.stdout).toBe("stdin:from stdin\n");
    expect(result.command).toContain("<stdin-prompt>");
    expect(result.command).not.toContain("from stdin");
  });

  it("delivers media guidance without skills, redacts prompt argv, and preserves unrelated and internal prompts", async () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "ennodia-media-guidance-"));
    const commandPath = join(fixtureDir, "agy-fixture");
    writeFileSync(commandPath, [
      "#!/bin/sh",
      '[ "$1" = --sandbox ] && [ "$2" = --print ] || exit 2',
      'printf "%s" "$3"',
      "",
    ].join("\n"), { mode: 0o755 });
    const adapter = harnessAdapters.find((candidate) => candidate.id === "antigravity")!;
    const discovery: HarnessDiscovery = {
      ...echoDiscovery,
      id: adapter.id,
      name: adapter.name,
      commandPath,
    };
    const manager = new TaskManager();
    const mediaPrompt = "Compare native audio in /tmp/original.mp3 and /tmp/cleaned.mp3.";

    try {
      for (const prompt of [
        mediaPrompt,
        "Review the release plan.",
        "ENNODIA_COMPARE_JUDGE\nCompare native audio in /tmp/sample.mp3.",
        "ENNODIA_PLAN_ADVISOR\nPlan native audio listening for /tmp/sample.mp3.",
      ]) {
        const { task } = manager.start(adapter, discovery, { prompt, timeoutMs: 5_000 });
        const result = await waitForTask(manager, task.id);

        expect(result.status).toBe("succeeded");
        expect(result.appliedSkills).toBeUndefined();
        expect(result.promptPreview).toBe(prompt.replace(/\s+/g, " "));
        expect(result.command).toEqual([
          "agy-fixture", "--sandbox", "--print", "<prompt>", "--print-timeout", "5s",
          "--output-format", "stream-json",
        ]);
        const events = result.events.filter((event) => event.type === "input-guidance");
        if (prompt === mediaPrompt) {
          expect(result.stdout.startsWith(`${prompt}\n\n<ennodia-media-guidance>`)).toBe(true);
          expect(result.stdout).toContain("eight-second MP3 loaded through view_file");
          expect(result.stdout).toContain("keep normal permission settings");
          expect(result.command.join(" ")).not.toContain("view_file");
          expect(events).toHaveLength(1);
          expect(events[0].message).toContain("Native inspection remains unverified");
        } else {
          expect(result.stdout).toStartWith(`${prompt}\n\n<ennodia-execution-notice>`);
          expect(events).toHaveLength(0);
        }
        expect(result.stdout.includes('"Keep in mind" section'))
          .toBe(!prompt.startsWith("ENNODIA_"));
      }
    } finally {
      await manager.shutdown();
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });

  it("settles and kills the child process when a stdin write fails", async () => {
    let killed = false;
    let resolveExited: (exitCode: number) => void = () => undefined;
    const exited = new Promise<number>((resolve) => {
      resolveExited = resolve;
    });
    const emptyStream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.close();
        },
      });
    const manager = new TaskManager({
      spawn: () =>
        ({
          pid: 123,
          stdin: {
            write: () => {
              throw new Error("stdin write failed");
            },
            end: () => undefined,
          },
          stdout: emptyStream(),
          stderr: emptyStream(),
          exited,
          kill: () => {
            killed = true;
            resolveExited(1);
            return true;
          },
        }) as unknown as ReturnType<TaskSpawn>,
    });

    const { task } = manager.start(stdinEchoAdapter, shellDiscovery, {
      prompt: "from stdin",
      timeoutMs: 5_000,
    });
    const result = await manager.waitForTerminal(task.id, 1_000);

    expect(killed).toBe(true);
    expect(result?.status).toBe("failed");
    expect(result?.events.some((event) =>
      event.type === "error" && event.message === "stdin write failed"
    )).toBe(true);
  });

  it("does not publish a phantom task when spawning fails synchronously", () => {
    const sourceCwd = mkdtempSync(join(tmpdir(), "ennodia-spawn-failure-"));
    let isolatedCwd: string | undefined;
    let finalMessagePath: string | undefined;
    const adapter: HarnessAdapter = {
      id: "spawn-failure",
      name: "Spawn Failure",
      kind: "cli",
      commandCandidates: ["missing-command"],
      capabilities: ["reasoning"],
      buildCommand: (_commandPath, input) => {
        isolatedCwd = input.cwd;
        finalMessagePath = input.finalMessagePath;
        writeFileSync(finalMessagePath!, "partial output");
        return {
          command: "missing-command",
          args: [],
          cwd: input.cwd,
        };
      },
    };
    const discovery: HarnessDiscovery = {
      id: adapter.id,
      name: adapter.name,
      kind: adapter.kind,
      available: true,
      runnable: true,
      commandPath: "/missing-command",
      capabilities: adapter.capabilities,
      notes: [],
    };
    const manager = new TaskManager({
      spawn: () => {
        throw new Error("spawn failed");
      },
    });

    try {
      expect(() => manager.start(adapter, discovery, {
        prompt: "review",
        cwd: sourceCwd,
        isolateCwd: true,
      })).toThrow("spawn failed");
      expect(manager.list()).toEqual([]);
      expect(isolatedCwd).toBeDefined();
      expect(existsSync(isolatedCwd!)).toBe(false);
      expect(finalMessagePath).toBeDefined();
      expect(existsSync(finalMessagePath!)).toBe(false);
    } finally {
      rmSync(sourceCwd, { recursive: true, force: true });
    }
  });

  it("refuses an absolute symlink before spawning an isolated task", () => {
    const sourceCwd = mkdtempSync(join(tmpdir(), "ennodia-absolute-link-source-"));
    const outsideCwd = mkdtempSync(join(tmpdir(), "ennodia-absolute-link-target-"));
    const outsideFile = join(outsideCwd, "outside.txt");
    writeFileSync(outsideFile, "unchanged");
    symlinkSync(outsideFile, join(sourceCwd, "outside-link"));
    let spawned = false;
    const manager = new TaskManager({
      spawn: (input) => {
        spawned = true;
        return Bun.spawn(input);
      },
    });

    try {
      expect(() => manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "absolute link",
        cwd: sourceCwd,
        isolateCwd: true,
      })).toThrow("Cannot isolate working directory containing symbolic link");
      expect(spawned).toBe(false);
      expect(manager.list()).toEqual([]);
      expect(readFileSync(outsideFile, "utf8")).toBe("unchanged");
    } finally {
      rmSync(sourceCwd, { recursive: true, force: true });
      rmSync(outsideCwd, { recursive: true, force: true });
    }
  });

  it("refuses a parent-relative symlink before spawning an isolated task", () => {
    const parentCwd = mkdtempSync(join(tmpdir(), "ennodia-relative-link-"));
    const sourceCwd = mkdtempSync(join(parentCwd, "source-"));
    const outsideFile = join(parentCwd, "outside.txt");
    writeFileSync(outsideFile, "unchanged");
    symlinkSync("../outside.txt", join(sourceCwd, "outside-link"));
    let spawned = false;
    const manager = new TaskManager({
      spawn: (input) => {
        spawned = true;
        return Bun.spawn(input);
      },
    });

    try {
      expect(() => manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "relative link",
        cwd: sourceCwd,
        isolateCwd: true,
      })).toThrow("Cannot isolate working directory containing symbolic link");
      expect(spawned).toBe(false);
      expect(manager.list()).toEqual([]);
      expect(readFileSync(outsideFile, "utf8")).toBe("unchanged");
    } finally {
      rmSync(parentCwd, { recursive: true, force: true });
    }
  });

  it("isolates Git repositories using tracked and unignored files while safely rebasing in-tree symlinks", async () => {
    const repo = mkdtempSync(join(tmpdir(), "ennodia-git-isolate-"));
    const outside = mkdtempSync(join(tmpdir(), "ennodia-git-outside-"));
    const manager = new TaskManager();
    let observedCwd: string | undefined;
    try {
      Bun.spawnSync(["git", "-C", repo, "init", "-q"]);
      writeFileSync(join(repo, ".gitignore"), "ignored/\n*.secret\n");
      writeFileSync(join(repo, "tracked.txt"), "tracked");
      writeFileSync(join(repo, "untracked.txt"), "untracked");
      writeFileSync(join(repo, "secret.secret"), "do-not-copy");
      mkdirSync(join(repo, "ignored", "venv"), { recursive: true });
      writeFileSync(join(outside, "external.bin"), "outside");
      // Ignored escaping symlink must not block isolation or be copied.
      symlinkSync(join(outside, "external.bin"), join(repo, "ignored", "venv", "python3"));
      // Safe in-tree relative symlink (even traversing via ../<basename>/...) must be rebased inside target.
      mkdirSync(join(repo, "sub"), { recursive: true });
      symlinkSync("../tracked.txt", join(repo, "sub", "link.txt"));
      Bun.spawnSync(["git", "-C", repo, "add", ".gitignore", "tracked.txt", "sub/link.txt"]);

      const inspectAdapter: HarnessAdapter = {
        ...writeMarkerAdapter,
        buildCommand: (commandPath, input) => {
          observedCwd = input.cwd;
          return {
            command: process.execPath,
            cwd: input.cwd,
            args: [
              "-e",
              `import { existsSync, readFileSync, writeFileSync } from "node:fs";
               const cwd = process.cwd();
               writeFileSync(cwd + "/sub/link.txt", "edited-in-copy");
               console.log(JSON.stringify({
                 tracked: readFileSync(cwd + "/tracked.txt", "utf8"),
                 untracked: readFileSync(cwd + "/untracked.txt", "utf8"),
                 hasSecret: existsSync(cwd + "/secret.secret"),
                 hasIgnored: existsSync(cwd + "/ignored"),
                 hasGit: existsSync(cwd + "/.git"),
               }));`,
            ],
          };
        },
      };
      const { task } = manager.start(inspectAdapter, echoDiscovery, {
        prompt: "git isolate",
        cwd: repo,
        isolateCwd: true,
        timeoutMs: 5_000,
      });
      const result = await waitForTask(manager, task.id);
      expect(result.status).toBe("succeeded");
      const report = JSON.parse(result.stdout.trim());
      expect(report).toEqual({
        tracked: "edited-in-copy",
        untracked: "untracked",
        hasSecret: false,
        hasIgnored: false,
        hasGit: false,
      });
      // Original tracked file in source repo must remain untouched.
      expect(readFileSync(join(repo, "tracked.txt"), "utf8")).toBe("tracked");
      expect(existsSync(observedCwd!)).toBe(false);
    } finally {
      await manager.shutdown();
      rmSync(repo, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("ignores a planted node_modules/.bin/git during isolateCwd", async () => {
    const repo = mkdtempSync(join(tmpdir(), "ennodia-git-path-"));
    const plantedBin = join(repo, "node_modules", ".bin");
    const marker = join(repo, "planted-git-ran");
    const originalPath = process.env.PATH;
    const manager = new TaskManager();
    try {
      mkdirSync(plantedBin, { recursive: true });
      const fakeGit = join(plantedBin, "git");
      writeFileSync(fakeGit, `#!/bin/sh\ntouch '${marker}'\nexit 0\n`);
      Bun.spawnSync(["chmod", "700", fakeGit]);
      writeFileSync(join(repo, "file.txt"), "safe");
      process.env.PATH = `${plantedBin}:${originalPath ?? ""}`;
      const { task } = manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "safe git",
        cwd: repo,
        isolateCwd: true,
        timeoutMs: 5_000,
      });
      const result = await waitForTask(manager, task.id);
      expect(result.status).toBe("succeeded");
      expect(existsSync(marker)).toBe(false);
    } finally {
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
      await manager.shutdown();
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("sends Ennodia's notices as operator instructions when the adapter takes them", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(systemNoticeAdapter, shellDiscovery, {
      prompt: "review the clip notes/call.mp3",
      timeoutMs: 5_000,
    });
    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    const [prompt, notice] = result.stdout.split("\n---\n");
    expect(prompt).toBe("prompt:review the clip notes/call.mp3");
    expect(prompt).not.toContain("ennodia-execution-notice");
    expect(notice).toStartWith("notice:Ennodia, the local tool that started this session");
    expect(notice).toContain("5000 ms from task launch (caller supplied)");
    expect(notice).toContain("When the task needs native media inspection:");
    expect(notice).toContain('"Keep in mind" section');
    expect(notice).toContain("does not change the task scope or grant tools or permissions");
    expect(result.command).toContain("<ennodia-notice>");
    expect(result.command.join(" ")).not.toContain("Execution allowance");
    expect(result.events.map((event) => event.type)).toContain("input-guidance");
  });

  it("restarts a start that stopped on a startup conflict", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ennodia-startup-conflict-"));
    let spawns = 0;
    const manager = new TaskManager({
      startupRestartDelayMs: 10,
      spawn: (input) => {
        spawns += 1;
        return Bun.spawn(input);
      },
    });

    try {
      const { task } = manager.start(conflictOnceAdapter, shellDiscovery, {
        prompt: "review",
        cwd: dir,
        timeoutMs: 5_000,
      });
      const result = await waitForTask(manager, task.id);

      expect(spawns).toBe(2);
      expect(result.status).toBe("succeeded");
      expect(result.stdout).toBe("answer\n");
      expect(result.stderr).toBe("");
      expect(result.startupRestarts).toBe(1);
      const restarts = result.events.filter((event) => event.type === "restart");
      expect(restarts).toHaveLength(1);
      expect(restarts[0]?.message).toContain("database is locked");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not restart a failure without the adapter's startup conflict", async () => {
    let spawns = 0;
    const manager = new TaskManager({
      startupRestartDelayMs: 10,
      spawn: (input) => {
        spawns += 1;
        return Bun.spawn(input);
      },
    });
    const { task } = manager.start({ ...conflictOnceAdapter, startupConflict: undefined }, shellDiscovery, {
      prompt: "review",
      cwd: mkdtempSync(join(tmpdir(), "ennodia-no-conflict-")),
      timeoutMs: 5_000,
    });
    const result = await waitForTask(manager, task.id);
    rmSync(result.cwd, { recursive: true, force: true });

    expect(spawns).toBe(1);
    expect(result.status).toBe("failed");
    expect(result.startupRestarts).toBeUndefined();
    expect(result.stderr).toContain("database is locked");
  });

  it("stops restarting after three startup conflicts", async () => {
    let spawns = 0;
    const manager = new TaskManager({
      startupRestartDelayMs: 5,
      spawn: (input) => {
        spawns += 1;
        return Bun.spawn(input);
      },
    });
    const { task } = manager.start(alwaysConflictAdapter, shellDiscovery, {
      prompt: "review",
      timeoutMs: 5_000,
    });
    const result = await waitForTask(manager, task.id);

    expect(spawns).toBe(4);
    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(1);
    expect(result.startupRestarts).toBe(3);
    expect(result.events.filter((event) => event.type === "restart")).toHaveLength(3);
  });

  it("does not restart a task cancelled while it waits to restart", async () => {
    let spawns = 0;
    const manager = new TaskManager({
      startupRestartDelayMs: 300,
      spawn: (input) => {
        spawns += 1;
        return Bun.spawn(input);
      },
    });
    const { task } = manager.start(alwaysConflictAdapter, shellDiscovery, {
      prompt: "review",
      timeoutMs: 5_000,
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (manager.get(task.id)?.events.some((event) => event.type === "restart")) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    manager.cancel(task.id);
    const result = await waitForTask(manager, task.id);

    expect(spawns).toBe(1);
    expect(result.status).toBe("cancelled");
    expect(result.startupRestarts).toBeUndefined();
  });

  it("does not store periodic ticks as task events", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(cancellableAdapter, bunDiscovery, {
      prompt: "",
      timeoutMs: 5_000,
    });

    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const running = manager.get(task.id);
    manager.cancel(task.id);
    await waitForTask(manager, task.id);

    expect(running?.status).toBe("running");
    expect(running?.events.map((event) => event.type)).toEqual(["started"]);
  });

  it("returns lightweight task list views by default", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(echoAdapter, echoDiscovery, {
      prompt: "compact",
      timeoutMs: 5_000,
    });

    await waitForTask(manager, task.id);
    const [listed] = manager.list();

    expect(listed).toBeDefined();
    expect(listed.stdout).toBe("");
    expect(listed.stderr).toBe("");
    expect(listed.events).toEqual([]);
    expect(listed.stdoutChars).toBeGreaterThan(0);
    expect(listed.eventCount).toBeGreaterThan(0);
  });

  it("evicts old terminal tasks after the configured history cap", async () => {
    const manager = new TaskManager({ maxTasks: 1 });

    const first = manager.start(echoAdapter, echoDiscovery, {
      prompt: "first",
      timeoutMs: 5_000,
    }).task;
    await waitForTask(manager, first.id);

    const second = manager.start(echoAdapter, echoDiscovery, {
      prompt: "second",
      timeoutMs: 5_000,
    }).task;
    await waitForTask(manager, second.id);

    expect(manager.get(first.id)).toBeUndefined();
    expect(manager.get(second.id)?.status).toBe("succeeded");
  });

  it("can return bounded output and events", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(echoAdapter, echoDiscovery, {
      prompt: "abcdef",
      timeoutMs: 5_000,
    });

    await waitForTask(manager, task.id);
    const bounded = manager.get(task.id, {
      includeOutput: true,
      includeEvents: true,
      maxOutputChars: 4,
      maxEvents: 1,
    });

    expect(bounded?.stdout).toBe(manager.get(task.id)!.stdout.slice(-4));
    expect(bounded?.events).toHaveLength(1);

    const withoutEvents = manager.get(task.id, {
      includeEvents: true,
      maxEvents: 0,
    });
    expect(withoutEvents?.events).toEqual([]);
  });

  it("only marks a task terminal after stdout and stderr drain", async () => {
    const manager = new TaskManager();

    for (let attempt = 0; attempt < 20; attempt += 1) {
      const { task } = manager.start(largeOutputAdapter, bunDiscovery, {
        prompt: "",
        timeoutMs: 10_000,
      });

      const result = await waitForTask(manager, task.id);

      expect(result.status).toBe("succeeded");
      expect(result.exitCode).toBe(0);
      expect(result.stdout.length).toBe(LARGE_STDOUT_CHARS);
      expect(result.stdoutChars).toBe(LARGE_STDOUT_CHARS);
      expect(result.stdout.slice(0, 8)).toBe("xxxxxxxx");
      expect(result.stdout.slice(-8)).toBe("xxxxxxxx");
    }
  }, 20_000);

  it("exposes cancel requests without marking the task terminal early", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(cancellableAdapter, bunDiscovery, {
      prompt: "",
      timeoutMs: 5_000,
    });

    const cancelling = manager.cancel(task.id);
    expect(cancelling.status).toBe("running");
    expect(cancelling.cancelRequested).toBe(true);

    const result = await waitForTask(manager, task.id);
    expect(result.status).toBe("cancelled");
    expect(result.cancelRequested).toBe(true);
    expect(result.timedOut).toBe(false);
  });

  it("fails visibly instead of hanging when output drain times out", async () => {
    const manager = new TaskManager({ drainTimeoutMs: 100 });
    const { task } = manager.start(heldOpenOutputAdapter, shellDiscovery, {
      prompt: "",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(0);
    expect(result.drainTimedOut).toBe(true);
    expect(result.events.some((event) =>
      event.message?.includes("Output drain timed out"),
    )).toBe(true);
  }, 10_000);

  it("rejects new starts and cancels running tasks during shutdown", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(cancellableAdapter, bunDiscovery, {
      prompt: "",
      timeoutMs: 10_000,
    });

    const shutdown = manager.shutdown({ deadlineMs: 1_000 });
    expect(() =>
      manager.start(echoAdapter, echoDiscovery, {
        prompt: "late",
        timeoutMs: 5_000,
      })
    ).toThrow("TaskManager is shutting down.");

    await shutdown;
    const result = manager.get(task.id);

    expect(result?.status).toBe("cancelled");
    expect(result?.cancelRequested).toBe(true);
    expect(result?.events.some((event) =>
      event.message === "Cancellation requested by shutdown.",
    )).toBe(true);
  });

  it("force-kills tasks that ignore graceful shutdown", async () => {
    const manager = new TaskManager({ drainTimeoutMs: 50 });
    const { task } = manager.start(ignoreTerminationAdapter, shellDiscovery, {
      prompt: "",
      timeoutMs: 10_000,
    });

    await new Promise((resolve) => setTimeout(resolve, 50));
    await manager.shutdown({ deadlineMs: 50 });
    const result = manager.get(task.id);

    expect(result?.status).toBe("cancelled");
    expect(result?.cancelRequested).toBe(true);
    expect(result?.events.some((event) =>
      event.message?.includes("force-killing task"),
    )).toBe(true);
  }, 10_000);

  it("augments prompts with skills and exposes them in the trace", async () => {
    const manager = new TaskManager();
    const skills = [
      {
        id: "test-skill-1",
        name: "test-skill-1",
        version: "1.0.0",
        description: "Test description",
        instructions: "Always add tests.",
        hash: "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
        source: "project" as const,
        path: "/tmp/test-skill-1.md",
        harnessIds: ["echo-agent"],
        installations: [],
        native: true,
      },
    ];

    const { task } = manager.start(echoAdapter, echoDiscovery, {
      prompt: "hello",
      timeoutMs: 5_000,
      skills,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    expect(result.promptPreview).toBe("hello");
    expect(result.appliedSkills).toBeDefined();
    expect(result.appliedSkills).toHaveLength(1);
    expect(result.appliedSkills?.[0].id).toBe("test-skill-1");
    expect(result.appliedSkills?.[0].name).toBe("test-skill-1");
    expect(result.appliedSkills?.[0].version).toBe("1.0.0");
    expect(result.appliedSkills?.[0].hash).toBe("1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef");
    expect(result.appliedSkills?.[0].source).toBe("project");
    expect(result.appliedSkills?.[0].harnessIds).toContain("echo-agent");
    expect(result.appliedSkills?.[0].native).toBe(true);
    expect(result.stdout).toContain("Use the installed Agent Skills named: test-skill-1.");
    expect(result.stdout).not.toContain("Always add tests.");
    expect(result.stdout).toContain("hello");
  });

  it("isolates cwd so concurrent tasks writing the same filename don't clobber each other", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-test-"));
    writeFileSync(join(sharedCwd, "marker.txt"), "original");

    const manager = new TaskManager();
    const isolatedCwds: string[] = [];
    try {
      const first = manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "first",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;
      const second = manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "second",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;
      isolatedCwds.push(first.cwd, second.cwd);

      expect(first.cwd).not.toBe(second.cwd);
      expect(existsSync(first.cwd)).toBe(true);
      expect(existsSync(second.cwd)).toBe(true);

      const firstResult = await waitForTask(manager, first.id);
      const secondResult = await waitForTask(manager, second.id);

      expect(firstResult.status).toBe("succeeded");
      expect(secondResult.status).toBe("succeeded");
      expect(firstResult.isolatedFrom).toBe(sharedCwd);
      expect(secondResult.isolatedFrom).toBe(sharedCwd);
      expect(firstResult.stdout).toStartWith("first\n\n<ennodia-execution-notice>");
      expect(secondResult.stdout).toStartWith("second\n\n<ennodia-execution-notice>");
      expect(existsSync(firstResult.cwd)).toBe(false);
      expect(existsSync(secondResult.cwd)).toBe(false);
      expect(readFileSync(join(sharedCwd, "marker.txt"), "utf8")).toBe("original");
    } finally {
      await manager.shutdown();
      for (const isolatedCwd of isolatedCwds) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("removes an isolated cwd when a task fails", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-failure-"));
    const manager = new TaskManager();
    let isolatedCwd: string | undefined;

    try {
      const task = manager.start(failingAdapter, echoDiscovery, {
        prompt: "fail",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;
      isolatedCwd = task.cwd;

      const result = await waitForTask(manager, task.id);

      expect(result.status).toBe("failed");
      expect(result.exitCode).toBe(7);
      expect(existsSync(isolatedCwd)).toBe(false);
      expect(existsSync(sharedCwd)).toBe(true);
    } finally {
      await manager.shutdown();
      if (isolatedCwd) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("removes an isolated cwd when a task times out", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-timeout-"));
    const manager = new TaskManager();
    let isolatedCwd: string | undefined;

    try {
      const task = manager.start(isolatedCancellableAdapter, bunDiscovery, {
        prompt: "timeout",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 25,
      }).task;
      isolatedCwd = task.cwd;

      const result = await waitForTask(manager, task.id);

      expect(result.status).toBe("failed");
      expect(result.timedOut).toBe(true);
      expect(existsSync(isolatedCwd)).toBe(false);
      expect(existsSync(sharedCwd)).toBe(true);
    } finally {
      await manager.shutdown();
      if (isolatedCwd) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("removes an isolated cwd when a task is cancelled", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-cancel-"));
    const manager = new TaskManager();
    let isolatedCwd: string | undefined;

    try {
      const task = manager.start(isolatedCancellableAdapter, bunDiscovery, {
        prompt: "cancel",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;
      isolatedCwd = task.cwd;
      manager.cancel(task.id);

      const result = await waitForTask(manager, task.id);

      expect(result.status).toBe("cancelled");
      expect(existsSync(isolatedCwd)).toBe(false);
      expect(existsSync(sharedCwd)).toBe(true);
    } finally {
      await manager.shutdown();
      if (isolatedCwd) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("removes an isolated cwd during shutdown", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-shutdown-"));
    const manager = new TaskManager();
    let isolatedCwd: string | undefined;

    try {
      const task = manager.start(isolatedCancellableAdapter, bunDiscovery, {
        prompt: "shutdown",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 10_000,
      }).task;
      isolatedCwd = task.cwd;

      await manager.shutdown({ deadlineMs: 1_000 });

      expect(manager.get(task.id)?.status).toBe("cancelled");
      expect(existsSync(isolatedCwd)).toBe(false);
      expect(existsSync(sharedCwd)).toBe(true);
    } finally {
      await manager.shutdown();
      if (isolatedCwd) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("removes only its owned isolated cwd when an adapter overrides cwd", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-source-"));
    const adapterCwd = mkdtempSync(join(tmpdir(), "ennodia-adapter-cwd-"));
    const manager = new TaskManager();
    let isolatedCwd: string | undefined;
    const overridingAdapter: HarnessAdapter = {
      id: "cwd-override-agent",
      name: "CWD Override Agent",
      kind: "cli",
      commandCandidates: ["sh"],
      capabilities: ["smoke-test"],
      buildCommand: (commandPath, input) => {
        isolatedCwd = input.cwd;
        return {
          command: commandPath,
          args: ["-c", "exit 0"],
          cwd: adapterCwd,
        };
      },
    };

    try {
      const task = manager.start(overridingAdapter, echoDiscovery, {
        prompt: "override",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;

      expect(task.cwd).toBe(adapterCwd);
      expect(isolatedCwd).toBeDefined();
      expect(isolatedCwd).not.toBe(adapterCwd);

      const result = await waitForTask(manager, task.id);

      expect(result.status).toBe("succeeded");
      expect(existsSync(isolatedCwd!)).toBe(false);
      expect(existsSync(sharedCwd)).toBe(true);
      expect(existsSync(adapterCwd)).toBe(true);
    } finally {
      await manager.shutdown();
      if (isolatedCwd) {
        rmSync(isolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
      rmSync(adapterCwd, { recursive: true, force: true });
    }
  });

  it("keeps cleanup ownership when pruning cannot remove an isolated cwd", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-isolate-retry-"));
    let firstIsolatedCwd: string | undefined;
    let secondIsolatedCwd: string | undefined;
    let firstCleanupAttempts = 0;
    const manager = new TaskManager({
      maxTasks: 1,
      removeIsolatedCwd: (path) => {
        if (path === firstIsolatedCwd) {
          firstCleanupAttempts += 1;
          if (firstCleanupAttempts <= 3) {
            throw new Error("injected cleanup failure");
          }
        }
        rmSync(path, { recursive: true, force: true });
      },
    });

    try {
      const first = manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "first",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 5_000,
      }).task;
      firstIsolatedCwd = first.cwd;
      const firstResult = await manager.waitForTerminal(first.id, 1_000);

      expect(firstResult?.status).toBe("succeeded");
      expect(firstCleanupAttempts).toBe(1);
      expect(existsSync(firstIsolatedCwd)).toBe(true);

      const second = manager.start(isolatedCancellableAdapter, bunDiscovery, {
        prompt: "second",
        cwd: sharedCwd,
        isolateCwd: true,
        timeoutMs: 10_000,
      }).task;
      secondIsolatedCwd = second.cwd;

      expect(firstCleanupAttempts).toBe(2);
      expect(manager.get(first.id)).toBeDefined();
      expect(existsSync(firstIsolatedCwd)).toBe(true);

      await manager.shutdown({ deadlineMs: 1_000 });

      expect(firstCleanupAttempts).toBe(4);
      expect(manager.get(first.id)).toBeDefined();
      expect(existsSync(firstIsolatedCwd)).toBe(false);
      expect(existsSync(secondIsolatedCwd)).toBe(false);
    } finally {
      await manager.shutdown();
      if (firstIsolatedCwd) {
        rmSync(firstIsolatedCwd, { recursive: true, force: true });
      }
      if (secondIsolatedCwd) {
        rmSync(secondIsolatedCwd, { recursive: true, force: true });
      }
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("does not isolate cwd when isolateCwd is not requested", async () => {
    const sharedCwd = mkdtempSync(join(tmpdir(), "ennodia-no-isolate-test-"));

    const manager = new TaskManager();
    try {
      const { task } = manager.start(writeMarkerAdapter, echoDiscovery, {
        prompt: "hello",
        cwd: sharedCwd,
        timeoutMs: 5_000,
      });
      const result = await waitForTask(manager, task.id);

      expect(result.cwd).toBe(sharedCwd);
      expect(result.isolatedFrom).toBeUndefined();
    } finally {
      rmSync(sharedCwd, { recursive: true, force: true });
    }
  });

  it("isolates the process cwd when cwd is omitted", async () => {
    // Exercise an omitted cwd in a separate process so unrelated ignored
    // checkout artifacts and symlinks cannot contaminate this fixture.
    const dir = mkdtempSync(join(tmpdir(), "ennodia-default-cwd-test-"));
    writeFileSync(join(dir, "source.txt"), "fixture source");
    const script = `
      import { TaskManager } from ${JSON.stringify(join(import.meta.dir, "tasks.ts"))};
      import { readFileSync } from "node:fs";
      import { join } from "node:path";
      const manager = new TaskManager();
      const adapter = { id: "fixture", name: "Fixture", kind: "cli", commandCandidates: [], capabilities: [],
        buildCommand: (path, input) => ({command: path, args: ["-e", "console.log(process.argv[1])", input.prompt], cwd: input.cwd}) };
      const discovery = {...adapter, available: true, runnable: true, commandPath: process.execPath, notes: []};
      try {
        const {task} = manager.start(adapter, discovery, {prompt: "default cwd", isolateCwd: true, timeoutMs: 5000});
        const copied = readFileSync(join(task.cwd, "source.txt"), "utf8");
        const result = await manager.waitForTerminal(task.id, 5000);
        console.log(JSON.stringify({task, copied, result}));
      } finally { await manager.shutdown(); }
    `;
    try {
      const child = Bun.spawn([process.execPath, "-e", script], {cwd: dir, stdout: "pipe", stderr: "pipe"});
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect(stderr).toBe("");
      expect(exit).toBe(0);
      const {task, copied, result} = JSON.parse(stdout);
      expect(task.cwd).not.toBe(dir);
      expect(task.isolatedFrom).toBe(realpathSync(dir));
      expect(copied).toBe("fixture source");
      expect(result.status).toBe("succeeded");
      expect(result.stdout).toStartWith("default cwd\n\n<ennodia-execution-notice>");
      expect(result.isolatedFrom).toBe(realpathSync(dir));
      expect(existsSync(result.cwd)).toBe(false);
    } finally { rmSync(dir, {recursive: true, force: true}); }
  });

  it("captures a clean final message from an adapter-written file, separate from raw stdout", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(finalMessageAdapter, echoDiscovery, {
      prompt: "hello",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    expect(result.finalMessage).toBe("clean answer");
    expect(manager.get(task.id, { maxOutputChars: 5 })?.finalMessage).toHaveLength(5);
    expect(manager.get(task.id, { maxOutputChars: 0 })?.finalMessage).toBe("");
    expect(manager.get(task.id, { includeOutput: false })?.hasOutput).toBe(true);
    expect(result.stdout).toContain("noisy transcript");
    expect(result.stdout).not.toBe("clean answer");
  });

  it("records requested model and reasoning effort in the task receipt", async () => {
    const manager = new TaskManager();
    const adapter: HarnessAdapter = {
      ...echoAdapter,
      id: "codex",
      name: "Codex fixture",
      supportsReasoningEffort: true,
    };
    const discovery: HarnessDiscovery = { ...echoDiscovery, id: adapter.id, name: adapter.name };
    const { task } = manager.start(adapter, discovery, {
      prompt: "hello",
      model: "gpt-5.6-luna",
      reasoningEffort: "max",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.model).toBe("gpt-5.6-luna");
    expect(result.reasoningEffort).toBe("max");
  });

  it("does not report a complete usage total from truncated capture", async () => {
    const manager = new TaskManager();
    const adapter: HarnessAdapter = {
      ...usageReportingAdapter,
      buildCommand: () => ({
        command: process.execPath,
        args: ["-e", 'process.stdout.write("x".repeat(210000) + "\\ntokens used\\n42,586\\n")'],
      }),
    };
    const { task } = manager.start(adapter, echoDiscovery, { prompt: "test", timeoutMs: 5000 });
    const result = await waitForTask(manager, task.id);
    expect(result.status).toBe("succeeded");
    expect(result.captureTruncated).toBe(true);
    expect(result.usage).toBeUndefined();
  });

  it("extracts best-effort usage via the adapter's extractUsage hook", async () => {
    const manager = new TaskManager();
    const { task } = manager.start(usageReportingAdapter, echoDiscovery, {
      prompt: "hello",
      timeoutMs: 5_000,
    });

    const result = await waitForTask(manager, task.id);

    expect(result.status).toBe("succeeded");
    expect(result.usage?.tokensUsed).toBe(42586);
  });

  it("tells Antigravity the limit Ennodia enforces when the caller sets no timeout", async () => {
    const adapter = harnessAdapters.find((candidate) => candidate.id === "antigravity")!;
    let argv: string[] = [];
    const manager = new TaskManager({
      spawn: (input) => {
        argv = input.cmd;
        return Bun.spawn({ ...input, cmd: ["/bin/sh", "-c", "printf done"] });
      },
    });

    const { task } = manager.start(adapter, { ...echoDiscovery, id: adapter.id, name: adapter.name }, {
      prompt: "hello",
    });
    await waitForTask(manager, task.id);

    expect(task.timeoutSource).toBe("task-manager-default");
    expect(task.timeoutMs).toBe(600_000);
    expect(argv[argv.indexOf("--print-timeout") + 1]).toBe("600s");
  });

  it("reads the answer from the final message, then stdout, then stderr", () => {
    expect(taskAnswerText({ finalMessage: " final ", stdout: "transcript", stderr: "logs" })).toBe("final");
    expect(taskAnswerText({ finalMessage: "  ", stdout: " answer\n", stderr: "tool logs" })).toBe("answer");
    expect(taskAnswerText({ stdout: "\n", stderr: " only stderr \n" })).toBe("only stderr");
    expect(taskAnswerText({ stdout: "", stderr: "" })).toBe("");
  });

  it("names the operating-system limit a long prompt would hit", () => {
    const env = { PATH: "/usr/bin", HOME: "/home/me" };
    const command = (promptBytes: number) => ["/usr/bin/agent", "run", "--", "x".repeat(promptBytes)];

    expect(argumentLimitProblem(command(131_071), env, "linux")).toBeUndefined();
    expect(argumentLimitProblem(command(131_072), env, "linux")).toContain("131072 bytes in one command argument, and Linux allows 131071");
    // Two-byte characters count as bytes, not as characters.
    expect(argumentLimitProblem(["agent", "é".repeat(70_000)], env, "linux")).toContain("140000 bytes");

    expect(argumentLimitProblem(command(900_000), env, "darwin")).toBeUndefined();
    expect(argumentLimitProblem(command(1_100_000), env, "darwin")).toContain("macOS allows about");
    expect(argumentLimitProblem(command(1_000), { ...env, BIG: "y".repeat(1_100_000) }, "darwin")).toContain("arguments and environment");

    expect(argumentLimitProblem(command(30_000), env, "win32")).toBeUndefined();
    expect(argumentLimitProblem(command(33_000), env, "win32")).toContain("Windows allows about 32000");

    for (const platform of ["linux", "darwin", "win32"] as const) {
      expect(argumentLimitProblem(command(2_000_000), env, platform)).toContain("Put the long material in a file under the working directory");
    }
  });

  it("refuses an oversized prompt before starting a process", () => {
    let spawned = false;
    const manager = new TaskManager({
      spawn: (input) => {
        spawned = true;
        return Bun.spawn(input);
      },
    });

    // 2 MB exceeds the limit on Linux, macOS and Windows.
    expect(() => manager.start(echoAdapter, echoDiscovery, { prompt: "x".repeat(2_000_000), timeoutMs: 5_000 }))
      .toThrow("The prompt is too large to start the agent");
    expect(spawned).toBe(false);
    expect(manager.list()).toEqual([]);
  });

  it("starts workers without the local bin directories that npm puts on PATH", async () => {
    const original = process.env.PATH;
    const pathAdapter: HarnessAdapter = {
      ...echoAdapter,
      buildCommand: (commandPath) => ({ command: commandPath, args: ["-c", 'printf "%s" "$PATH"'] }),
    };
    const manager = new TaskManager();
    process.env.PATH = `/work/project/node_modules/.bin:/work/node_modules/.bin:relative/bin:${original ?? "/usr/bin:/bin"}`;

    try {
      const { task } = manager.start(pathAdapter, echoDiscovery, { prompt: "hello", timeoutMs: 5_000 });
      const result = await waitForTask(manager, task.id);
      const entries = result.stdout.split(":");

      expect(result.status).toBe("succeeded");
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.some((entry) => entry.includes("node_modules/.bin"))).toBe(false);
      expect(entries).not.toContain("relative/bin");
      expect(entries).toContain("/usr/bin");
    } finally {
      if (original === undefined) delete process.env.PATH;
      else process.env.PATH = original;
    }
  });
});

const echoAdapter: HarnessAdapter = {
  id: "echo-agent",
  name: "Echo Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      "printf 'stdout:%s\\n' \"$1\"; printf 'stderr:trace\\n' >&2",
      "echo-agent",
      input.prompt,
    ],
  }),
};

const echoDiscovery: HarnessDiscovery = {
  id: echoAdapter.id,
  name: echoAdapter.name,
  kind: echoAdapter.kind,
  available: true,
  runnable: true,
  commandPath: "/bin/sh",
  capabilities: echoAdapter.capabilities,
  notes: [],
};

const writeMarkerAdapter: HarnessAdapter = {
  id: "write-marker-agent",
  name: "Write Marker Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      'printf "%s" "$1" > marker.txt; printf "%s" "$1"',
      "write-marker-agent",
      input.prompt,
    ],
    cwd: input.cwd,
  }),
};

const failingAdapter: HarnessAdapter = {
  id: "failing-agent",
  name: "Failing Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: ["-c", "exit 7"],
    cwd: input.cwd,
  }),
};

const finalMessageAdapter: HarnessAdapter = {
  id: "final-message-agent",
  name: "Final Message Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      'printf "noisy transcript\\n"; [ -n "$1" ] && printf "%s" "clean answer" > "$1"',
      "final-message-agent",
      input.finalMessagePath ?? "",
    ],
  }),
};

const usageReportingAdapter: HarnessAdapter = {
  id: "usage-reporting-agent",
  name: "Usage Reporting Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-c", 'printf "tokens used\\n42,586\\n"'],
  }),
  extractUsage: (stdout) => {
    const match = /tokens used\s*\n\s*([\d,]+)/i.exec(stdout);
    if (!match) {
      return undefined;
    }

    const tokensUsed = Number(match[1].replace(/,/g, ""));
    return Number.isFinite(tokensUsed) ? { tokensUsed } : undefined;
  },
};

const stdinEchoAdapter: HarnessAdapter = {
  id: "stdin-echo-agent",
  name: "Stdin Echo Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: ["-c", "IFS= read -r line; printf 'stdin:%s\\n' \"$line\""],
    stdin: input.prompt,
  }),
};

const LARGE_STDOUT_CHARS = 180_000;

const largeOutputAdapter: HarnessAdapter = {
  id: "large-output-agent",
  name: "Large Output Agent",
  kind: "cli",
  commandCandidates: [process.execPath],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: [
      "-e",
      `process.stdout.write("x".repeat(${LARGE_STDOUT_CHARS}));`,
    ],
  }),
};

const cancellableAdapter: HarnessAdapter = {
  id: "cancellable-agent",
  name: "Cancellable Agent",
  kind: "cli",
  commandCandidates: [process.execPath],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-e", "setTimeout(() => {}, 10_000);"],
  }),
};

const isolatedCancellableAdapter: HarnessAdapter = {
  ...cancellableAdapter,
  id: "isolated-cancellable-agent",
  name: "Isolated Cancellable Agent",
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: ["-e", "setTimeout(() => {}, 10_000);"],
    cwd: input.cwd,
  }),
};

const heldOpenOutputAdapter: HarnessAdapter = {
  id: "held-open-output-agent",
  name: "Held Open Output Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-c", "sleep 1 & exit 0"],
  }),
};

const ignoreTerminationAdapter: HarnessAdapter = {
  id: "ignore-termination-agent",
  name: "Ignore Termination Agent",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-c", "trap '' TERM; while :; do :; done"],
  }),
};

// Prints the prompt and the separate notice, like a CLI with a
// system-prompt flag.
const systemNoticeAdapter: HarnessAdapter = {
  id: "system-notice",
  name: "System Notice",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  systemNotices: true,
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: ["-c", "printf 'prompt:%s\\n---\\nnotice:%s' \"$1\" \"$2\"", "system-notice", input.prompt, input.systemNotice ?? ""],
  }),
};

// Fails like a CLI that lost a race for its local database, once per
// working directory, then answers.
const conflictOnceAdapter: HarnessAdapter = {
  id: "conflict-once",
  name: "Conflict Once",
  kind: "cli",
  commandCandidates: ["sh"],
  capabilities: ["smoke-test"],
  startupConflict: /database is locked/i,
  buildCommand: (commandPath, input) => ({
    command: commandPath,
    args: [
      "-c",
      "if [ -f started ]; then echo answer; else touch started; echo 'Error: Unexpected error' >&2; echo 'database is locked' >&2; exit 1; fi",
    ],
    cwd: input.cwd,
  }),
};

const alwaysConflictAdapter: HarnessAdapter = {
  ...conflictOnceAdapter,
  id: "always-conflict",
  name: "Always Conflict",
  buildCommand: (commandPath) => ({
    command: commandPath,
    args: ["-c", "echo 'database is locked' >&2; exit 1"],
  }),
};

const bunDiscovery: HarnessDiscovery = {
  id: "bun-test-runner",
  name: "Bun Test Runner",
  kind: "cli",
  available: true,
  runnable: true,
  commandPath: process.execPath,
  capabilities: ["smoke-test"],
  notes: [],
};

const shellDiscovery: HarnessDiscovery = {
  id: "shell-test-runner",
  name: "Shell Test Runner",
  kind: "cli",
  available: true,
  runnable: true,
  commandPath: "/bin/sh",
  capabilities: ["smoke-test"],
  notes: [],
};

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
