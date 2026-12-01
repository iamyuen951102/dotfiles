/**
 * Agentlings — Pi extension (read-only session observer).
 *
 * Sends coarse lifecycle events to the local Agentlings pet over loopback TCP
 * (NDJSON, protocol v1). Hard rules:
 *
 *  - Never blocks the agent: all socket I/O is fire-and-forget with a bounded
 *    queue; handlers return immediately and never await the network.
 *  - Never sends prompt text, tool arguments, file contents, paths or error
 *    bodies. Only event categories, opaque ids, role and (opt-in) model name.
 *  - Never registers model-callable tools, never consumes model tokens, never
 *    changes tool results or the system prompt.
 *  - Runs fine when the pet is not installed or not running.
 *
 * Install: copy this file to `~/.pi/agent/extensions/agentlings.ts`, then
 * `/reload` in Pi. Disable with `/agentlings off`.
 */

import { connect, type Socket } from "node:net";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const PROTOCOL_VERSION = 1;
const MAX_QUEUE = 32;
const HEARTBEAT_MS = 5_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const MAX_FRAME_BYTES = 16 * 1024;

type PetState =
	| "idle"
	| "thinking"
	| "working"
	| "waiting_user"
	| "compacting"
	| "done"
	| "error"
	| "cancelled"
	| "disconnected";

type PromptKind = "select" | "confirm" | "input" | "editor" | "custom" | "other";

interface Endpoint {
	port: number;
	token: string;
	protocol: number;
}

interface Frame {
	type: string;
	[key: string]: unknown;
}

interface BridgeConfig {
	shareModel: boolean;
	shareProject: boolean;
}

function localAppData(): string {
	const fromEnv = process.env.LOCALAPPDATA;
	if (fromEnv && fromEnv.trim().length > 0) {
		return fromEnv;
	}
	return join(homedir(), "AppData", "Local");
}

function endpointPath(): string {
	return join(localAppData(), "Agentlings", "run", "endpoint.json");
}

function configPath(): string {
	const appData = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
	return join(appData, "Agentlings", "config.json");
}

function loadEndpoint(): Endpoint | null {
	try {
		const raw = readFileSync(endpointPath(), "utf8");
		const parsed = JSON.parse(raw) as Partial<Endpoint>;
		if (
			typeof parsed.port !== "number" ||
			parsed.port <= 0 ||
			parsed.port > 65535 ||
			typeof parsed.token !== "string" ||
			parsed.token.length < 16 ||
			parsed.protocol !== PROTOCOL_VERSION
		) {
			return null;
		}
		return { port: parsed.port, token: parsed.token, protocol: parsed.protocol };
	} catch {
		return null;
	}
}

function loadBridgeConfig(): BridgeConfig {
	try {
		const parsed = JSON.parse(readFileSync(configPath(), "utf8")) as {
			integration?: { shareModelName?: boolean; shareProjectName?: boolean };
		};
		return {
			shareModel: parsed.integration?.shareModelName !== false,
			shareProject: parsed.integration?.shareProjectName === true,
		};
	} catch {
		return { shareModel: true, shareProject: false };
	}
}

