import { CACHE_WARM_WINDOW_MS } from "./quota.js";

const HEAVY_PROMPT_RE = /(?:^|\s)\/(?:aplan|agrill|plan|boost)\b|架构|重构|并发|竞态|死锁|状态机|内存泄漏|安全边界|权利要求|深度调研|全面审计|100倍|根因排查/i;
const LIGHT_PROMPT_RE = /^(?:看看|查一下|列一下|列出|读一下|翻成|翻译|改个错别字|格式化|总结一下|简述|ls\b|cat\b|git status\b)/i;
const PURE_ANALYSIS_RE = /(?:方案对比|头脑风暴|架构推演|商业策划|商务条款|企标审校|合规审核|长文挑刺|帮我评审|竞品分析)/i;
const TOOL_FAILURE_RE = /\[exit code:\s*[1-9]\d*\]|AssertionError|ERR_ASSERTION|FAIL\b|TypeError:|ReferenceError:|SyntaxError:|Build failed|测试失败|编译失败|✖ /i;

function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part.text === "string") return part.text;
      if (part && typeof part.content === "string") return part.content;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

export function extractTurnSignals(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return { lastUserText: "", prevToolFailed: false, messageCount: 0 };
  }
  let lastUserText = "";
  let prevToolFailed = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    const role = String(msg.role || "").toLowerCase();
    const text = extractTextFromContent(msg.content);
    if (!lastUserText && role === "user") {
      lastUserText = text.trim();
    }
    if (!prevToolFailed && (role === "tool" || role === "function" || role === "system")) {
      if (TOOL_FAILURE_RE.test(text)) prevToolFailed = true;
    }
    if (lastUserText && i < messages.length - 4) break;
  }
  return { lastUserText, prevToolFailed, messageCount: messages.length };
}

/**
 * Compute 5-hour quota burn pace status from remaining fraction and reset timestamp.
 */
export function evaluateQuotaPace(quotaSummary, now = Date.now()) {
  const primary = quotaSummary?.primary;
  if (!primary) return { pace: "unknown", fiveHour: null, weekly: null, weeklyTight: false };
  const fiveHour = typeof primary.fiveHour === "number" ? primary.fiveHour : null;
  const weekly = typeof primary.weekly === "number" ? primary.weekly : null;
  const weeklyTight = weekly !== null && weekly <= 20;
  let pace = "normal";
  if (fiveHour !== null && primary.fiveHourResetAt) {
    const resetTs = Date.parse(primary.fiveHourResetAt);
    const windowMs = 5 * 3_600_000;
    if (Number.isFinite(resetTs) && resetTs > now) {
      const remainingTimeRatio = Math.min(1, Math.max(0, (resetTs - now) / windowMs));
      const expectedRemainingPct = remainingTimeRatio * 100;
      if (fiveHour + 15 < expectedRemainingPct || fiveHour <= 25) {
        pace = "fast";
      } else if (fiveHour - 15 > expectedRemainingPct && fiveHour >= 60) {
        pace = "surplus";
      }
    }
  }
  return { pace, fiveHour, weekly, weeklyTight };
}

/**
 * Four-tier smart routing & dynamic effort decision with 5-minute prefix
 * cache-affinity protection.
 */
export function resolveSmartTurnDecision({
  requestedEffort,
  effortOverride,
  targetModel,
  messages,
  quotaSummary,
  cacheTracker,
  now = Date.now()
}) {
  const baseEffort = String(requestedEffort || "medium").toLowerCase();
  const override = String(effortOverride || "auto").toLowerCase();

  if (override && override !== "auto" && override !== "smart") {
    return {
      effort: override,
      tier: "manual",
      reason: `手动覆盖思考档位 (${override})`,
      cacheAffinityKept: false,
      recommendWebGemini: false,
      pace: evaluateQuotaPace(quotaSummary, now).pace
    };
  }

  const paceInfo = evaluateQuotaPace(quotaSummary, now);
  const signals = extractTurnSignals(messages);
  const withinWarmWindow = Boolean(
    cacheTracker?.lastCallAt &&
    now - cacheTracker.lastCallAt < CACHE_WARM_WINDOW_MS &&
    cacheTracker.lastModel === targetModel
  );

  // Recommend offloading pure heavy text analysis to free Web Gemini when pace is fast or weekly is tight
  const recommendWebGemini = Boolean(
    (paceInfo.pace === "fast" || paceInfo.weeklyTight) &&
    PURE_ANALYSIS_RE.test(signals.lastUserText) &&
    !signals.prevToolFailed
  );

  if (override !== "smart") {
    return {
      effort: baseEffort,
      tier: recommendWebGemini ? "L0-suggest-web" : "direct",
      reason: recommendWebGemini
        ? "配额偏紧且为纯分析任务，建议切 /web plan 走免费池"
        : `保持直选档位 (${baseEffort})`,
      cacheAffinityKept: withinWarmWindow,
      recommendWebGemini,
      pace: paceInfo.pace
    };
  }

  // Smart mode: dynamic 4-tier effort adaptation + 5-min cache affinity guard
  if (signals.prevToolFailed || HEAVY_PROMPT_RE.test(signals.lastUserText)) {
    const escalated = baseEffort === "xhigh" ? "xhigh" : "high";
    return {
      effort: escalated,
      tier: "L3-escalated",
      reason: signals.prevToolFailed
        ? `检测到上一轮测试/命令报错，自动升档至 ${escalated} 全力攻坚`
        : `命中架构/重推理特征，自动升档至 ${escalated}`,
      cacheAffinityKept: false,
      recommendWebGemini,
      pace: paceInfo.pace
    };
  }

  const isLightTurn = signals.lastUserText.length > 0 &&
    signals.lastUserText.length <= 80 &&
    LIGHT_PROMPT_RE.test(signals.lastUserText);

  if (isLightTurn) {
    // Cache-Affinity Guard: inside the 5-minute hot prefix cache window, keep
    // the warm effort unless quota pace is fast, avoiding a costly cache bust.
    if (withinWarmWindow && paceInfo.pace !== "fast" && !paceInfo.weeklyTight && cacheTracker.lastEffort) {
      return {
        effort: cacheTracker.lastEffort,
        tier: "L2-cache-sticky",
        reason: `5 分钟热缓存窗口内保持 ${cacheTracker.lastEffort} 防击穿前缀缓存`,
        cacheAffinityKept: true,
        recommendWebGemini: false,
        pace: paceInfo.pace
      };
    }
    return {
      effort: "low",
      tier: "L1-light",
      reason: "轻量查核/微调回合，自动降档至 low 提速省额",
      cacheAffinityKept: false,
      recommendWebGemini: false,
      pace: paceInfo.pace
    };
  }

  if (paceInfo.pace === "fast" && (baseEffort === "high" || baseEffort === "xhigh")) {
    return {
      effort: "medium",
      tier: "L2-pace-guard",
      reason: "5 小时消耗过快 (paceFast)，常规回合自动压至 medium 保续航",
      cacheAffinityKept: false,
      recommendWebGemini,
      pace: paceInfo.pace
    };
  }

  return {
    effort: withinWarmWindow && cacheTracker.lastEffort ? cacheTracker.lastEffort : "medium",
    tier: withinWarmWindow ? "L2-cache-sticky" : "L2-standard",
    reason: withinWarmWindow
      ? `热缓存粘性保持 ${cacheTracker.lastEffort || "medium"}`
      : "标准开发回合使用 medium",
    cacheAffinityKept: withinWarmWindow,
    recommendWebGemini,
    pace: paceInfo.pace
  };
}
