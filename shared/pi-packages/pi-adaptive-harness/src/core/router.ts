/**
 * Task router.
 *
 * Deterministic, explainable classification into quick / standard / complex /
 * autonomous. Rationale is recorded for every decision; there is no hidden
 * model call and no randomness, so fixtures are stable.
 *
 * Design rules from the spec:
 *  - explicit user mode wins, but never removes a safety requirement;
 *  - `auto` never enters `autonomous` on its own;
 *  - when the signal is weak, prefer `standard`;
 *  - risk can upgrade the mode, never downgrade it.
 */

import type { ConcreteMode, HarnessConfig, HarnessMode } from "./config.ts";

export type RiskLevel = "low" | "medium" | "high";

export interface RouteHints {
  /** Explicit mode from `/harness mode ...` or a `#mode` prefix. */
  explicitMode?: HarnessMode;
  /** Number of files the request is likely to touch, when known. */
  estimatedFiles?: number;
  /** Capabilities detected in the environment. */
  hasSubagents?: boolean;
  hasWeb?: boolean;
  hasTestRunner?: boolean;
}

export interface RouteSignal {
  name: string;
  weight: number;
  /** Which mode this signal votes for. */
  votes: ConcreteMode | "risk-low" | "risk-medium" | "risk-high" | "scope-narrow" | "scope-wide";
  detail: string;
}

export interface RouteDecision {
  mode: ConcreteMode;
  /** The mode the user asked for, if any. */
  explicit: boolean;
  reason: string;
  reasons: string[];
  risk: RiskLevel;
  confidence: number;
  requiredCapabilities: string[];
  signals: RouteSignal[];
  /** Set when the harness would want a capability the environment lacks. */
  degraded: string[];
  /** True when the task must pause for a human decision. */
  requiresApproval: boolean;
}

interface Pattern {
  re: RegExp;
  weight: number;
  votes: RouteSignal["votes"];
  name: string;
  detail: string;
}

const QUICK_PATTERNS: Pattern[] = [
  { re: /(^|\s)(what|why|how|where|which|who)\b/i, weight: 2, votes: "quick", name: "question-word", detail: "interrogative prompt" },
  { re: /(解释|说明|是什么|为什么|如何|怎么|哪个|在哪)/, weight: 2, votes: "quick", name: "question-zh", detail: "interrogative prompt (zh)" },
  { re: /(^|\s)(explain|describe|summari[sz]e|list|show|read|inspect|review this)\b/i, weight: 2, votes: "quick", name: "read-verb", detail: "read-only verb" },
  { re: /(查看|列出|显示|读取|总结|归纳|看一下)/, weight: 2, votes: "quick", name: "read-verb-zh", detail: "read-only verb (zh)" },
  { re: /(typo|rename|one[- ]line|small fix|quick fix|错别字|小改|一行)/i, weight: 2, votes: "quick", name: "small-fix", detail: "explicitly small change" },
];

const STANDARD_PATTERNS: Pattern[] = [
  { re: /(^|\s)(add|implement|fix|update|change|create|remove|delete|write)\b/i, weight: 2, votes: "standard", name: "change-verb", detail: "implementation verb" },
  { re: /(实现|添加|新增|修复|修改|更新|删除|编写|加上)/, weight: 2, votes: "standard", name: "change-verb-zh", detail: "implementation verb (zh)" },
  { re: /(bug|feature|功能|缺陷|报错|失败|不工作)/i, weight: 1, votes: "standard", name: "bug-or-feature", detail: "bug/feature wording" },
  { re: /(test|测试|单测|覆盖)/i, weight: 1, votes: "standard", name: "test-wording", detail: "mentions tests" },
];

const COMPLEX_PATTERNS: Pattern[] = [
  { re: /(architecture|architectural|design the|redesign|migrat|refactor across|multi[- ]module|subsystem|pipeline|orchestrat)/i, weight: 3, votes: "complex", name: "architecture", detail: "architecture/design wording" },
  { re: /(架构|重构整个|迁移|多模块|子系统|整体设计|编排|跨模块)/, weight: 3, votes: "complex", name: "architecture-zh", detail: "architecture/design wording (zh)" },
  { re: /(entire|whole|all files|codebase|across the|多个文件|全部文件|整个项目|全库)/i, weight: 2, votes: "complex", name: "wide-scope", detail: "wide scope wording" },
  { re: /(parallel|concurrent|in parallel|并行|同时进行)/i, weight: 2, votes: "complex", name: "parallel", detail: "parallel work requested" },
  { re: /(database schema|schema change|api change|breaking change|数据库|表结构|接口变更)/i, weight: 2, votes: "complex", name: "schema-change", detail: "schema/API change" },
];

