---
title: Budgets and limits
description: How Ennodia estimates preflight input-token budgets and enforces local run limits before child agents start.
---

The tools on this page are in the [full tool set](/docs/reference/mcp-tools/#tool-sets). Add `--tools all` to the Ennodia server arguments to load them.

Ennodia can estimate the input-token budget before a costly run starts. The
estimate is a budget limit check, not a provider invoice. Child-task estimates
are lower bounds.

Harness system prompts, file reads, tool calls, and provider-side context are
not visible before the run.

Use it before parallel work or long reviews. Also use it when the user limits
cost, subscription use, or child-task count.

## What the estimate includes

`ennodia_estimate_budget` reports:

- selected harness count
- selected harness identifiers (IDs)
- if Compare is planned
- prompt input estimate
- potential Compare input from bounded candidate outputs: at most 24,000
  characters per candidate, the most one prompt shows, plus 10% for JSON encoding
- a reserve of up to 12,000 characters for the Judge analysis in the Advisor prompt
- subscription-limit check status when a supported local surface exposes it
- any exceeded local limits

The estimate does not claim to know provider billing, output tokens, tool-call
cost, cache behavior, harness-internal context, or private subscription quota.

## Estimate before a run

```json
{
  "tool": "ennodia_estimate_budget",
  "arguments": {
    "prompt": "Review this release.",
    "mode": "parallel",
    "compare": true,
    "maxOutputChars": 20000,
    "budget": {
      "maxChildTasks": 4,
      "maxEstimatedInputTokens": 120000
    }
  }
}
```

If the estimate is too high, use one or more of these changes:

- Set `mode: "single"`. In `auto` mode, a run starts three agents and Compare.
- Select fewer harnesses.
- Make the prompt shorter.
- Decrease `maxOutputChars`.
- Use a narrower first pass.

## Enforce limits on a run

The same budget object can be passed to `ennodia_run`:

```json
{
  "tool": "ennodia_run",
  "arguments": {
    "prompt": "Review this release.",
    "mode": "parallel",
    "compare": true,
    "maxOutputChars": 20000,
    "budget": {
      "maxChildTasks": 4,
      "maxEstimatedInputTokens": 120000
    }
  }
}
```

Ennodia checks these local limits before child tasks start. The run fails early
if estimated input tokens or the child-task count exceed a cap. Ennodia does
not start the excess model work.

## Subscription limits

Subscription quota checks are conservative by design. Ennodia uses only
supported local command-line interface (CLI) and application programming
interface (API) surfaces.

If a provider does not expose account quota through a supported surface,
Ennodia reports the limit as unknown. It does not inspect private account pages
or create an unsupported value.

Today every built-in harness reports subscription quota as unknown because no
supported local surface exposes a reliable account limit. An older fail-closed
quota gate has been retired until at least one current harness exposes a real
supported quota surface.

## Practical defaults

- Start with one agent and a narrow task: set `mode: "single"`. Add attempts when they address a specific uncertainty.
- Use `maxOutputChars` to keep Compare input bounded. In a run, `maxOutputChars: 0` skips Compare.
- Keep `maxChildTasks` set when the prompt may route to many adapters.
- Treat unknown subscription-limit status as a transparency signal, not proof
  that a run is cheap or expensive.

See the exact tool schema in
[Model Context Protocol (MCP) Tools](/docs/reference/mcp-tools/).
