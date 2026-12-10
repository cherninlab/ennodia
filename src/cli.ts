#!/usr/bin/env bun
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createDefaultEnnodiaCore, type EnnodiaCore } from "./core";
import { errorMessage } from "./internal";
import { createEnnodiaServer, TOOL_SETS, type ToolSet } from "./server";
import { ENNODIA_VERSION } from "./version";

const SHUTDOWN_DEADLINE_MS = 5_000;
const INSTALL_GUIDE = "https://ennodia.cherninlab.com/docs/install/";

// A person who runs the command by hand gets an answer, not a silent server
// that waits on standard input.
const info = infoRequest(process.argv.slice(2));
if (info === "version") {
  console.log(`ennodia ${ENNODIA_VERSION}`);
} else if (info === "help") {
  console.log(usage());
} else {
  const core = createDefaultEnnodiaCore();
  try {
    const command = parseCommand(process.argv.slice(2));
    await runMcp(core, command.tools);
  } catch (error) {
    console.error(errorMessage(error));
    await core.shutdown({ deadlineMs: SHUTDOWN_DEADLINE_MS });
    process.exit(1);
  }
}

type CliCommand = { kind: "mcp"; tools: ToolSet };

function infoRequest(args: string[]): "version" | "help" | undefined {
  if (args.includes("--help") || args.includes("-h")) return "help";
  if (args.includes("--version") || args.includes("-v")) return "version";
  return undefined;
}

function usage(): string {
  return [
    `ennodia ${ENNODIA_VERSION}`,
    "",
    "Local Model Context Protocol (MCP) server. An MCP client starts it and",
    "talks to it over standard input and output. It is not an interactive program.",
    "",
    "Usage: ennodia [--tools core|all]",
    "",
    `  --tools ${TOOL_SETS.join("|")}   Tool set to load. Default: core. ENNODIA_TOOLS sets the same.`,
    "  --version, -v      Print the version.",
    "  --help, -h         Print this text.",
    "",
    `Setup: ${INSTALL_GUIDE}`,
  ].join("\n");
}

async function runMcp(core: EnnodiaCore, tools: ToolSet): Promise<void> {
  const server = createEnnodiaServer(core, { tools });
  const transport = new StdioServerTransport();
  let shutdownPromise: Promise<void> | undefined;

  transport.onclose = () => {
    void shutdown("transport closed");
  };

  process.stdin.once("end", () => { void shutdown("stdin ended", 0); });
  process.stdin.once("close", () => { void shutdown("stdin closed", 0); });

  process.once("SIGINT", () => {
    void shutdown("SIGINT", 130);
  });

  process.once("SIGTERM", () => {
    void shutdown("SIGTERM", 143);
  });

  try {
    await server.connect(transport);
  } catch (error) {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    await core.shutdown({ deadlineMs: SHUTDOWN_DEADLINE_MS });
    process.exit(1);
  }

  async function shutdown(reason: string, exitCode?: number): Promise<void> {
    shutdownPromise ??= Promise.resolve().then(() =>
      closeAndShutdown(reason)
    );

    await shutdownPromise;

    if (exitCode !== undefined) {
      process.exit(exitCode);
    }
  }

  async function closeAndShutdown(reason: string): Promise<void> {
    try {
      await server.close();
    } catch (error) {
      console.error(
        `Failed to close MCP server after ${reason}: ${error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    await core.shutdown({ deadlineMs: SHUTDOWN_DEADLINE_MS });
  }
}

function parseCommand(args: string[]): CliCommand {
  // A flag wins over the environment, which suits MCP client configs.
  let tools = toolSetFromEnv(process.env.ENNODIA_TOOLS);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "io" || arg === "--io") {
      throw new Error(
        "Ennodia IO is the separate package `@cherninlab/ennodia-io`.",
      );
    }
    if (arg !== "--tools" && !arg.startsWith("--tools=")) throw new Error(`Unknown Ennodia command: ${arg}`);
    const value = arg === "--tools" ? args[++index] ?? "" : arg.slice("--tools=".length);
    if (!isToolSet(value)) throw new Error(`Unknown tool set: ${value}. Use ${TOOL_SETS.join(" or ")}.`);
    tools = value;
  }
  return { kind: "mcp", tools };
}

/** An unset or unsubstituted value, such as an MCP bundle placeholder, keeps
 * the core set instead of stopping the server. */
function toolSetFromEnv(value: string | undefined): ToolSet {
  if (!value?.trim()) return "core";
  if (isToolSet(value.trim())) return value.trim() as ToolSet;
  console.error(`Ignoring ENNODIA_TOOLS=${value}: use ${TOOL_SETS.join(" or ")}. Loading the core tools.`);
  return "core";
}

function isToolSet(value: string): value is ToolSet {
  return (TOOL_SETS as readonly string[]).includes(value);
}