const AUTONOMOUS_PATTERNS: Pattern[] = [
  { re: /(autonomous|overnight|keep going until|until done|multi[- ]milestone|milestone loop|分阶段推进|多里程碑|自主执行|持续执行|直到完成|通宵)/i, weight: 4, votes: "autonomous", name: "autonomous-wording", detail: "long-running multi-milestone request" },
  { re: /(long[- ]running|many hours|几个小时|长时间)/i, weight: 2, votes: "autonomous", name: "long-running", detail: "long duration wording" },
];

const RISK_PATTERNS: Pattern[] = [
  { re: /(auth|authentication|authorization|login|permission|oauth|jwt|session token)/i, weight: 3, votes: "risk-high", name: "auth", detail: "authentication/authorization area" },
  { re: /(认证|授权|登录|权限|鉴权|令牌)/, weight: 3, votes: "risk-high", name: "auth-zh", detail: "authentication/authorization area (zh)" },
  { re: /(payment|billing|credit card|支付|账单|计费)/i, weight: 3, votes: "risk-high", name: "payments", detail: "payment area" },
  { re: /(database migration|schema migration|drop table|delete data|数据库迁移|删库|清空数据)/i, weight: 3, votes: "risk-high", name: "data-migration", detail: "destructive data operation" },
  { re: /(deploy|production|release to prod|kubernetes|terraform|部署|生产环境|上线)/i, weight: 3, votes: "risk-high", name: "deploy", detail: "deployment/production" },
  { re: /(secret|credential|private key|\.env|密钥|凭据)/i, weight: 3, votes: "risk-high", name: "secrets", detail: "secrets handling" },
  { re: /(force push|reset --hard|rm -rf|drop database|强制推送)/i, weight: 4, votes: "risk-high", name: "destructive", detail: "explicitly destructive command" },
  { re: /(ci\/cd|github actions|workflow file|流水线配置)/i, weight: 1, votes: "risk-medium", name: "ci", detail: "CI configuration" },
  { re: /(dependency upgrade|upgrade package|依赖升级|升级依赖)/i, weight: 1, votes: "risk-medium", name: "dependency", detail: "dependency upgrade" },
];

const ALL_PATTERNS: Pattern[] = [
  ...QUICK_PATTERNS,
  ...STANDARD_PATTERNS,
  ...COMPLEX_PATTERNS,
  ...AUTONOMOUS_PATTERNS,
  ...RISK_PATTERNS,
];

/** Signals that indicate the task touches code at all. */
const WRITE_VERB_RE = /(^|\s)(add|implement|fix|update|change|create|remove|delete|write|refactor|rename|move)\b|(实现|添加|新增|修复|修改|更新|删除|编写|重构|加上)/i;

function collectSignals(prompt: string): RouteSignal[] {
  const signals: RouteSignal[] = [];
  for (const pattern of ALL_PATTERNS) {
    if (pattern.re.test(prompt)) {
      signals.push({ name: pattern.name, weight: pattern.weight, votes: pattern.votes, detail: pattern.detail });
    }
  }
  return signals;
}

function sumVotes(signals: readonly RouteSignal[], votes: RouteSignal["votes"]): number {
  return signals.filter((s) => s.votes === votes).reduce((total, s) => total + s.weight, 0);
}

function pickRisk(signals: readonly RouteSignal[]): { risk: RiskLevel; score: number } {
  const high = sumVotes(signals, "risk-high");
  const medium = sumVotes(signals, "risk-medium");
  if (high >= 3) return { risk: "high", score: high };
  if (high > 0 || medium >= 2) return { risk: "medium", score: high + medium };
  return { risk: "low", score: 0 };
}

const MODE_ORDER = { quick: 0, standard: 1, complex: 2, autonomous: 3 } as const satisfies Record<ConcreteMode, number>;

export function maxMode(a: ConcreteMode, b: ConcreteMode): ConcreteMode {
  return MODE_ORDER[a] >= MODE_ORDER[b] ? a : b;
}

export interface ClassifyInput {
  prompt: string;
  config: HarnessConfig;
  hints?: RouteHints;
}

