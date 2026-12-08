import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateQuotaPace,
  extractTurnSignals,
  resolveSmartTurnDecision
} from "./src/effort/smart-router.js";

test("smart-router: escalates to high when previous tool failed or heavy architecture prompt appears", () => {
  const res1 = resolveSmartTurnDecision({
    requestedEffort: "medium",
    effortOverride: "smart",
    targetModel: "gemini-4-neon",
    messages: [
      { role: "tool", content: "Command exited with [exit code: 1]\nAssertionError: boom" },
      { role: "user", content: "继续修一下" }
    ],
    quotaSummary: null,
    cacheTracker: null
  });
  assert.equal(res1.effort, "high");
  assert.equal(res1.tier, "L3-escalated");

  const res2 = resolveSmartTurnDecision({
    requestedEffort: "medium",
    effortOverride: "smart",
    targetModel: "gemini-4-neon",
    messages: [{ role: "user", content: "排查并发竞态和状态机重构方案" }],
    quotaSummary: null,
    cacheTracker: null
  });
  assert.equal(res2.effort, "high");
  assert.equal(res2.tier, "L3-escalated");
});

test("smart-router: protects 5-minute hot prefix cache on light turns unless quota pace is fast", () => {
  const now = Date.now();
  const warmTracker = { lastCallAt: now - 60_000, lastModel: "gemini-4-neon", lastEffort: "medium", hotStreak: 3 };
  const normalQuota = {
    primary: {
      fiveHour: 85,
      fiveHourResetAt: new Date(now + 4 * 3_600_000).toISOString(),
      weekly: 75
    }
  };
  const sticky = resolveSmartTurnDecision({
    requestedEffort: "medium",
    effortOverride: "smart",
    targetModel: "gemini-4-neon",
    messages: [{ role: "user", content: "看看 git status" }],
    quotaSummary: normalQuota,
    cacheTracker: warmTracker,
    now
  });
  assert.equal(sticky.effort, "medium");
  assert.equal(sticky.cacheAffinityKept, true);
  assert.equal(sticky.tier, "L2-cache-sticky");

  const fastQuota = {
    primary: {
      fiveHour: 20,
      fiveHourResetAt: new Date(now + 4 * 3_600_000).toISOString(),
      weekly: 15
    }
  };
  const throttled = resolveSmartTurnDecision({
    requestedEffort: "high",
    effortOverride: "smart",
    targetModel: "gemini-4-neon",
    messages: [{ role: "user", content: "看看 git status" }],
    quotaSummary: fastQuota,
    cacheTracker: warmTracker,
    now
  });
  assert.equal(throttled.effort, "low");
  assert.equal(throttled.tier, "L1-light");
});

test("smart-router: detects paceFast and recommends free Web Gemini offload for pure analysis turns", () => {
  const now = Date.now();
  const fastQuota = {
    primary: {
      fiveHour: 22,
      fiveHourResetAt: new Date(now + 4 * 3_600_000).toISOString(),
      weekly: 18
    }
  };
  assert.equal(evaluateQuotaPace(fastQuota, now).pace, "fast");
  const decision = resolveSmartTurnDecision({
    requestedEffort: "high",
    effortOverride: "smart",
    targetModel: "gemini-4-neon",
    messages: [{ role: "user", content: "帮我做一份商务条款与企标审校的方案对比" }],
    quotaSummary: fastQuota,
    cacheTracker: null,
    now
  });
  assert.equal(decision.recommendWebGemini, true);
  assert.equal(decision.effort, "medium");
  assert.equal(extractTurnSignals([{ role: "user", content: "hello" }]).lastUserText, "hello");
});
