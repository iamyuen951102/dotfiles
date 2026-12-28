/**
 * Event payload decoders.
 *
 * Pi passes typed objects, but an extension must not trust shapes across
 * versions. Each decoder takes `unknown`, runs it through the JSON boundary,
 * and returns a small frozen view with defaults. Unknown fields are ignored.
 */

import { toJson } from "../core/redact.ts";
import { asObject, asString, type JsonObject } from "../adapters/json-value.ts";

export interface InputEventView {
  text: string;
  source: "interactive" | "rpc" | "extension" | "unknown";
  streaming: "steer" | "followUp" | undefined;
}

export interface AgentStartEventView {
  messageType: "user" | "custom" | "unknown";
  prompt: string;
}

export interface ToolCallEventView {
  toolName: string;
  toolCallId: string;
  input: JsonObject;
  parentToolCallId: string | undefined;
}

export interface ToolResultEventView {
  toolName: string;
  toolCallId: string;
  input: JsonObject;
  isError: boolean;
  exitCode: number | undefined;
  textPreview: string;
}

export interface AgentSettledEventView {
  aborted: boolean;
}

export interface ToolExecutionEventView {
  toolName: string;
  toolCallId: string;
  isError: boolean;
  args: JsonObject;
}

/** `tool_execution_start` payload view. */
export function decodeToolExecutionStart(event: unknown): ToolExecutionEventView {
  const object = decodeEvent(event);
  return {
    toolName: asString(object.toolName) ?? "",
    toolCallId: asString(object.toolCallId) ?? "",
    isError: false,
    args: asObject(object.args) ?? {},
  };
}

/** `tool_execution_end` payload view. */
export function decodeToolExecutionEnd(event: unknown): ToolExecutionEventView {
  const object = decodeEvent(event);
  return {
    toolName: asString(object.toolName) ?? "",
    toolCallId: asString(object.toolCallId) ?? "",
    isError: object.isError === true,
    args: asObject(object.args) ?? {},
  };
}

export interface SessionEventView {
  reason: string;
}

export function decodeEvent(event: unknown): JsonObject {
  const json = toJson(event);
  return asObject(json) ?? {};
}

function sourceOf(value: string | undefined): InputEventView["source"] {
  return value === "interactive" || value === "rpc" || value === "extension" ? value : "unknown";
}

export function decodeInputEvent(event: unknown): InputEventView {
  const object = decodeEvent(event);
  const streaming = asString(object.streamingBehavior);
  return {
    text: asString(object.text) ?? "",
    source: sourceOf(asString(object.source)),
    streaming: streaming === "steer" || streaming === "followUp" ? streaming : undefined,
  };
}

export function decodeAgentStartEvent(event: unknown): AgentStartEventView {
  const object = decodeEvent(event);
  const messageType = asString(object.messageType);
  return {
    messageType: messageType === "user" || messageType === "custom" ? messageType : "unknown",
    prompt: asString(object.prompt) ?? "",
  };
}

export function decodeToolCallEvent(event: unknown): ToolCallEventView {
  const object = decodeEvent(event);
  return {
    toolName: asString(object.toolName) ?? "",
    toolCallId: asString(object.toolCallId) ?? "",
    input: asObject(object.input) ?? {},
    parentToolCallId: asString(object.parentToolCallId),
  };
}

export interface ToolCallLike {
  input?: unknown;
}

export function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Return the *live* `event.input` object so policy can patch arguments.
 *
 * `decodeToolCallEvent` deep-copies through the JSON boundary by design; Pi
 * only applies mutations made to the original object, so this hook is the one
 * place where identity matters. The caller passes Pi's `ToolCallEvent`, whose
 * `input` is always a mutable record for the tools we inspect.
 */
export function mutableToolInput(event: ToolCallLike): Record<string, unknown> | undefined {
  const input = event.input;
  if (input === null || input === undefined) return undefined;
  if (typeof input !== "object" || Array.isArray(input)) return undefined;
  // SAFETY: the guard above establishes a non-null, non-array object; Pi tool
  // inputs are string-keyed records.
  return input as Record<string, unknown>;
}

function findExitCode(details: JsonObject | undefined, isError: boolean): number | undefined {
  if (!details) return isError ? 1 : undefined;
  const direct = details.exitCode;
  if (typeof direct === "number" && Number.isFinite(direct)) return direct;
  const code = details.code;
  if (typeof code === "number" && Number.isFinite(code)) return code;
  return isError ? 1 : undefined;
}

const PREVIEW_LIMIT = 400;

function preview(content: unknown): string {
  const json = toJson(content);
  if (typeof json === "string") return json.slice(0, PREVIEW_LIMIT);
  if (Array.isArray(json)) {
    const texts: string[] = [];
    for (const item of json) {
      const object = asObject(item);
      const text = asString(object?.text);
      if (text) texts.push(text);
    }
    return texts.join("\n").slice(0, PREVIEW_LIMIT);
  }
  const object = asObject(json);
  const text = asString(object?.text);
  return (text ?? "").slice(0, PREVIEW_LIMIT);
}

export function decodeToolResultEvent(event: unknown): ToolResultEventView {
  const object = decodeEvent(event);
  const isError = object.isError === true;
  return {
    toolName: asString(object.toolName) ?? "",
    toolCallId: asString(object.toolCallId) ?? "",
    input: asObject(object.input) ?? {},
    isError,
    exitCode: findExitCode(asObject(object.details), isError),
    textPreview: preview(object.content),
  };
}

export function decodeAgentSettledEvent(event: unknown): AgentSettledEventView {
  const object = decodeEvent(event);
  return { aborted: object.aborted === true };
}

export function decodeSessionEvent(event: unknown): SessionEventView {
  const object = decodeEvent(event);
  return { reason: asString(object.reason) ?? "unknown" };
}

export function decodeModelSelectEvent(event: unknown): { label: string } {
  const object = decodeEvent(event);
  const model = asObject(object.model);
  const provider = asString(model?.provider) ?? "unknown";
  const id = asString(model?.id) ?? "unknown";
  return { label: `${provider}/${id}` };
}