export function classifyTask(input: ClassifyInput): RouteDecision {
  const prompt = input.prompt ?? "";
  const hints = input.hints ?? {};
  const signals = collectSignals(prompt);
  const { risk } = pickRisk(signals);
  const reasons: string[] = [];
  const degraded: string[] = [];

  const quickScore = sumVotes(signals, "quick");
  const standardScore = sumVotes(signals, "standard");
  const complexScore = sumVotes(signals, "complex");
  const autonomousScore = sumVotes(signals, "autonomous");

  let mode: ConcreteMode;
  let confidence: number;
  let reason: string;

  if (autonomousScore >= 4 && input.config.routing.autoAutonomous) {
    mode = "autonomous";
    reason = "long-running multi-milestone request";
    confidence = 0.8;
    reasons.push("autonomous wording detected and autoAutonomous enabled");
  } else if (autonomousScore >= 4) {
    mode = "complex";
    reason = "long-running request, but autonomous mode requires explicit opt-in (routing.autoAutonomous=false)";
    confidence = 0.7;
    reasons.push("autonomous wording downgraded to complex: autoAutonomous is disabled");
  } else {
    const complexVote = complexScore + (hints.estimatedFiles !== undefined && hints.estimatedFiles >= 6 ? 2 : 0);
    const wideScopeHint = hints.estimatedFiles !== undefined && hints.estimatedFiles >= 6;
    if (wideScopeHint || complexVote >= 3) {
      mode = "complex";
      reason = wideScopeHint ? "wide estimated file scope" : "architecture-wide or multi-module scope";
      confidence = Math.min(0.9, 0.55 + complexVote * 0.08);
    } else if (quickScore > standardScore && quickScore >= 2 && !WRITE_VERB_RE.test(prompt)) {
      mode = "quick";
      reason = "read-only/question-shaped request";
      confidence = Math.min(0.9, 0.5 + quickScore * 0.1);
      // Very short prompts with no verb are the weakest quick signal.
      if (quickScore === 2 && prompt.length < 12) confidence = Math.min(confidence, 0.55);
    } else if (standardScore > 0) {
      mode = "standard";
      reason = "implementation request with bounded scope";
      confidence = Math.min(0.85, 0.45 + standardScore * 0.1);
    } else {
      mode = "standard";
      reason = "no strong signal; defaulting to standard";
      confidence = 0.4;
    }
  }

  // Risk can only upgrade.
  if (risk === "high" && MODE_ORDER[mode] < MODE_ORDER.standard) {
    mode = "standard";
    reasons.push(`risk ${risk} upgraded quick -> standard`);
    confidence = Math.min(confidence, 0.75);
  }
  if (risk === "high" && complexScore >= 2 && MODE_ORDER[mode] < MODE_ORDER.complex) {
    mode = "complex";
    reasons.push(`risk ${risk} with multi-module scope upgraded to complex`);
  }

  // Weak evidence -> standard, per spec.
  if (mode === "quick" && confidence < 0.55) {
    mode = "standard";
    reason = "low confidence for quick; defaulting to standard";
    confidence = 0.5;
    reasons.push("confidence < 0.55");
  }

  // Explicit mode wins, but never removes the approval requirement.
  let explicit = false;
  if (hints.explicitMode && hints.explicitMode !== "auto") {
    if (hints.explicitMode !== mode) reasons.push(`explicit mode ${hints.explicitMode} overrides auto-detected ${mode}`);
    mode = hints.explicitMode;
    explicit = true;
    confidence = 1;
    reason = `user selected ${mode}`;
  }

  const requiresApproval = risk === "high" || (risk === "medium" && input.config.safety.approveDestructive);
  if (requiresApproval) reasons.push(`risk ${risk}: approval required before write operations`);

  const requiredCapabilities: string[] = [];
  if (mode === "complex" || mode === "autonomous") requiredCapabilities.push("delegation");
  if (risk === "high") requiredCapabilities.push("tests", "review");
  if (/(web|search|fetch|文档|documentation|网址|http)/i.test(prompt)) requiredCapabilities.push("web");
  if (/mcp|jira|github issue|confluence/i.test(prompt)) requiredCapabilities.push("mcp");

  if (requiredCapabilities.includes("delegation") && hints.hasSubagents === false) {
    degraded.push("delegation unavailable; running sequentially in the main agent");
  }
  if (requiredCapabilities.includes("web") && hints.hasWeb === false) {
    degraded.push("web access unavailable; using local knowledge only");
  }
  if (requiredCapabilities.includes("tests") && hints.hasTestRunner === false) {
    degraded.push("no test runner detected; test gate will be not_applicable");
  }

  reasons.unshift(reason);
  for (const signal of signals) reasons.push(`${signal.name}(+${signal.weight}) ${signal.detail}`);

  return {
    mode,
    explicit,
    reason,
    reasons,
    risk,
    confidence: Number(confidence.toFixed(2)),
    requiredCapabilities,
    signals,
    degraded,
    requiresApproval,
  };
}

/** Compact one-liner for status output. */
export function describeRoute(decision: RouteDecision): string {
  return `${decision.mode} (risk=${decision.risk}, confidence=${decision.confidence}${decision.explicit ? ", explicit" : ""})`;
}

/** Risk score cached on the decision for budget/approval thresholds. */
export function riskScore(decision: RouteDecision): number {
  return decision.signals.filter((s) => s.votes === "risk-high" || s.votes === "risk-medium").reduce((n, s) => n + s.weight, 0);
}