/** Opaque, stable ids only: never a file path. */
function opaqueSessionId(raw: string | undefined): string {
	if (raw && /^[A-Za-z0-9_.:-]{1,64}$/.test(raw)) {
		return raw;
	}
	const seed = raw ?? randomBytes(8).toString("hex");
	return "h" + createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

function projectName(cwd: string | undefined): string | null {
	if (!cwd) {
		return null;
	}
	const name = basename(cwd.replace(/[\\/]+$/, ""));
	return name.length > 0 ? name.slice(0, 64) : null;
}

class Bridge {
	private socket: Socket | null = null;
	private queue: string[] = [];
	private seq = 0;
	private readonly instanceId = randomBytes(8).toString("hex");
	private sessionId = opaqueSessionId(undefined);
	private parentSessionId: string | null = null;
	private role: "main" | "subagent" = "main";
	private enabled = true;
	private connecting = false;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private heartbeat: ReturnType<typeof setInterval> | null = null;
	private backoff = RECONNECT_MIN_MS;
	private config: BridgeConfig = { shareModel: true, shareProject: false };
	private lastState: PetState = "idle";
	private lastModel: string | null = null;
	private sent = 0;
	private dropped = 0;
	private lastError: string | null = null;

	start(ctx: ExtensionContext): void {
		this.config = loadBridgeConfig();
		const manager = ctx.sessionManager;
		const rawId = manager?.getSessionId?.();
		this.sessionId = opaqueSessionId(typeof rawId === "string" ? rawId : undefined);
		if (this.config.shareModel && ctx.model) {
			const provider = ctx.model.provider;
			const id = ctx.model.id;
			if (provider && id) {
				this.lastModel = `${provider}/${id}`;
			}
		}
		const header = manager?.getHeader?.() as { parentSession?: string } | undefined;
		if (header?.parentSession && header.parentSession !== rawId) {
			this.parentSessionId = opaqueSessionId(header.parentSession);
			this.role = "subagent";
		} else {
			this.parentSessionId = null;
			this.role = "main";
		}
		if (!this.enabled) {
			return;
		}
		if (this.socket && !this.socket.destroyed) {
			this.sendSnapshot("idle");
			return;
		}
		this.connect();
	}

	shutdown(): void {
		this.enqueue({ type: "goodbye", reason: "session_shutdown" }, false);
		this.flush();
		this.stopReconnect();
		if (this.heartbeat) {
			clearInterval(this.heartbeat);
			this.heartbeat = null;
		}
		try {
			this.socket?.end();
		} catch {
			/* ignore */
		}
		this.socket = null;
	}

	setEnabled(enabled: boolean): void {
		if (!enabled) {
			this.shutdown();
			this.enabled = false;
			this.queue = [];
			return;
		}
		this.enabled = true;
		{
			this.backoff = RECONNECT_MIN_MS;
			this.connect();
		}
	}

	isEnabled(): boolean {
		return this.enabled;
	}

	status(): string {
		const live = this.socket && !this.socket.destroyed;
		const endpoint = live ? "已连接" : "未连接";
		const error = this.lastError ? `，最近错误: ${this.lastError}` : "";
		return `Agentlings: ${endpoint}，已发送 ${this.sent} 条事件，丢弃 ${this.dropped} 条${error}`;
	}

	state(state: PetState, meta?: Record<string, unknown>): void {
		this.lastState = state;
		this.enqueue({ type: "state", state, meta: this.meta(meta) });
	}

	snapshot(state: PetState): void {
		this.lastState = state;
		this.sendSnapshot(state);
	}

	toolStarted(toolCallId: string | undefined): void {
		if (!toolCallId) {
			return;
		}
		this.enqueue({ type: "tool_started", toolCallId: this.toolId(toolCallId), meta: this.meta() });
	}

	toolFinished(toolCallId: string | undefined, failed: boolean): void {
		if (!toolCallId) {
			return;
		}
		this.enqueue({
			type: "tool_finished",
			toolCallId: this.toolId(toolCallId),
			failed,
			meta: this.meta(),
		});
	}

	promptStarted(kind: string | undefined): void {
		this.enqueue({ type: "prompt_started", kind: this.promptKind(kind), meta: this.meta() });
	}

	promptFinished(): void {
		this.enqueue({ type: "prompt_finished" });
	}

	compactionStarted(): void {
		this.enqueue({ type: "compaction_started", meta: this.meta() });
	}

	compactionFinished(failed: boolean): void {
		this.enqueue({ type: "compaction_finished", failed, meta: this.meta() });
	}

	modelSelected(model: { provider?: string; id?: string } | undefined): void {
		if (!model || !this.config.shareModel) {
			return;
		}
		const name = [model.provider, model.id].filter(Boolean).join("/");
		if (name.length === 0) {
			return;
		}
		this.lastModel = name;
		this.enqueue({ type: "state", state: this.lastState, meta: this.meta() });
	}

	private sendSnapshot(state: PetState): void {
		// A snapshot re-syncs the *current* state; terminal states are transient
		// events, so replaying an old "done" after a reconnect would make the pet
		// celebrate minutes later. Re-send idle instead.
		const snapshotState: PetState = state === "done" || state === "cancelled" || state === "error"
			? "idle"
			: state;
		this.enqueue({ type: "snapshot", state: snapshotState, meta: this.meta() }, true);
	}

	private toolId(raw: string): string {
		// Tool call ids are opaque; hash anything that is not plainly safe.
		if (/^[A-Za-z0-9_.:@\/-]{1,120}$/.test(raw)) {
			return raw;
		}
		return "t" + createHash("sha256").update(raw).digest("hex").slice(0, 32);
	}

	private promptKind(kind: string | undefined): PromptKind {
		switch (kind) {
			case "select":
			case "confirm":
			case "input":
			case "editor":
			case "custom":
				return kind;
			default:
				return "other";
		}
	}

	private meta(extra?: Record<string, unknown>): Record<string, unknown> {
		const meta: Record<string, unknown> = {};
		const model = (extra?.model as string | undefined) ?? this.lastModel;
		if (model && this.config.shareModel) {
			meta.model = model;
		}
		return meta;
	}

	private frame(body: Frame): Record<string, unknown> {
		this.seq += 1;
		return {
			version: PROTOCOL_VERSION,
			source: "pi",
			instanceId: this.instanceId,
			sessionId: this.sessionId,
			parentSessionId: this.parentSessionId,
			role: this.role,
			seq: this.seq,
			ts: new Date().toISOString(),
			...body,
		};
	}

	private enqueue(body: Frame, coalesce = true): void {
		if (!this.enabled) {
			return;
		}
		const line = JSON.stringify(this.frame(body));
		if (line.length > MAX_FRAME_BYTES) {
			this.dropped += 1;
			return;
		}
		if (coalesce && (body.type === "state" || body.type === "snapshot")) {
			// Keep only the newest state per connection; a snapshot always wins.
			const pendingState = this.queue.findIndex((queued) => {
				try {
					const parsed = JSON.parse(queued) as Frame;
					return parsed.type === "state" || parsed.type === "snapshot";
				} catch {
					return false;
				}
			});
			if (pendingState >= 0) {
				this.queue.splice(pendingState, 1);
			}
		}
		if (this.queue.length >= MAX_QUEUE) {
			this.queue.shift();
			this.dropped += 1;
		}
		this.queue.push(line);
		this.flush();
	}

	private connect(): void {
		if (!this.enabled || this.connecting) {
			return;
		}
		const endpoint = loadEndpoint();
		if (!endpoint) {
			this.lastError = "未找到运行文件（桌宠未启动？）";
			this.scheduleReconnect();
			return;
		}
		this.connecting = true;
		const socket = connect({ host: "127.0.0.1", port: endpoint.port });
		socket.setNoDelay(true);
		this.socket = socket;

		let buffer = "";
		socket.on("connect", () => {
			this.connecting = false;
			this.backoff = RECONNECT_MIN_MS;
			this.lastError = null;
			this.write({
				type: "hello",
				version: PROTOCOL_VERSION,
				client: "pi-extension",
				instanceId: this.instanceId,
				auth: endpoint.token,
			});
			this.sendSnapshot(this.lastState);
			this.heartbeat = setInterval(() => {
				this.enqueue({ type: "heartbeat" }, false);
			}, HEARTBEAT_MS);
			if (this.heartbeat && typeof this.heartbeat === "object" && "unref" in this.heartbeat) {
				(this.heartbeat as { unref: () => void }).unref();
			}
		});
		socket.on("data", (chunk: Buffer) => {
			buffer += chunk.toString("utf8");
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (line.length > 0) {
					this.handleServerFrame(line);
				}
				newline = buffer.indexOf("\n");
			}
			if (buffer.length > MAX_FRAME_BYTES) {
				// Defensive: drop runaway partial frames.
				buffer = "";
			}
		});
		socket.on("error", (error: Error) => {
			this.lastError = error.message.slice(0, 120);
		});
		socket.on("close", () => {
			this.connecting = false;
			this.socket = null;
			if (this.heartbeat) {
				clearInterval(this.heartbeat);
				this.heartbeat = null;
			}
			this.scheduleReconnect();
		});
	}

	private handleServerFrame(line: string): void {
		try {
			const parsed = JSON.parse(line) as { type?: string; message?: string };
			if (parsed.type === "error") {
				this.lastError = (parsed.message ?? "server error").slice(0, 120);
			}
		} catch {
			/* ignore malformed server frames */
		}
	}

	private flush(): void {
		if (!this.socket || this.socket.destroyed) {
			this.connect();
			return;
		}
		while (this.queue.length > 0) {
			const line = this.queue.shift() as string;
			if (!this.writeRaw(line)) {
				this.queue.unshift(line);
				break;
			}
		}
	}

	private write(body: Record<string, unknown>): boolean {
		return this.writeRaw(JSON.stringify(body));
	}

	private writeRaw(line: string): boolean {
		const socket = this.socket;
		if (!socket || socket.destroyed || !socket.writable) {
			return false;
		}
		try {
			socket.write(line + "\n");
			this.sent += 1;
			return true;
		} catch {
			return false;
		}
	}

	private scheduleReconnect(): void {
		if (!this.enabled || this.reconnectTimer) {
			return;
		}
		const jitter = Math.floor(Math.random() * 250);
		const delay = Math.min(this.backoff, RECONNECT_MAX_MS) + jitter;
		this.backoff = Math.min(this.backoff * 2, RECONNECT_MAX_MS);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
		if (
			this.reconnectTimer &&
			typeof this.reconnectTimer === "object" &&
			"unref" in this.reconnectTimer
		) {
			(this.reconnectTimer as { unref: () => void }).unref();
		}
	}

	private stopReconnect(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}
}

