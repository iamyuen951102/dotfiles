/**
 * Redaction utilities.
 *
 * Everything that leaves this harness — traces, checkpoints, status output,
 * doctor reports, evidence summaries — passes through here first.
 *
 * Design notes:
 *  - Redaction is intentionally aggressive: false positives are acceptable,
 *    leaked credentials are not.
 *  - The module is pure and dependency free so it can be unit tested in
 *    isolation and reused from every layer.
 */

export type RedactionKind =
  | "api-key"
  | "bearer"
  | "jwt"
  | "aws-key"
  | "private-key-block"
  | "named-secret"
  | "url-credentials"
  | "long-hex";

export interface RedactionHit {
  kind: RedactionKind;
  /** Replaced with a stable placeholder; never contains the original value. */
  placeholder: string;
}

const PLACEHOLDER = (kind: RedactionKind): string => `[REDACTED:${kind}]`;

interface Rule {
  kind: RedactionKind;
  pattern: RegExp;
  /** When set, keep group 1 and redact group 2. */
  keepFirstGroup?: boolean;
  /** Shape of a `named-secret` match: quoted has 4 groups, bare has 3. */
  secretForm?: "quoted" | "bare";
  /** For named secrets: the value must contain a digit (filters type annotations). */
  requireDigit?: boolean;
}

const RULES: Rule[] = [
  // PEM / OpenSSH private key blocks (multiline).
  {
    kind: "private-key-block",
    pattern:
      /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
  },
  // Provider API keys.
  { kind: "api-key", pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "api-key", pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "api-key", pattern: /\bgsk_[A-Za-z0-9]{20,}\b/g },
  { kind: "api-key", pattern: /\bxai-[A-Za-z0-9]{20,}\b/g },
  { kind: "api-key", pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g },
  // VCS / cloud tokens.
  { kind: "api-key", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  { kind: "api-key", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { kind: "api-key", pattern: /\bglpat-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "api-key", pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g },
  { kind: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "aws-key", pattern: /\bASIA[0-9A-Z]{16}\b/g },
  // Bearer / basic auth headers.
  { kind: "bearer", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, keepFirstGroup: true },
  { kind: "bearer", pattern: /\bBasic\s+[A-Za-z0-9+/=]{12,}/gi, keepFirstGroup: true },
  // JWTs.
  { kind: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // Credentials embedded in URLs.
  { kind: "url-credentials", pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi },
  // Quoted assignment: api_key: "…", password='…'.
  {
    kind: "named-secret",
    secretForm: "quoted",
    pattern:
      /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|pwd|credential|authorization|private[_-]?key)[A-Za-z0-9_.-]*)(\s*[:=]\s*)(["'])([^"'\s]{8,})\3/gi,
  },
  // Env-style assignment: API_KEY=…, GITHUB_TOKEN=…
  {
    kind: "named-secret",
    secretForm: "bare",
    pattern: /\b([A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL))(\s*=\s*)([^\s"'`]{8,})/g,
  },
  // Unquoted assignment with a long, digit-bearing value (e.g. a 12+ char token).
  // The digit requirement keeps type annotations such as `token: number` out.
  {
    kind: "named-secret",
    secretForm: "bare",
    requireDigit: true,
    pattern:
      /\b([A-Za-z0-9_.-]*(?:api[_-]?key|secret|token|password|passwd|pwd|credential)[A-Za-z0-9_.-]*)(\s*[:=]\s*)([A-Za-z0-9._~+/=-]{12,})\b/gi,
  },
  // Long opaque hex blobs (session ids, hashes used as tokens) — conservative length.
  { kind: "long-hex", pattern: /\b[0-9a-f]{40,}\b/g },
];

/** Files whose *contents* must never be read into memory by the harness. */
export const SENSITIVE_FILE_PATTERNS: readonly RegExp[] = [
  /(^|[\\/])auth\.json$/i,
  /(^|[\\/])mcp-auth\.json$/i,
  /(^|[\\/])directory-grants([\\/]|$)/i, // Harness authorization records and locks
  /(^|[\\/])\.env(\..*)?$/i,
  /(^|[\\/])\.netrc$/i,
  /(^|[\\/])\.npmrc$/i,
  /(^|[\\/])id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ovpn)$/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])\.gnupg([\\/]|$)/i,
  /(^|[\\/])credentials(\.json)?$/i,
  /(^|[\\/])secrets?\.(json|ya?ml|toml)$/i,
  /(^|[\\/])\.git-credentials$/i,
  /(^|[\\/])keychain([\\/]|$)/i,
  // Additional credential stores that are the only read barrier outside the
  // project once `safety.deferReadPathsToPi` is enabled.
  /(^|[\\/])\.docker[\\/]config\.json$/i,
  /(^|[\\/])\.config[\\/]gh[\\/]hosts\.ya?ml$/i,
  /(^|[\\/])\.config[\\/]containers[\\/]auth\.json$/i,
  /(^|[\\/])\.kube[\\/]config$/i,
  /(^|[\\/])\.pypirc$/i,
  /(^|[\\/])\.terraform\.d[\\/]credentials\.tfrc\.json$/i,
  /(^|[\\/])gcloud[\\/](credentials\.db|access_tokens\.db|application_default_credentials\.json|legacy_credentials)([\\/]|$)/i,
];

export function isSensitivePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(normalized));
}

