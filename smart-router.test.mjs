import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  evaluateQuotaPace,
  extractTurnSignals,
  resolveSmartTurnDecision
} from "./src/effort/smart-router.js";
import {
  handleEffortModeHttpRequest,
  installSmartEffortLlmStreamHook
} from "./index.js";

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

function createMockReq(method, bodyObj) {
  const req = new EventEmitter();
  req.method = method;
  queueMicrotask(() => {
    if (bodyObj !== undefined) {
      req.emit("data", Buffer.from(JSON.stringify(bodyObj), "utf8"));
    }
    req.emit("end");
  });
  return req;
}

function createMockRes() {
  let status = 200;
  let body = "";
  return {
    writeHead(code) { status = code; },
    end(chunk) { body += String(chunk || ""); },
    get status() { return status; },
    json() { return JSON.parse(body); }
  };
}

test("effort-mode HTTP handler toggles smart mode and reports lastDecision", async () => {
  const runtimeState = { effortOverride: "auto", lastRouteDecision: null };

  const resGet1 = createMockRes();
  await handleEffortModeHttpRequest(createMockReq("GET"), resGet1, runtimeState);
  assert.equal(resGet1.status, 200);
  assert.equal(resGet1.json().smartEnabled, false);
  assert.equal(resGet1.json().mode, "auto");

  const resPostOn = createMockRes();
  await handleEffortModeHttpRequest(createMockReq("POST", { enabled: true }), resPostOn, runtimeState);
  assert.equal(resPostOn.status, 200);
  assert.equal(resPostOn.json().smartEnabled, true);
  assert.equal(runtimeState.effortOverride, "smart");

  const resPostBad = createMockRes();
  await handleEffortModeHttpRequest(createMockReq("POST", { mode: "invalid_tier" }), resPostBad, runtimeState);
  assert.equal(resPostBad.status, 400);
  assert.equal(runtimeState.effortOverride, "smart");

  const resPostOff = createMockRes();
  await handleEffortModeHttpRequest(createMockReq("POST", { enabled: false }), resPostOff, runtimeState);
  assert.equal(resPostOff.status, 200);
  assert.equal(resPostOff.json().smartEnabled, false);
  assert.equal(runtimeState.effortOverride, "auto");
});

test("installSmartEffortLlmStreamHook routes native antigravity turns and skips orchestrator/auto", () => {
  let registered = null;
  const ctx = {
    on(event, fn) {
      if (event === "llm/stream") registered = fn;
      return () => { registered = null; };
    }
  };
  const cfg = { providerId: "effort-direct", agyPoolPath: "/nonexistent/pool.json" };
  const runtimeState = { effortOverride: "smart", cacheTracker: null, lastRouteDecision: null };
  const off = installSmartEffortLlmStreamHook(ctx, cfg, runtimeState);
  assert.equal(typeof registered, "function");

  // 1. Native antigravity heavy prompt escalates to high
  const opts1 = {
    provider: "antigravity",
    model: "gemini-4-neon",
    reasoningEffort: "medium",
    messages: [{ role: "user", content: "排查并发竞态和状态机重构方案" }]
  };
  registered(opts1, () => "ok");
  assert.equal(opts1.reasoningEffort, "high");
  assert.equal(runtimeState.lastRouteDecision.effort, "high");

  // 2. Orchestrator model is left untouched
  const optsOrch = {
    provider: "antigravity",
    model: "gemini-pro-orchestrator-neon",
    reasoningEffort: "medium",
    messages: [{ role: "user", content: "排查并发竞态" }]
  };
  registered(optsOrch, () => "ok");
  assert.equal(optsOrch.reasoningEffort, "medium");

  // 3. When switched back to auto, native turn is untouched
  runtimeState.effortOverride = "auto";
  const optsAuto = {
    provider: "antigravity",
    model: "gemini-4-neon",
    reasoningEffort: "medium",
    messages: [{ role: "user", content: "排查并发竞态" }]
  };
  registered(optsAuto, () => "ok");
  assert.equal(optsAuto.reasoningEffort, "medium");

  off();
  assert.equal(registered, null);
});