export default function agentlingsExtension(pi: ExtensionAPI): void {
	const bridge = new Bridge();

	pi.on("session_start", (_event, ctx) => {
		bridge.start(ctx);
	});

	pi.on("session_shutdown", () => {
		bridge.shutdown();
	});

	pi.on("agent_start", () => {
		bridge.state("thinking");
	});

	pi.on("turn_start", () => {
		bridge.state("thinking");
	});

	pi.on("tool_execution_start", (event) => {
		bridge.toolStarted(event.toolCallId);
	});

	pi.on("tool_execution_end", (event) => {
		bridge.toolFinished(event.toolCallId, event.isError === true);
	});

	pi.on("ui_prompt_start", (event) => {
		bridge.promptStarted(event.kind);
	});

	pi.on("ui_prompt_end", () => {
		bridge.promptFinished();
	});

	pi.on("session_before_compact", () => {
		bridge.compactionStarted();
	});

	pi.on("session_compact", () => {
		bridge.compactionFinished(false);
	});

	pi.on("session_compact_failed", () => {
		bridge.compactionFinished(true);
	});

	pi.on("agent_settled", (event) => {
		// The only reliable "final idle" signal: agent_end may still retry.
		bridge.state(event.aborted ? "cancelled" : "done");
	});

	pi.on("model_select", (event) => {
		bridge.modelSelected(event.model);
	});

	pi.registerCommand("agentlings", {
		description: "Agentlings 桌宠：status / on / off",
		handler: async (args, ctx) => {
			const command = args.trim().toLowerCase();
			if (command === "on") {
				bridge.setEnabled(true);
				ctx.ui.notify("Agentlings：已启用事件上报", "info");
				return;
			}
			if (command === "off") {
				bridge.setEnabled(false);
				ctx.ui.notify("Agentlings：已停止上报（Pi 不受影响）", "info");
				return;
			}
			ctx.ui.notify(bridge.status(), "info");
		},
	});
}
