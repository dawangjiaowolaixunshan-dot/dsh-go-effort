import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_AGY_POOL_PATH = path.join(os.homedir(), ".dsh", "agy-accounts", "pool.json");
export const CACHE_WARM_WINDOW_MS = 5 * 60_000;

export function formatCacheWarmthStatus(tracker, now = Date.now()) {
  if (!tracker || !tracker.lastCallAt) {
    return "尚未经由直选通道发起对话（冷启动）";
  }
  const elapsedMs = Math.max(0, now - tracker.lastCallAt);
  const elapsedSec = Math.floor(elapsedMs / 1000);
  const target = `${tracker.lastModel} (${tracker.lastEffort})`;
  if (elapsedMs < CACHE_WARM_WINDOW_MS) {
    const remainSec = Math.max(0, Math.ceil((CACHE_WARM_WINDOW_MS - elapsedMs) / 1000));
    const remMin = Math.floor(remainSec / 60);
    const remS = remainSec % 60;
    return `🔥 热缓存窗口内（上次 ${elapsedSec} 秒前 · ${target} · 预计还剩约 ${remMin}分${remS}秒，连续热命中 ${tracker.hotStreak} 轮）`;
  }
  const mins = Math.floor(elapsedSec / 60);
  return `❄️ 已静置 ${mins} 分钟（上次：${target}），缓存大概率已过期，建议长会话先 \`/acompact\` 再续聊`;
}

export function formatResetCountdown(isoStr, now = Date.now()) {
  if (!isoStr || typeof isoStr !== "string") return "";
  const ts = Date.parse(isoStr);
  if (Number.isNaN(ts)) return "";
  const diffMs = ts - now;
  if (diffMs <= 0) return "已到重置点，待同步";
  const totalMin = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}天${hours}小时后重置`;
  if (hours > 0) return `${hours}小时${mins}分后重置`;
  return `${Math.max(1, mins)}分钟后重置`;
}

/**
 * 粗粒度倒计时分桶，用于 provider 刷新去抖：
 * 5h 池按 15 分钟分桶，周池按 1 小时分桶；剩余百分比变化时必定触发刷新。
 * 彻底杜绝因“剩余 X 分钟”每 60 秒变动引发的全系统适配器卸载重装抖动。
 */
function bucketResetWindow(isoStr, bucketMs, now) {
  if (!isoStr || typeof isoStr !== "string") return "none";
  const ts = Date.parse(isoStr);
  if (Number.isNaN(ts)) return "none";
  const diffMs = ts - now;
  if (diffMs <= 0) return "due";
  return String(Math.floor(diffMs / bucketMs));
}

export function readAgyPoolQuotaSummary(poolPath = DEFAULT_AGY_POOL_PATH, now = Date.now()) {
  try {
    if (!poolPath || !fs.existsSync(poolPath)) return null;
    const raw = JSON.parse(fs.readFileSync(poolPath, "utf8"));
    const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter((a) => a && a.enabled !== false) : [];
    if (accounts.length === 0) return null;
    const activeId = raw?.activeAccountIds?.google ?? raw?.lastActiveAccountId ?? raw?.primaryAccountId;
    const acc = accounts.find((a) => a.id === activeId) ?? accounts[0];
    const quotas = acc?.quotas && typeof acc.quotas === "object" ? acc.quotas : {};
    const familyOrder = [
      { key: "google", label: "Google (Gemini)" },
      { key: "anthropic", label: "Anthropic (Claude)" },
      { key: "openai", label: "OpenAI" }
    ];
    const families = [];
    for (const f of familyOrder) {
      const q = quotas[f.key];
      if (!q || typeof q !== "object") continue;
      const fiveHour = typeof q.remainingFraction === "number" && Number.isFinite(q.remainingFraction)
        ? Math.max(0, Math.min(100, Math.round(q.remainingFraction * 100)))
        : null;
      const weekly = typeof q.weeklyFraction === "number" && Number.isFinite(q.weeklyFraction)
        ? Math.max(0, Math.min(100, Math.round(q.weeklyFraction * 100)))
        : null;
      if (fiveHour === null && weekly === null) continue;
      families.push({
        key: f.key,
        label: f.label,
        fiveHour,
        fiveHourReset: formatResetCountdown(q.resetTime, now),
        fiveHourResetAt: typeof q.resetTime === "string" ? q.resetTime : "",
        weekly,
        weeklyReset: formatResetCountdown(q.weeklyResetTime, now),
        weeklyResetAt: typeof q.weeklyResetTime === "string" ? q.weeklyResetTime : ""
      });
    }
    const primary = families.find((f) => f.key === "google") ?? families[0] ?? null;
    const compactParts = [];
    if (primary?.fiveHour !== null && primary?.fiveHour !== undefined) {
      const r5 = primary.fiveHourReset ? `(${primary.fiveHourReset})` : "";
      compactParts.push(`5h ${primary.fiveHour}%${r5}`);
    }
    if (primary?.weekly !== null && primary?.weekly !== undefined) {
      const rw = primary.weeklyReset ? `(${primary.weeklyReset})` : "";
      compactParts.push(`周 ${primary.weekly}%${rw}`);
    }

    const refreshKey = primary
      ? [
          `acc:${acc?.id ?? ""}`,
          `5h:${primary.fiveHour ?? "na"}`,
          `5hb:${bucketResetWindow(primary.fiveHourResetAt, 15 * 60_000, now)}`,
          `wk:${primary.weekly ?? "na"}`,
          `wkb:${bucketResetWindow(primary.weeklyResetAt, 60 * 60_000, now)}`
        ].join("|")
      : "";

    return {
      accountCount: accounts.length,
      primary,
      compactTag: compactParts.join(" / "),
      refreshKey,
      families
    };
  } catch {
    return null;
  }
}

export function formatQuotaMarkdown(summary) {
  if (!summary || !Array.isArray(summary.families) || summary.families.length === 0) {
    return "暂未读取到 AGY 额度数据（请确认 `dsh-agy-link` 已登录并同步过配额）。";
  }
  const lines = [
    `### AGY 实时额度（活跃账号池：${summary.accountCount} 个）`,
    `| 模型家族 | 5 小时剩余 | 5 小时重置 | 周剩余额度 | 周重置 |`,
    `| :--- | :--- | :--- | :--- | :--- |`
  ];
  for (const f of summary.families) {
    const h5 = f.fiveHour === null ? "—" : `**${f.fiveHour}%**`;
    const h5r = f.fiveHourReset || "—";
    const wk = f.weekly === null ? "—" : `**${f.weekly}%**`;
    const wkr = f.weeklyReset || "—";
    lines.push(`| ${f.label} | ${h5} | ${h5r} | ${wk} | ${wkr} |`);
  }
  return lines.join("\n");
}