/** Redact secrets from a single string. Returns the sanitized string. */
export function redactString(input: string): string {
  if (!input) return input;
  let out = input;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (...args: unknown[]) => {
      const match = String(args[0]);
      if (rule.keepFirstGroup) {
        // Keep the scheme word ("Bearer"/"Basic") and redact the credential.
        const idx = match.search(/\s/);
        return idx === -1 ? PLACEHOLDER(rule.kind) : match.slice(0, idx + 1) + PLACEHOLDER(rule.kind);
      }
      if (rule.kind === "named-secret") {
        const name = String(args[1] ?? "");
        const sep = String(args[2] ?? "");
        if (rule.secretForm === "quoted") {
          const quote = String(args[3] ?? "");
          const value = String(args[4] ?? "");
          // Short, digit-free values are usually identifiers
          // ("token: pipe-to-shell"), not credentials. Real secrets are longer
          // or contain digits.
          if (!/\d/.test(value) && value.length < 16) return match;
          return `${name}${sep}${quote}${PLACEHOLDER(rule.kind)}${quote}`;
        }
        const value = String(args[3] ?? "");
        if (rule.requireDigit && !/\d/.test(value)) return match;
        return `${name}${sep}${PLACEHOLDER(rule.kind)}`;
      }
      if (rule.kind === "url-credentials") {
        const scheme = String(args[1] ?? "");
        return `${scheme}${PLACEHOLDER(rule.kind)}@`;
      }
      return PLACEHOLDER(rule.kind);
    });
  }
  return out;
}

/** Detect whether a string contains something that looks like a secret. */
export function containsSecret(input: string): boolean {
  return redactString(input) !== input;
}

const MAX_DEPTH = 8;
const MAX_STRING = 4000;

export type RedactedJson = string | number | boolean | null | RedactedJson[] | { [key: string]: RedactedJson };

function redactBoundedString(value: string): string {
  const redacted = redactString(value);
  if (redacted.length <= MAX_STRING) return redacted;
  const dropped = redacted.length - MAX_STRING;
  return `${redacted.slice(0, MAX_STRING)}…[truncated ${dropped} chars]`;
}

const SECRET_KEY_RE = /^(password|passwd|secret|token|apiKey|api_key|authorization|credentials?)$/i;

/** Boundary parse: convert an arbitrary runtime value into a JSON tree. */
export function toJson(value: unknown): RedactedJson {
  return toJsonInner(value, 0, new WeakSet<object>());
}

const PRIMITIVE_SENTINEL = Symbol("not-a-primitive");

function toJsonPrimitive(value: unknown): RedactedJson | typeof PRIMITIVE_SENTINEL {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { name: value.name, message: value.message };
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "function") return "[function]";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "symbol") return value.toString();
  return PRIMITIVE_SENTINEL;
}

function toJsonInner(value: unknown, depth: number, seen: WeakSet<object>): RedactedJson {
  if (depth > MAX_DEPTH) return "[REDACTED:depth]";
  const primitive = toJsonPrimitive(value);
  if (primitive !== PRIMITIVE_SENTINEL) return primitive;
  if (value === null || typeof value !== "object") return String(value);
  if (seen.has(value)) return "[REDACTED:cycle]";
  seen.add(value);
  const result: RedactedJson = Array.isArray(value)
    ? value.map((item) => toJsonInner(item, depth + 1, seen))
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonInner(v, depth + 1, seen)]));
  seen.delete(value);
  return result;
}

function redactNode(value: RedactedJson, depth: number): RedactedJson {
  if (depth > MAX_DEPTH) return "[REDACTED:depth]";
  if (typeof value === "string") return redactBoundedString(value);
  if (Array.isArray(value)) return value.map((item) => redactNode(item, depth + 1));
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  const out: { [key: string]: RedactedJson } = {};
  for (const [k, v] of Object.entries(value)) {
    out[redactString(k)] = SECRET_KEY_RE.test(k) && v !== null ? "[REDACTED:named-secret]" : redactNode(v, depth + 1);
  }
  return out;
}

/**
 * Deep-redact an arbitrary value into a JSON tree safe for logs and state.
 *
 * This is the single entry point used by every other module: it combines the
 * boundary parse (`toJson`) with pattern redaction (`redactNode`), so callers
 * never need a type assertion.
 */
export function sanitize(value: unknown): RedactedJson {
  return redactNode(toJson(value), 0);
}

/** Serialize a sanitized value for a trace line. */
export function sanitizeToJson(value: unknown): string {
  return JSON.stringify(sanitize(value));
}

/**
 * Normalize a filesystem path for display and comparison.
 * Windows: normalize separators and case for comparisons; never resolve
 * symlinks here (callers that need real-path checks must use fs.realpath).
 */
export function normalizePathForCompare(p: string): string {
  let out = p.replace(/\\/g, "/");
  out = out.replace(/\/{2,}/g, "/");
  if (out.length > 1 && out.endsWith("/")) out = out.slice(0, -1);
  if (process.platform === "win32") out = out.toLowerCase();
  return out;
}

/** True when `child` is inside `parent` (case-insensitive on Windows). */
export function isInsidePath(child: string, parent: string): boolean {
  const c = normalizePathForCompare(child);
  const p = normalizePathForCompare(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith("/") ? p : `${p}/`);
}
