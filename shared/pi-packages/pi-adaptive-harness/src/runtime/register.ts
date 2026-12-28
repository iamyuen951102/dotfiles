/**
 * Event and command registration.
 *
 * Kept separate from `HarnessRuntime` so the runtime can be unit tested without
 * a Pi instance, and so the wiring is one small, auditable file.
 */

import { HarnessRuntime, type RuntimeOptions } from "./harness.ts";
import type { PiApiLike, PiCommandContextLike, PiContextLike } from "../adapters/pi-types.ts";

export const COMMAND_NAME = "harness";

export function registerHarness(pi: PiApiLike, options: RuntimeOptions = {}): HarnessRuntime {
  const runtime = new HarnessRuntime(pi, options);

  pi.on("session_start", (_event, ctx: PiContextLike) => {
    runtime.init(ctx);
  });

  pi.on("session_shutdown", () => {
    runtime.shutdown();
  });

  pi.on("input", (event: never) => runtime.onInput(event));

  pi.on("before_agent_start", (event: never) => runtime.onBeforeAgentStart(event));

  pi.on("tool_call", async (event: never, ctx: PiContextLike) => runtime.onToolCall(event, ctx));

  pi.on("tool_execution_start", (event: never) => {
    runtime.onToolExecutionStart(event);
  });

  pi.on("tool_execution_end", (event: never) => {
    runtime.onToolExecutionEnd(event);
  });

  pi.on("tool_result", (event: never) => {
    runtime.onToolResult(event);
  });

  pi.on("turn_end", () => {
    runtime.onTurnEnd();
  });

  pi.on("agent_settled", async (event: never) => {
    await runtime.onAgentSettled(event);
  });

  // Never cancel compaction; only attach a checkpoint.
  pi.on("session_before_compact", () => {
    runtime.onBeforeCompact();
  });

  pi.on("session_compact", () => {
    runtime.onCompact();
  });

  pi.registerCommand(COMMAND_NAME, {
    description: "Adaptive harness: status, doctor, config, mode, plan, tools, pause, resume, cancel, disable",
    handler: (args: string, ctx: PiCommandContextLike) => runtime.handleCommand(args, ctx),
  });

  return runtime;
}
