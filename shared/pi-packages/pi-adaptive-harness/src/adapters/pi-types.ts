/**
 * Minimal structural view of the Pi extension API that this harness needs.
 *
 * Declared locally instead of importing the full `ExtensionAPI` type so the
 * modules stay unit-testable without Pi installed, and so an API change shows
 * up as a narrow, reviewable mismatch instead of a cascade.
 *
 * Every member below is verified against
 * `@earendil-works/pi-coding-agent@1.7.0` `dist/core/extensions/types.d.ts`.
 */

export interface PiToolInfo {
  name: string;
  description?: string;
  sourceInfo?: { path?: string; source?: string; scope?: string };
  exposure?: string;
  namespace?: { name?: string };
}

export interface PiCommandInfo {
  name: string;
  source?: string;
  sourceInfo?: { path?: string; scope?: string };
}

export interface PiSettingsLike {
  packages?: unknown;
  [key: string]: unknown;
}

export interface PiUiLike {
  notify(message: string, type?: "info" | "warning" | "error"): void;
  setStatus(key: string, text: string | undefined): void;
  confirm(title: string, message: string): Promise<boolean>;
  select(title: string, options: string[]): Promise<string | undefined>;
}

export interface PiSessionManagerLike {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getCwd(): string;
  getEntries(): readonly unknown[];
}

export interface PiContextLike {
  ui: PiUiLike;
  mode: "tui" | "rpc" | "json" | "print";
  hasUI: boolean;
  cwd: string;
  sessionManager: PiSessionManagerLike;
  getContextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
  /** Present in Pi 1.7.0; optional so older mock contexts still type-check. */
  isProjectTrusted?(): boolean;
  compact(options?: { customInstructions?: string }): void;
  isIdle(): boolean;
  signal?: AbortSignal;
}

export interface PiCommandContextLike extends PiContextLike {
  waitForIdle(): Promise<void>;
}

export interface PiExecResultLike {
  stdout: string;
  stderr: string;
  code: number;
  killed?: boolean;
  truncated?: boolean;
}

export interface PiApiLike {
  on(event: string, handler: (event: never, ctx: PiContextLike) => unknown): () => void;
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: PiCommandContextLike) => Promise<void> | void }): void;
  getActiveTools(): string[];
  getAllTools(): PiToolInfo[];
  setActiveTools(names: string[]): void;
  getCommands(): PiCommandInfo[];
  getSettings(): PiSettingsLike;
  appendEntry<T = unknown>(customType: string, data?: T): void;
  exec(command: string, args: string[], options?: { signal?: AbortSignal; timeout?: number; cwd?: string }): Promise<PiExecResultLike>;
  sendMessage<T = unknown>(
    message: { customType: string; content: string; display?: boolean; details?: T },
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): void;
}
