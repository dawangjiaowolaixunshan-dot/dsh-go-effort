import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
  apply,
  encodeEffortModelId,
  decodeEffortModelId,
  formatEffortLabel,
  handleMdCommand,
  readAgyPoolQuotaSummary,
  formatQuotaMarkdown,
  formatCacheWarmthStatus,
  createOutsourceStore,
  createDirectTurnQueue,
  installOutsourcePreStepHook,
  installOutsourceLlmStreamHook,
  handleOutsourceHttpRequest,
  handleWebGeminiCommand
} from "./index.js";
import {
  packProjectMaterials,
  packReviewMaterials,
  parseMcpResponseBody,
  extractMarkedJsonFromRunResult,
  shouldAttachProjectContext,
  cleanExtractedGeminiBody,
  stripHtmlToCleanText,
  normalizeWebGeminiRole,
  wrapPromptWithRole,
  extractReviewVerdict,
  formatMarkdownCodeFence,
  readLatestIndex,
  updateLatestIndex,
  archiveWebGeminiResult,
  buildSetupAndSendRunCode,
  buildPollAndExtractRunCode,
  buildClickRetryButtonRunCode,
  buildReloadAndCheckRunCode,
  isValidGeminiAppUrl,
  isGenericWebGeminiRefusal,
  sanitizeHistoryForWebGemini,
  createWebGeminiSerialQueue,
  executeWebGeminiDirect
} from "./web-gemini-runner.js";
import {
  extractMessageText,
  buildCompactHistoryContext
} from "./outsource.js";

test("encode and decode effort model ids cleanly", () => {
  const id = encodeEffortModelId("antigravity", "gemini-4-neon", "high");
  assert.equal(id, "antigravity__gemini-4-neon@@high");
  assert.deepEqual(decodeEffortModelId(id), {
    sourceProvider: "antigravity",
    sourceModel: "gemini-4-neon",
    effort: "high"
  });
  assert.equal(decodeEffortModelId("plain-model-id"), null);
  assert.equal(decodeEffortModelId("no-provider@@high"), null);
});

test("formatEffortLabel supports zh and en labels", () => {
  assert.equal(formatEffortLabel("medium", "Medium", "zh"), "中 (medium)");
  assert.equal(formatEffortLabel("xhigh", "Extra", "zh"), "超高 (xhigh)");
  assert.equal(formatEffortLabel("high", "High", "en"), "High");
});

test("expands models with pinning, enriches catalog, registers commands, and forwards reasoningEffort", async () => {
  let registeredAdapter = null;
  let capturedStreamOpts = null;
  let disposeFn = null;
  const registeredCommands = new Map();

  const llm = {
    listProviders: () => [{ id: "antigravity", name: "Antigravity" }],
    async discoverModels(provider) {
      if (provider !== "antigravity") return [];
      return [
        { provider: "antigravity", id: "claude-sonnet", name: "Claude Sonnet", inputModalities: ["text"] },
        { provider: "antigravity", id: "gemini-4-neon", name: "Gemini 4 Neon", inputModalities: ["text", "image"] }
      ];
    },
    async resolveModelInfo(provider, modelId) {
      if (provider === "antigravity" && modelId === "gemini-4-neon") {
        return {
          provider: "antigravity",
          id: "gemini-4-neon",
          name: "Gemini 4 Neon",
          context: { contextWindow: 1_048_576 },
          defaultMaxTokens: 16384,
          reasoning: {
            efforts: [
              { id: "low", name: "Low" },
              { id: "medium", name: "Medium" },
              { id: "high", name: "High" }
            ],
            defaultEffort: "medium"
          }
        };
      }
      if (provider === "antigravity" && modelId === "claude-sonnet") {
        return {
          provider: "antigravity",
          id: "claude-sonnet",
          name: "Claude Sonnet",
          reasoning: {
            efforts: [{ id: "medium", name: "Medium" }],
            defaultEffort: "medium"
          }
        };
      }
      return { provider, id: modelId, name: modelId };
    },
    registerAdapter(providers, adapter) {
      assert.deepEqual(providers, ["effort-direct"]);
      registeredAdapter = adapter;
      return { dispose: () => { registeredAdapter = null; } };
    },
    async *stream(options) {
      capturedStreamOpts = options;
      yield { type: "text-delta", text: "ok" };
    }
  };

  const ctx = {
    llm,
    commands: {
      register(def) {
        registeredCommands.set(def.name, def);
        return () => registeredCommands.delete(def.name);
      }
    },
    effect(fn) {
      disposeFn = fn();
    }
  };

  apply(ctx, { enabled: true });
  assert.ok(registeredAdapter, "adapter should be registered");
  assert.ok(registeredCommands.has("md"), "/md should be registered");
  assert.ok(registeredCommands.has("effort"), "/effort should be registered");
  assert.ok(registeredCommands.has("go-status"), "/go-status should be registered");

  // Pinned gemini-4-neon should appear BEFORE claude-sonnet
  const directModels = await registeredAdapter.listModels("effort-direct");
  assert.equal(directModels.length, 4);
  assert.equal(directModels[0].id, "antigravity__gemini-4-neon@@low");
  assert.equal(directModels[3].id, "antigravity__claude-sonnet@@medium");

  // prepareCall + stream forwards reasoningEffort
  const prepared = await registeredAdapter.prepareCall("effort-direct", "antigravity__gemini-4-neon@@high");
  for await (const _ of prepared.stream({ messages: [{ role: "user", content: "hi" }] })) {
    // consume
  }
  assert.equal(capturedStreamOpts.provider, "antigravity");
  assert.equal(capturedStreamOpts.model, "gemini-4-neon");
  assert.equal(capturedStreamOpts.reasoningEffort, "high");

  // /effort command overrides effort temporarily
  const setRes = await registeredCommands.get("effort").handler({ rawInput: "low" });
  assert.equal(setRes.kind, "success");
  for await (const _ of prepared.stream({ messages: [{ role: "user", content: "hi2" }] })) {
    // consume
  }
  assert.equal(capturedStreamOpts.reasoningEffort, "low");

  // /go-status returns summary
  const statusRes = await registeredCommands.get("go-status").handler({ rawInput: "" });
  assert.equal(statusRes.kind, "success");
  assert.match(statusRes.text, /已展开 \*\*4\*\* 个思考档位项/);

  disposeFn();
  assert.equal(registeredAdapter, null);
  assert.equal(registeredCommands.size, 0);
});

test("/md lists, reads, and extracts toc from markdown files safely", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-go-md-"));
  const mdPath = path.join(tmpDir, "demo-plan.md");
  fs.writeFileSync(mdPath, "# 主标题\n\n第一段内容\n\n## 二级标题\n\n详细说明", "utf8");
  const state = {};

  const listRes = handleMdCommand("", [tmpDir], state);
  assert.equal(listRes.kind, "success");
  assert.match(listRes.text, /demo-plan\.md/);

  const readRes = handleMdCommand("1", [tmpDir], state);
  assert.equal(readRes.kind, "success");
  assert.match(readRes.text, /第一段内容/);

  const tocRes = handleMdCommand("toc 1", [tmpDir], state);
  assert.equal(tocRes.kind, "success");
  assert.match(tocRes.text, /## 二级标题/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("reads 5h and weekly quota summary from pool.json and formats markdown", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-go-quota-"));
  const poolPath = path.join(tmpDir, "pool.json");
  const now = Date.parse("2026-11-30T08:00:00Z");
  fs.writeFileSync(poolPath, JSON.stringify({
    primaryAccountId: "acc1",
    accounts: [{
      id: "acc1",
      enabled: true,
      quotas: {
        google: {
          remainingFraction: 0.96,
          resetTime: "2026-11-30T10:30:00Z",
          weeklyFraction: 0.72,
          weeklyResetTime: "2026-12-03T08:00:00Z"
        },
        anthropic: {
          weeklyFraction: 0.46,
          weeklyResetTime: "2026-12-03T08:00:00Z"
        }
      }
    }]
  }), "utf8");

  const summary = readAgyPoolQuotaSummary(poolPath, now);
  assert.equal(summary.compactTag, "5h 96%(2小时30分后重置) / 周 72%(3天0小时后重置)");
  assert.equal(summary.families.length, 2);

  const md = formatQuotaMarkdown(summary);
  assert.match(md, /\*\*96%\*\*/);
  assert.match(md, /\*\*72%\*\*/);
  assert.match(md, /\*\*46%\*\*/);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("enforces autoCompactWindow cap and formats cache warmth status", () => {
  const now = Date.parse("2026-11-30T10:00:00Z");
  const hot = formatCacheWarmthStatus({
    lastCallAt: now - 45_000,
    lastModel: "gemini-4-neon",
    lastEffort: "medium",
    hotStreak: 3
  }, now);
  assert.match(hot, /热缓存窗口内/);
  assert.match(hot, /连续热命中 3 轮/);

  const cold = formatCacheWarmthStatus({
    lastCallAt: now - 7 * 60_000,
    lastModel: "gemini-4-neon",
    lastEffort: "medium",
    hotStreak: 0
  }, now);
  assert.match(cold, /已静置 7 分钟/);
});

test("direct Web Gemini pipeline queues on pre-step, short-circuits llm/stream with 0 AGY calls, skips title requests, and resets cleanly", async () => {
  const store = createOutsourceStore({
    probeFn: async (host, port) => ({ connected: true, host, port, checkedAt: Date.now() })
  });
  store.update("session-abc", {
    enabled: true,
    model: "carbon",
    thinking: "high",
    webSearch: true,
    attachProject: true,
    onceOnly: true,
    keepHistory: false
  });

  let preStepHandler = null;
  let llmStreamHandler = null;
  const fakeCtx = {
    on(evt, fn) {
      if (evt === "agent/pre-step") preStepHandler = fn;
      if (evt === "llm/stream") llmStreamHandler = fn;
      return () => {
        if (evt === "agent/pre-step") preStepHandler = null;
        if (evt === "llm/stream") llmStreamHandler = null;
      };
    }
  };
  const queue = createDirectTurnQueue();
  const disposePre = installOutsourcePreStepHook(fakeCtx, store, () => {}, queue);

  let runnerCalledWith = null;
  const disposeStream = installOutsourceLlmStreamHook(fakeCtx, store, queue, {
    async *executeRunner(args) {
      runnerCalledWith = args;
      yield { kind: "progress", text: "🌐 正在连接浏览器…\n" };
      yield {
        kind: "done",
        body: "这是网页版 4 Carbon 直接生成的审查报告。",
        actualLabel: "Carbon 高",
        url: "",
        resultFile: "/tmp/demo/03_双子星成品.md",
        elapsedSec: 12,
        packStats: { includedCount: 5, redactedCount: 1 }
      };
    }
  });
  assert.equal(typeof preStepHandler, "function");
  assert.equal(typeof llmStreamHandler, "function");

  const userMsg = {
    id: "msg-user-1",
    role: "user",
    content: [{ type: "text", text: "审核本项目 看看缺陷" }],
    source: { kind: "user" }
  };

  // step === 2 must NOT enqueue
  await preStepHandler(
    { step: 2, agent: { session: { id: "session-abc", header: { cwd: "/tmp/proj" } } }, messages: [userMsg] },
    async () => ({ kind: "accept", messages: [userMsg] })
  );
  assert.equal(queue.size(), 0);

  // step === 1 enqueues direct ticket without injecting synthetic reminder message
  const step1Res = await preStepHandler(
    { step: 1, agent: { session: { id: "session-abc", header: { cwd: "/tmp/proj" } } }, messages: [userMsg] },
    async () => ({ kind: "accept", messages: [userMsg] })
  );
  assert.equal(step1Res.messages.length, 1);
  assert.equal(queue.size(), 1);
  assert.equal(store.getRaw("session-abc").enabled, false);
  assert.equal(store.getRaw("session-abc").model, "carbon");
  assert.equal(store.getRaw("session-abc").thinking, "high");
  assert.equal(store.getRaw("session-abc").attachProject, true);

  // Auxiliary title generation request must pass straight through to next()
  let nextCalledForTitle = false;
  const titleStream = llmStreamHandler(
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      sessionId: "session-abc",
      system: "Create a concise title for an AI coding-assistant session",
      messages: [userMsg]
    },
    () => {
      nextCalledForTitle = true;
      return (async function* () {
        yield { type: "text-delta", text: "标题" };
      })();
    }
  );
  for await (const _ of titleStream) {}
  assert.equal(nextCalledForTitle, true);
  assert.equal(queue.size(), 1);

  // Real turn llm/stream MUST short-circuit (next NEVER called -> 0 AGY quota)
  let nextCalledForMain = false;
  const mainStream = llmStreamHandler(
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      sessionId: "session-abc",
      messages: [userMsg]
    },
    () => {
      nextCalledForMain = true;
      throw new Error("AGY should NEVER be invoked when Web Gemini free pool is active");
    }
  );
  const chunks = [];
  for await (const ch of mainStream) chunks.push(ch);
  assert.equal(nextCalledForMain, false);
  assert.equal(queue.size(), 0);
  assert.equal(runnerCalledWith.promptText, "审核本项目 看看缺陷");
  assert.equal(runnerCalledWith.cwd, "/tmp/proj");
  assert.equal(runnerCalledWith.state.model, "carbon");
  assert.equal(runnerCalledWith.state.thinking, "high");
  assert.ok(chunks.some((c) => c.type === "reasoning-delta" && c.text.includes("正在连接浏览器")));
  const fullText = chunks.filter((c) => c.type === "text-delta").map((c) => c.text).join("");
  assert.match(fullText, /这是网页版 4 Carbon 直接生成的审查报告/);
  assert.match(fullText, /反重力额度消耗：\*\*0\*\*/);
  assert.deepEqual(chunks.find((c) => c.type === "usage")?.usage, { inputTokens: 0, outputTokens: 0 });
  assert.deepEqual(chunks.find((c) => c.type === "finish")?.reason, { kind: "stop" });

  // Next turn (onceOnly auto-reset) must NOT intercept and must fall back to AGY next()
  const userMsg2 = { id: "msg-user-2", role: "user", content: [{ type: "text", text: "下一句" }], source: { kind: "user" } };
  await preStepHandler(
    { step: 1, agent: { session: { id: "session-abc" } }, messages: [userMsg2] },
    async () => ({ kind: "accept", messages: [userMsg2] })
  );
  assert.equal(queue.size(), 0);
  let fellBackToAgy = false;
  const agyStream = llmStreamHandler(
    { provider: "antigravity", model: "gemini-4-neon", sessionId: "session-abc", messages: [userMsg2] },
    () => {
      fellBackToAgy = true;
      return (async function* () { yield { type: "finish", reason: { kind: "stop" } }; })();
    }
  );
  for await (const _ of agyStream) {}
  assert.equal(fellBackToAgy, true);

  disposeStream();
  disposePre();
});

test("web-gemini-runner packs project safely with redaction and parses SSE MCP responses", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-pack-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-out-"));
  try {
    fs.writeFileSync(path.join(tmpDir, "README.md"), "# Demo\nkey=sk-1234567890abcdefghijklmno", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".env"), "SECRET=topsecret", "utf8");
    fs.writeFileSync(path.join(tmpDir, "device-sessions.json"), "{\"token\":\"abc\"}", "utf8");
    fs.writeFileSync(path.join(tmpDir, "app.mjs"), "export const x = 1;\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "GB_T_题录页.html"), "<html><head><style>body{}</style><script>alert(1)</script></head><body><h1>标准标题</h1><p>正文内容</p></body></html>", "utf8");
    fs.writeFileSync(path.join(tmpDir, "dummy.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));

    const intent = shouldAttachProjectContext("审核本项目 看看缺陷", false, tmpDir);
    assert.equal(intent.attach, true);
    const plainChat = shouldAttachProjectContext("今天武汉天气怎么样", false, tmpDir);
    assert.equal(plainChat.attach, false);

    const packed = packProjectMaterials({ targets: [tmpDir], cwd: tmpDir, title: "Demo", archiveRoot: outDir });
    assert.equal(packed.stats.includedCount, 3);
    assert.equal(packed.stats.includedHtmlSnapshotCount, 1);
    assert.equal(packed.stats.directCount, 0);
    assert.equal(packed.stats.redactedCount, 1);
    const bundleContent = fs.readFileSync(packed.bundlePath, "utf8");
    assert.match(bundleContent, /\[已脱敏_接口密钥\]/);
    assert.doesNotMatch(bundleContent, /topsecret/);
    assert.doesNotMatch(bundleContent, /device-sessions/);
    assert.doesNotMatch(bundleContent, /alert\(1\)/);
    assert.match(bundleContent, /标准标题/);
    assert.equal(stripHtmlToCleanText("<script>x</script><p>你好</p><p>世界</p>"), "你好\n世界");

    const sseBody = 'data: \nid: 0\n\ndata: {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"__DGE_WG_JSON_BEGIN__{\\"ok\\":true,\\"pageId\\":42}__DGE_WG_JSON_END__"}]}}\n\n';
    const parsedMcp = parseMcpResponseBody(sseBody, "text/event-stream");
    assert.equal(parsedMcp.id, 1);
    const extracted = extractMarkedJsonFromRunResult(parsedMcp.result);
    assert.deepEqual(extracted.parsed, { ok: true, pageId: 42 });
    assert.equal(cleanExtractedGeminiBody("正文内容\n01_项目脱敏材料包.md\n第二段。\n01_项目脱敏材料包.md", ["01_项目脱敏材料包.md"]), "正文内容\n第二段。");
    assert.equal(cleanExtractedGeminiBody("句尾换行\n。\n\n\n下一段", []), "句尾换行。\n\n下一段");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("/api/dsh-go-effort/outsource HTTP endpoint & /web-gemini command stay synchronized", async () => {
  const store = createOutsourceStore({
    probeFn: async (host, port) => ({ connected: true, host, port, checkedAt: Date.now() })
  });
  const server = http.createServer((req, res) => {
    void handleOutsourceHttpRequest(req, res, store);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const postRes = await fetch(`http://127.0.0.1:${port}/api/dsh-go-effort/outsource`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "session-http",
        enabled: true,
        model: "neon",
        thinking: "high",
        webSearch: true,
        onceOnly: false,
        keepHistory: true
      })
    });
    assert.equal(postRes.status, 200);
    const postJson = await postRes.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.state.enabled, true);
    assert.equal(postJson.state.model, "neon");
    assert.equal(postJson.state.thinking, "high");
    assert.equal(postJson.state.webSearch, true);
    assert.equal(postJson.badge, "网页免费 · Neon · 高 · 联网");
    assert.equal(postJson.models.length, 4);
    assert.equal(postJson.thinkingLevels.length, 3);
    assert.equal(postJson.browser.connected, true);

    const getRes = await fetch(`http://127.0.0.1:${port}/api/dsh-go-effort/outsource?sessionId=session-http`);
    const getJson = await getRes.json();
    assert.equal(getJson.state.model, "neon");

    const cmdRes = await handleWebGeminiCommand("carbon low search=0 proj=1 once=1 keep=0", "session-http", store);
    assert.equal(cmdRes.kind, "success");
    assert.match(cmdRes.text, /4 Carbon/);
    assert.match(cmdRes.text, /\[wg:v=6;enabled=1;model=carbon;thinking=low;search=0;once=1;keep=0;proj=1;conn=1\]/);
    assert.equal(store.getRaw("session-http").enabled, true);
    assert.equal(store.getRaw("session-http").model, "carbon");
    assert.equal(store.getRaw("session-http").thinking, "low");
    assert.equal(store.getRaw("session-http").attachProject, true);

    // Backward-compatible legacy alias should also work smoothly
    const legacyRes = await handleWebGeminiCommand("review once=1 keep=0", "session-http", store);
    assert.equal(legacyRes.kind, "success");
    assert.equal(store.getRaw("session-http").model, "carbon");
    assert.equal(store.getRaw("session-http").thinking, "high");

    const offRes = await handleWebGeminiCommand("off", "session-http", store);
    assert.equal(offRes.kind, "success");
    assert.equal(store.getRaw("session-http").enabled, false);

    // /web-gemini fetch retrieves finished background tab cleanly
    const fetchRes = await handleWebGeminiCommand("fetch 184", "session-http", store, () => {}, {
      fetchPageFn: async ({ pageId }) => ({
        ok: true,
        done: true,
        pageId,
        body: "补抓到的完整报告正文",
        url: "https://gemini.google.com/app/demo",
        resultFile: "/tmp/03_双子星成品.md"
      })
    });
    assert.equal(fetchRes.kind, "success");
    assert.match(fetchRes.text, /补抓到的完整报告正文/);
    assert.match(fetchRes.text, /反重力额度消耗：\*\*0\*\*/);

    const badRes = await handleWebGeminiCommand("unknown_mode", "session-http", store);
    assert.equal(badRes.kind, "error");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("client.js registers dual composer slots cleanly in module loader sandbox", () => {
  const clientCode = fs.readFileSync(new URL("./client.js", import.meta.url), "utf8");
  let loadedMod = null;
  const registeredSlots = [];
  const fakeDoc = {
    head: { appendChild() {} },
    body: {},
    getElementById() { return null; },
    createElement() { return { id: "", textContent: "" }; }
  };
  const sandbox = {
    console,
    document: fakeDoc,
    window: {
      location: { pathname: "/", search: "", hash: "" },
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      __ModuleLoader__: {
        load({ factory }) {
          loadedMod = factory((id) => {
            if (id === "react") {
              return {
                Fragment: Symbol("Fragment"),
                createElement: () => ({}),
                useState: (v) => [typeof v === "function" ? v() : v, () => {}],
                useEffect: () => {},
                useRef: (v) => ({ current: v }),
                useCallback: (fn) => fn
              };
            }
            if (id === "react-dom") return { createPortal: (node) => node };
            throw new Error(`unexpected require: ${id}`);
          });
        }
      }
    }
  };
  vm.runInNewContext(clientCode, sandbox, { filename: "client.js" });
  assert.ok(loadedMod && typeof loadedMod.apply === "function");

  let cleanup = null;
  loadedMod.apply({
    slots: {
      inject(slotName, fn) {
        return fn();
      },
      register(meta) {
        registeredSlots.push(meta);
        return () => {};
      }
    },
    effect(fn) {
      cleanup = fn();
    }
  });
  const names = registeredSlots.map((s) => s.name);
  assert.deepEqual(names, ["conversation.input.right", "conversation.input.model.options"]);

  // Render component functions in sandbox to verify v0.7.0 preset/continue/handover nodes construct cleanly
  const createEl = (type, props, ...children) => ({ type, props: props || {}, children });
  let pillComp = null;
  let optComp = null;
  const fakeDoc2 = {
    head: { appendChild() {} },
    body: {},
    getElementById() { return null; },
    createElement() { return { id: "", textContent: "" }; },
    addEventListener() {},
    removeEventListener() {},
    querySelectorAll() { return []; }
  };
  const sandbox2 = {
    console,
    document: fakeDoc2,
    window: {
      location: { pathname: "/session-demo12345", search: "", hash: "" },
      innerWidth: 1200,
      innerHeight: 800,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      __ModuleLoader__: {
        load({ factory }) {
          const mod = factory((id) => {
            if (id === "react") {
              return {
                Fragment: "Fragment",
                createElement: createEl,
                useState: (v) => [typeof v === "function" ? v() : v, () => {}],
                useEffect: () => {},
                useRef: (v) => ({ current: v }),
                useCallback: (fn) => fn
              };
            }
            if (id === "react-dom") return { createPortal: (node) => node };
            throw new Error(`unexpected require: ${id}`);
          });
          mod.apply({
            slots: {
              inject(_slotName, fn) { return fn(); },
              register(meta, comp) {
                if (meta.id === "dge-web-gemini-pill") pillComp = comp;
                if (meta.id === "dge-web-gemini-option") optComp = comp;
                return () => {};
              }
            }
          });
        }
      }
    }
  };
  vm.runInNewContext(clientCode, sandbox2, { filename: "client.js" });
  assert.equal(typeof pillComp, "function");
  assert.equal(typeof optComp, "function");
  const pillTree = pillComp({ sessionId: "session-demo12345" });
  const optTree = optComp({ sessionId: "session-demo12345" });
  assert.ok(pillTree && optTree);

  if (typeof cleanup === "function") cleanup();
});

test("role prompt wrapping and review verdict extraction cover PASS/BLOCK/UNKNOWN", () => {
  assert.equal(normalizeWebGeminiRole("plan"), "plan");
  assert.equal(normalizeWebGeminiRole("调研"), "research");
  assert.equal(normalizeWebGeminiRole("审稿"), "review");
  assert.equal(normalizeWebGeminiRole("free"), "none");
  assert.equal(normalizeWebGeminiRole("invalid-role"), null);

  const researchPrompt = wrapPromptWithRole("调研 Node 22 sqlite", "research");
  assert.match(researchPrompt, /联网深度调研顾问/);
  assert.match(researchPrompt, /调研 Node 22 sqlite/);

  const planPrompt = wrapPromptWithRole("设计缓存层", "plan");
  assert.match(planPrompt, /总设计师/);
  assert.match(planPrompt, /涉及文件清单/);
  assert.match(planPrompt, /验收测试命令/);

  const reviewPrompt = wrapPromptWithRole("复核代码", "review");
  assert.match(reviewPrompt, /VERDICT: PASS/);
  assert.match(reviewPrompt, /VERDICT: BLOCK/);

  const noneWithFiles = wrapPromptWithRole("帮我修复一下这个 bug", "none", { hasAttachedMaterials: true });
  assert.equal(noneWithFiles, "帮我修复一下这个 bug");
  assert.equal(wrapPromptWithRole("今天天气不错", "none", { hasAttachedMaterials: false }), "今天天气不错");

  assert.equal(extractReviewVerdict("开头说明\n**VERDICT: PASS**\n细节"), "PASS");
  assert.equal(extractReviewVerdict("问题清单...\n`VERDICT: BLOCK`\n请修复"), "BLOCK");
  assert.equal(extractReviewVerdict("## 审稿结论：通过\n无问题"), "PASS");
  assert.equal(extractReviewVerdict("最终判定：打回\n存在 P0 漏洞"), "BLOCK");
  assert.equal(extractReviewVerdict("普通分析内容，没有明确结论"), "UNKNOWN");
});

test("dynamic markdown fences, enhanced secret redaction, hidden whitelist, and >10 upload warning", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-sec-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-sec-out-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "nested.md"),
      "示例：\n```js\nconsole.log(1);\n```\n四反引号：\n````md\nnested\n````\n五反引号：\n`````txt\nhi\n`````\n",
      "utf8"
    );
    fs.writeFileSync(path.join(tmpDir, "prod.env"), "DB_PASS=secret_prod_123", "utf8");
    fs.writeFileSync(path.join(tmpDir, "local.env"), "TOKEN=secret_local_456", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".env.example"), "PORT=3000\nAPI_KEY=replace_me", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".env.template"), "HOST=127.0.0.1", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".gitignore"), "node_modules/\n*.log\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, ".dockerignore"), ".git\n", "utf8");
    fs.writeFileSync(
      path.join(tmpDir, "secrets.txt"),
      [
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA123456\n-----END RSA PRIVATE KEY-----",
        "aws=AKIAIOSFODNN7EXAMPLE",
        "dsn=postgres://dbuser:SuperPass99@db.internal:5432/appdb"
      ].join("\n"),
      "utf8"
    );

    const fence = formatMarkdownCodeFence("````\ncode\n````", "md");
    assert.ok(fence.startsWith("`````md\n"));
    assert.ok(fence.endsWith("\n`````"));

    const packed = packProjectMaterials({ targets: [tmpDir], cwd: tmpDir, title: "Sec", archiveRoot: outDir });
    const bundle = fs.readFileSync(packed.bundlePath, "utf8");
    assert.doesNotMatch(bundle, /secret_prod_123/);
    assert.doesNotMatch(bundle, /secret_local_456/);
    assert.match(bundle, /replace_me/);
    assert.match(bundle, /HOST=127\.0\.0\.1/);
    assert.match(bundle, /node_modules\//);
    assert.match(bundle, /`\.gitignore`/);
    assert.match(bundle, /`\.dockerignore`/);
    assert.match(bundle, /\[已脱敏_私钥块\]/);
    assert.match(bundle, /\[已脱敏_AWS访问密钥\]/);
    assert.match(bundle, /postgres:\/\/dbuser:\[已脱敏_密码\]@db\.internal:5432\/appdb/);
    assert.doesNotMatch(bundle, /SuperPass99/);
    assert.match(bundle, /``````md/);

    // Explicit 11 attachments should trigger warnings
    const extraTargets = [path.join(tmpDir, "nested.md")];
    for (let i = 1; i <= 11; i++) {
      const p = path.join(tmpDir, `img-${i}.png`);
      fs.writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, i]));
      extraTargets.push(p);
    }
    const packedMany = packProjectMaterials({ targets: extraTargets, cwd: tmpDir, title: "Many", archiveRoot: outDir });
    assert.equal(packedMany.uploadFiles.length, 12);
    assert.ok(Array.isArray(packedMany.stats.warnings) && packedMany.stats.warnings.length >= 1);
    assert.match(packedMany.stats.warnings[0], /超过建议上限 10 个/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("packReviewMaterials collects git diff/status + plan/receipt/testSummary and falls back cleanly on non-git dirs", () => {
  const gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-git-"));
  const nonGitDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-nongit-"));
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: gitDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: gitDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: gitDir, stdio: "ignore" });
    fs.writeFileSync(path.join(gitDir, "app.js"), "export const v = 1;\n", "utf8");
    execFileSync("git", ["add", "app.js"], { cwd: gitDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "init"], { cwd: gitDir, stdio: "ignore" });

    // Staged change + unstaged change with secret + plan & receipt
    fs.writeFileSync(path.join(gitDir, "staged.js"), "export const s = 2;\n", "utf8");
    execFileSync("git", ["add", "staged.js"], { cwd: gitDir, stdio: "ignore" });
    fs.writeFileSync(path.join(gitDir, "app.js"), "export const v = 2;\nconst ak = 'AKIAIOSFODNN7EXAMPLE';\n", "utf8");

    const archiveDir = path.join(gitDir, "双子星外包成果");
    fs.mkdirSync(archiveDir, { recursive: true });
    const planFile = path.join(archiveDir, "20261206_plan_03_双子星成品.md");
    fs.writeFileSync(planFile, "# 规划方案\n1. 修改 app.js\n", "utf8");
    updateLatestIndex(gitDir, {
      role: "plan",
      title: "规划",
      resultFile: planFile,
      actualLabel: "Carbon 高",
      charCount: 20
    });
    fs.writeFileSync(path.join(archiveDir, "最新施工回执.md"), "# 施工回执\n已修改 app.js\n", "utf8");

    const revPack = packReviewMaterials({
      cwd: gitDir,
      title: "复核",
      testSummary: "✔ all 12 tests passed"
    });
    assert.equal(revPack.stats.isGitRepo, true);
    assert.ok(revPack.stats.changedCount >= 2);
    assert.ok(revPack.stats.diffBytes > 0);
    assert.equal(revPack.stats.includedPlan, true);
    assert.equal(revPack.stats.includedReceipt, true);
    assert.equal(revPack.stats.includedTestSummary, true);
    const revContent = fs.readFileSync(revPack.bundlePath, "utf8");
    assert.match(revContent, /\[已脱敏_AWS访问密钥\]/);
    assert.doesNotMatch(revContent, /AKIAIOSFODNN7EXAMPLE/);
    assert.match(revContent, /已修改 app\.js/);
    assert.match(revContent, /all 12 tests passed/);

    // Non-Git directory fallback
    fs.writeFileSync(path.join(nonGitDir, "draft.md"), "# 方案草稿\n正文内容", "utf8");
    const nonGitPack = packReviewMaterials({ cwd: nonGitDir, title: "文档复核" });
    assert.equal(nonGitPack.stats.isGitRepo, false);
    const nonGitContent = fs.readFileSync(nonGitPack.bundlePath, "utf8");
    assert.match(nonGitContent, /非 Git 仓库，已降级为最近修改文件快照/);
    assert.match(nonGitContent, /方案草稿/);
  } finally {
    fs.rmSync(gitDir, { recursive: true, force: true });
    fs.rmSync(nonGitDir, { recursive: true, force: true });
  }
});

test("LATEST.json updates byRole and preserves lastChatUrl across roles", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-latest-"));
  try {
    const planFile = archiveWebGeminiResult({
      cwd: tmpDir,
      title: "架构规划",
      promptText: "设计架构",
      body: "这是架构规划正文",
      role: "plan",
      actualModel: "Carbon 高",
      webSearch: false,
      keepHistory: true,
      url: "https://gemini.google.com/app/chat001",
      elapsedSec: 5
    });
    assert.ok(fs.existsSync(planFile));

    const revFile = archiveWebGeminiResult({
      cwd: tmpDir,
      title: "复核",
      promptText: "复核",
      body: "VERDICT: PASS\n复核通过",
      role: "review",
      actualModel: "Carbon 高",
      webSearch: false,
      keepHistory: false,
      url: "",
      elapsedSec: 3
    });
    assert.ok(fs.existsSync(revFile));

    const idx = readLatestIndex(tmpDir);
    assert.equal(idx.version, 1);
    assert.equal(idx.latest.role, "review");
    assert.equal(idx.latest.verdict, "PASS");
    assert.equal(idx.byRole.plan.resultFile, planFile);
    assert.equal(idx.byRole.review.resultFile, revFile);
    assert.equal(idx.lastChatUrl, "https://gemini.google.com/app/chat001");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("installOutsourcePreStepHook keeps user messages clean when returning to AGY and warns gently on refusal", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-handover-"));
  try {
    const store = createOutsourceStore({
      probeFn: async (host, port) => ({ connected: true, host, port, checkedAt: Date.now() })
    });
    const queue = createDirectTurnQueue();
    let preStepHandler = null;
    let llmStreamHandler = null;
    const fakeCtx = {
      on(evt, fn) {
        if (evt === "agent/pre-step") preStepHandler = fn;
        if (evt === "llm/stream") llmStreamHandler = fn;
        return () => {};
      }
    };

    const bigBody = "规划详文：".repeat(300) + "\n结尾标记";
    const resultFile = path.join(tmpDir, "03_双子星成品.md");
    fs.writeFileSync(resultFile, bigBody, "utf8");

    installOutsourcePreStepHook(fakeCtx, store, () => {}, queue);
    let capturedTestSummary = "";
    let emitRefusal = false;
    installOutsourceLlmStreamHook(fakeCtx, store, queue, {
      async *executeRunner(args) {
        capturedTestSummary = args.testSummary || "";
        yield {
          kind: "done",
          body: emitRefusal ? "我只是一个语言模型，理解不了这个问题，因此没法帮上忙。" : bigBody,
          role: emitRefusal ? "none" : "review",
          verdict: emitRefusal ? "UNKNOWN" : "PASS",
          isRefusal: emitRefusal,
          actualLabel: "Carbon 高",
          url: "https://gemini.google.com/app/thread99",
          resultFile,
          elapsedSec: 4
        };
      }
    });

    store.update("sess-ho", { enabled: true, role: "review", model: "carbon", thinking: "high", onceOnly: true });
    const toolMsg = { role: "tool", content: "PASS 10 tests, 0 failed" };
    const u1 = { id: "u1", role: "user", content: [{ type: "text", text: "复核改动" }], source: { kind: "user" } };
    await preStepHandler(
      { step: 1, agent: { session: { id: "sess-ho", header: { cwd: tmpDir } } }, messages: [toolMsg, u1] },
      async () => ({ kind: "accept", messages: [u1] })
    );
    const s1 = llmStreamHandler({ sessionId: "sess-ho", messages: [u1] }, () => (async function* () {})());
    let out1 = "";
    for await (const ev of s1) {
      if (ev.type === "text-delta") out1 += ev.text;
    }
    assert.match(capturedTestSummary, /PASS 10 tests/);
    assert.match(out1, /已自动存盘/);
    assert.equal(store.getLastArtifact("sess-ho")?.verdict, "PASS");

    // Returning to AGY keeps the user message untouched (no forced handover prefix).
    const u2 = { id: "u2", role: "user", content: [{ type: "text", text: "按结果继续" }], source: { kind: "user" } };
    const res2 = await preStepHandler(
      { step: 1, agent: { session: { id: "sess-ho", header: { cwd: tmpDir } } }, messages: [u2] },
      async () => ({ kind: "accept", messages: [u2] })
    );
    assert.equal(res2.messages[0].content[0].text, "按结果继续");

    // Refusal response shows a friendly notice and preserves the previous good artifact.
    emitRefusal = true;
    store.update("sess-ho", { enabled: true, role: "none", model: "carbon", thinking: "high", onceOnly: true });
    const u3 = { id: "u3", role: "user", content: "再问一个问题", source: { kind: "user" } };
    await preStepHandler(
      { step: 1, agent: { session: { id: "sess-ho", header: { cwd: tmpDir } } }, messages: [u3] },
      async () => ({ kind: "accept", messages: [u3] })
    );
    const s3 = llmStreamHandler({ sessionId: "sess-ho", messages: [u3] }, () => (async function* () {})());
    let out3 = "";
    for await (const ev of s3) {
      if (ev.type === "text-delta") out3 += ev.text;
    }
    assert.match(out3, /温馨提示/);
    assert.match(out3, /未覆盖/);
    assert.equal(store.getLastArtifact("sess-ho")?.verdict, "PASS");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extractMessageText and buildCompactHistoryContext strip reasoning, tool logs, footers, and refusals", () => {
  const mixedAssistant = {
    role: "assistant",
    content: [
      { type: "reasoning", text: "Internal english chain-of-thought and 彻底绕开反重力 progress log" },
      { type: "tool-call", text: "should never leak" },
      { type: "text", text: "这是给用户看的干净正文。\n\n---\n> 🌐 由 **Gemini 网页免费池（Carbon 高）** 完成 · 耗时 12 秒" }
    ]
  };
  assert.doesNotMatch(extractMessageText(mixedAssistant), /Internal english|彻底绕开反重力|should never leak/);
  assert.match(extractMessageText(mixedAssistant), /这是给用户看的干净正文/);

  const refusalAssistant = {
    role: "assistant",
    content: [{ type: "text", text: "我只会生成文本，你提出的问题超出了我的程序逻辑范畴。" }]
  };
  const u1 = { id: "u1", role: "user", content: [{ type: "text", text: "第一句" }], source: { kind: "user" } };
  const u2 = { id: "u2", role: "user", content: [{ type: "text", text: "当前句" }], source: { kind: "user" } };
  const ctx = buildCompactHistoryContext([u1, mixedAssistant, refusalAssistant, u2], "u2");
  assert.match(ctx, /用户：第一句/);
  assert.match(ctx, /助手：这是给用户看的干净正文。/);
  assert.doesNotMatch(ctx, /网页免费池/);
  assert.doesNotMatch(ctx, /Internal english|彻底绕开反重力/);
  assert.doesNotMatch(ctx, /程序逻辑范畴/);
  assert.doesNotMatch(ctx, /当前句/);
});

test("isGenericWebGeminiRefusal detects boilerplate refusals and prevents overwriting LATEST.json", () => {
  assert.equal(isGenericWebGeminiRefusal("我只是一个语言模型，理解不了这个问题，因此没法帮上忙。"), true);
  assert.equal(isGenericWebGeminiRefusal("我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。"), true);
  assert.equal(isGenericWebGeminiRefusal("请恕我爱莫能助，我只是一个语言模型，不能理解或回复你的这个问题。"), true);
  assert.equal(isGenericWebGeminiRefusal("抱歉，我只是一个语言模型，无法协助完成此操作。"), true);
  assert.equal(isGenericWebGeminiRefusal("我只会生成文本，你提出的问题超出了我的程序逻辑范畴。"), true);
  assert.equal(isGenericWebGeminiRefusal("我是一个文本 AI，这超出了我的能力范围。"), true);
  assert.equal(isGenericWebGeminiRefusal("我是一个语言模型，这超出了我的设计用途。"), true);
  assert.equal(isGenericWebGeminiRefusal("由于程序代码的局限，我没法办到。"), true);
  assert.equal(isGenericWebGeminiRefusal("由于程序代码的局限，我无法办到。"), true);
  assert.equal(isGenericWebGeminiRefusal("由于程序代码的局限，我无法完成。"), true);
  assert.equal(isGenericWebGeminiRefusal("I'm just a language model and can't help with that."), true);
  assert.equal(isGenericWebGeminiRefusal("我只是一个语言模型，下面我为你整理一份完整的背单词方案。"), false);
  assert.equal(isGenericWebGeminiRefusal("由于程序代码的局限，旧架构无法直接热更新，建议通过独立隔离层和探活机制分阶段重构来解决断连问题。"), false);
  assert.equal(isGenericWebGeminiRefusal("这是一个完整的四年级背单词比赛 HTML 规划方案，分为词库导入、听音拼写、错词本三个核心模块。"), false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-refusal-"));
  try {
    const goodFile = archiveWebGeminiResult({
      cwd: tmpDir,
      title: "好方案",
      promptText: "规划一下",
      body: "## 完整规划\n1. 听音拼写\n2. 冲刺计时",
      role: "none",
      actualModel: "Carbon 高",
      webSearch: false,
      keepHistory: true,
      url: "https://gemini.google.com/app/good123",
      elapsedSec: 15
    });
    const refusalFile = archiveWebGeminiResult({
      cwd: tmpDir,
      title: "拒答",
      promptText: "再问一下",
      body: "我只是一个语言模型，理解不了这个问题，因此没法帮上忙。",
      role: "none",
      actualModel: "Carbon 高",
      webSearch: false,
      keepHistory: false,
      url: "",
      elapsedSec: 4
    });
    assert.ok(fs.existsSync(refusalFile));
    assert.match(fs.readFileSync(refusalFile, "utf8"), /未覆盖 LATEST\.json/);

    const idx = readLatestIndex(tmpDir);
    assert.equal(idx.latest.resultFile, goodFile);
    assert.equal(idx.lastChatUrl, "https://gemini.google.com/app/good123");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("buildSetupAndSendRunCode validates continueUrl, skips temp chat, and preserves baselineCount", () => {
  assert.equal(isValidGeminiAppUrl("https://gemini.google.com/app/abc123_xyz"), true);
  assert.equal(isValidGeminiAppUrl("https://evil.example.com/app/abc123"), false);
  assert.equal(isValidGeminiAppUrl("javascript:alert(1)"), false);

  assert.throws(() => {
    buildSetupAndSendRunCode({ continueUrl: "https://evil.example.com/steal", promptText: "hi" });
  }, /非法的 Gemini 续聊链接/);

  const code = buildSetupAndSendRunCode({
    continueUrl: "https://gemini.google.com/app/abc123_xyz",
    keepHistory: false,
    promptText: "继续追问"
  });
  assert.match(code, /"continueUrl":"https:\/\/gemini\.google\.com\/app\/abc123_xyz"/);
  assert.match(code, /!CFG\.keepHistory && !CFG\.continueUrl/);
  assert.match(code, /document\.querySelectorAll\("message-content"\)\.length/);
});

test("/web alias, role presets, shorthand ch, space toggles, latest, continue, and HTTP v0.7.0 payload work cleanly", async () => {
  const registeredCommands = new Map();
  const fakeCtx = {
    llm: {
      listProviders: () => [],
      registerAdapter: () => ({ dispose() {} })
    },
    commands: {
      register(def) {
        registeredCommands.set(def.name, def);
        return () => registeredCommands.delete(def.name);
      }
    },
    effect() {}
  };
  apply(fakeCtx, { enabled: true });
  assert.ok(registeredCommands.has("web"));
  assert.ok(registeredCommands.has("web-gemini"));
  assert.equal(registeredCommands.get("web").handler, registeredCommands.get("web-gemini").handler);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-cmd-"));
  const store = createOutsourceStore({
    probeFn: async (host, port) => ({ connected: true, host, port, checkedAt: Date.now() })
  });
  const server = http.createServer((req, res) => {
    void handleOutsourceHttpRequest(req, res, store, () => {}, { resolveCwdFn: () => tmpDir });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const planRes = await handleWebGeminiCommand("plan", "s-cmd", store, () => {}, { cwd: tmpDir });
    assert.equal(planRes.kind, "success");
    assert.equal(store.getRaw("s-cmd").role, "plan");
    assert.equal(store.getRaw("s-cmd").model, "carbon");
    assert.equal(store.getRaw("s-cmd").thinking, "high");
    assert.equal(store.getRaw("s-cmd").attachProject, true);

    const resRes = await handleWebGeminiCommand("research", "s-cmd", store, () => {}, { cwd: tmpDir });
    assert.equal(resRes.kind, "success");
    assert.equal(store.getRaw("s-cmd").role, "research");
    assert.equal(store.getRaw("s-cmd").webSearch, true);

    const shortRes = await handleWebGeminiCommand("ch search on proj off keep on once off continue on", "s-cmd", store, () => {}, { cwd: tmpDir });
    assert.equal(shortRes.kind, "success");
    const st = store.getRaw("s-cmd");
    assert.equal(st.model, "carbon");
    assert.equal(st.thinking, "high");
    assert.equal(st.webSearch, true);
    assert.equal(st.attachProject, false);
    assert.equal(st.keepHistory, true);
    assert.equal(st.onceOnly, false);
    assert.equal(st.continueChat, true);

    const planPath = path.join(tmpDir, "03_双子星成品.md");
    fs.writeFileSync(planPath, "# 方案\n内容", "utf8");
    updateLatestIndex(tmpDir, {
      role: "plan",
      title: "方案",
      resultFile: planPath,
      url: "https://gemini.google.com/app/demo777",
      actualLabel: "Carbon 高",
      charCount: 10
    });

    const latestRes = await handleWebGeminiCommand("latest", "s-cmd", store, () => {}, { cwd: tmpDir });
    assert.equal(latestRes.kind, "success");
    assert.match(latestRes.text, /LATEST\.json/);
    assert.match(latestRes.text, /demo777/);

    const httpGet = await fetch(`http://127.0.0.1:${port}/api/dsh-go-effort/outsource?sessionId=s-cmd`);
    const httpJson = await httpGet.json();
    assert.equal(httpJson.version, "0.7.0");
    assert.equal(httpJson.roles.length, 4);
    assert.equal(httpJson.latest.lastChatUrl, "https://gemini.google.com/app/demo777");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("web-gemini-cli.mjs supports --help, --version, --dry-run --json, and --latest --json with compact stdout", () => {
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "web-gemini-cli.mjs");
  const verOut = execFileSync(process.execPath, [cliPath, "--version"], { encoding: "utf8" }).trim();
  assert.equal(verOut, "0.7.0");

  const helpOut = execFileSync(process.execPath, [cliPath, "--help"], { encoding: "utf8" });
  assert.match(helpOut, /web-gemini-cli v0\.7\.0/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-cli-"));
  try {
    const sampleFile = path.join(tmpDir, "demo.js");
    fs.writeFileSync(sampleFile, "export const x = 'SECRET_KEY=sk-1234567890abcdefghijklmno';\n".repeat(40), "utf8");

    const dryRaw = execFileSync(
      process.execPath,
      [
        cliPath,
        "--role", "plan",
        "--files", sampleFile,
        "--instruction", "请制定重构计划",
        "--cwd", tmpDir,
        "--dry-run",
        "--json"
      ],
      { encoding: "utf8" }
    );
    const dryJson = JSON.parse(dryRaw);
    assert.equal(dryJson.status, "dry-run");
    assert.equal(dryJson.role, "plan");
    assert.equal(dryJson.model, "carbon");
    assert.equal(dryJson.thinking, "high");
    assert.equal(dryJson.uploadFiles.length, 1);
    assert.ok(dryJson.preview.length <= 305);
    assert.doesNotMatch(dryRaw, /sk-1234567890/);

    const resFile = path.join(tmpDir, "03_双子星成品.md");
    fs.writeFileSync(resFile, "长正文".repeat(1000), "utf8");
    updateLatestIndex(tmpDir, {
      role: "plan",
      title: "cli-test",
      resultFile: resFile,
      body: "长正文".repeat(1000),
      actualLabel: "Carbon 高",
      charCount: 3000
    });

    const latestRaw = execFileSync(
      process.execPath,
      [cliPath, "--latest", "--cwd", tmpDir, "--json"],
      { encoding: "utf8" }
    );
    const latestJson = JSON.parse(latestRaw);
    assert.equal(latestJson.status, "ok");
    assert.equal(latestJson.latest.resultFile, resFile);
    assert.ok(latestJson.latest.preview.length <= 305);
    assert.ok(latestRaw.length < 2500, "stdout must remain compact and never dump full multi-KB body");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("executeWebGeminiDirect serializes same-account requests FIFO with cooldown buffer and keeps distinct accounts independent", async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-queue-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-work-"));
  try {
    const queue = createWebGeminiSerialQueue({
      lockDir,
      cooldownMs: 70,
      refusalCooldownMs: 140,
      fileLockPollMs: 15,
      heartbeatMs: 0
    });

    let activeCount = 0;
    let maxConcurrent = 0;
    const timeline = [];
    const timestamps = {};

    const makeMockClient = (tag, delayMs, responseText) => () => ({
      async initialize() {},
      async callTool() {},
      async runScript(code) {
        if (code.includes("browser.open")) {
          activeCount += 1;
          maxConcurrent = Math.max(maxConcurrent, activeCount);
          timeline.push(`start:${tag}`);
          timestamps[`start:${tag}`] = Date.now();
          await new Promise((r) => setTimeout(r, delayMs));
          return {
            ok: true,
            pageId: 100,
            baselineCount: 0,
            actualPickerLine: '当前模式为“Neon 中”',
            uploadedNames: [],
            notes: []
          };
        }
        if (code.includes("message-content")) {
          timeline.push(`end:${tag}`);
          timestamps[`end:${tag}`] = Date.now();
          activeCount -= 1;
          return {
            done: true,
            text: responseText,
            url: `https://gemini.google.com/app/${tag}`
          };
        }
        return { ok: true };
      }
    });

    const collect = async (tag, opts) => {
      const events = [];
      for await (const ev of executeWebGeminiDirect({
        promptText: `任务 ${tag}`,
        cwd: workDir,
        state: { model: "neon", thinking: "medium", webSearch: false, keepHistory: true, attachProject: false },
        serverUrl: opts.serverUrl || "http://127.0.0.1:9010/mcp",
        serialQueue: queue,
        clientFactory: makeMockClient(tag, opts.delayMs ?? 45, opts.body || `这是 ${tag} 的完整正常回复内容。`),
        pollWindowMs: 1000,
        maxRefusalRetries: 0
      })) {
        events.push(ev);
      }
      return events;
    };

    const pA = collect("A", { delayMs: 60 });
    await new Promise((r) => setTimeout(r, 12));
    const pB = collect("B", { delayMs: 30, body: "我只是一个语言模型，不具备这方面的信息或能力，因此没法帮到你。" });
    await new Promise((r) => setTimeout(r, 12));
    const pC = collect("C", { delayMs: 25 });

    const [evA, evB, evC] = await Promise.all([pA, pB, pC]);

    assert.equal(maxConcurrent, 1, "same account requests must never overlap");
    assert.deepEqual(timeline, ["start:A", "end:A", "start:B", "end:B", "start:C", "end:C"]);
    assert.ok(timestamps["start:B"] - timestamps["end:A"] >= 50, "normal cooldown should separate A and B");
    assert.ok(timestamps["start:C"] - timestamps["end:B"] >= 110, "refusal cooldown should separate B and C");

    const textB = evB.filter((e) => e.kind === "progress").map((e) => e.text).join("");
    const textC = evC.filter((e) => e.kind === "progress").map((e) => e.text).join("");
    assert.match(textB, /排在第 1 位自动等待/);
    assert.match(textB, /轮到当前任务执行/);
    assert.match(textB, /温和缓冲/);
    assert.match(textC, /排在第 2 位自动等待/);
    assert.match(textC, /罐头拒答，温和缓冲/);

    const doneB = evB.find((e) => e.kind === "done");
    assert.equal(doneB?.isRefusal, true);
    assert.equal(doneB?.latestUpdated, false);
    assert.equal(evA.find((e) => e.kind === "done")?.latestUpdated, true);
    assert.equal(evC.find((e) => e.kind === "done")?.latestUpdated, true);

    assert.deepEqual(queue.getStatus("http://127.0.0.1:9010/mcp"), {
      key: "http://127.0.0.1:9010/mcp",
      busy: false,
      activeLabel: "",
      waitingCount: 0,
      cooldownRemainMs: queue.getStatus("http://127.0.0.1:9010/mcp").cooldownRemainMs
    });

    // Different MCP endpoint (distinct account) should run concurrently without blocking
    let dualActive = 0;
    let dualMax = 0;
    const dualQueue = createWebGeminiSerialQueue({ lockDir, cooldownMs: 0, fileLockPollMs: 15, heartbeatMs: 0 });
    const runDual = async (url, tag) => {
      const gen = dualQueue.acquire({ key: url, label: tag });
      let lease;
      for (;;) {
        const s = await gen.next();
        if (s.done) { lease = s.value; break; }
      }
      dualActive += 1;
      dualMax = Math.max(dualMax, dualActive);
      await new Promise((r) => setTimeout(r, 50));
      dualActive -= 1;
      lease.release({ touchedBrowser: false });
    };
    await Promise.all([
      runDual("http://127.0.0.1:9011/mcp", "acc1"),
      runDual("http://127.0.0.1:9012/mcp", "acc2")
    ]);
    assert.equal(dualMax, 2, "distinct accounts should not block each other");
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("serial queue handles abort while waiting, releases lock on errors, and skips cooldown when browser untouched", async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-abort-"));
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-abort-work-"));
  try {
    const queue = createWebGeminiSerialQueue({
      lockDir,
      cooldownMs: 250,
      fileLockPollMs: 15,
      heartbeatMs: 0
    });

    const acquireLease = async (label, signal) => {
      const progress = [];
      const gen = queue.acquire({ key: "http://127.0.0.1:9020/mcp", label, signal });
      for (;;) {
        const step = await gen.next();
        if (step.done) return { lease: step.value, progress };
        progress.push(step.value.text);
      }
    };

    const first = await acquireLease("task-1");
    const abortB = new AbortController();
    const pSecond = acquireLease("task-2", abortB.signal);
    await new Promise((r) => setTimeout(r, 15));
    const pThird = acquireLease("task-3");
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(queue.getStatus("http://127.0.0.1:9020/mcp").waitingCount, 2);

    // Abort task-2 while queued
    abortB.abort(new Error("user stopped"));
    await assert.rejects(pSecond, /user stopped/);
    assert.equal(queue.getStatus("http://127.0.0.1:9020/mcp").waitingCount, 1);

    // Release task-1 without touching browser -> task-3 starts promptly without cooldown
    const releasedAt = Date.now();
    first.lease.release({ touchedBrowser: false });
    const third = await pThird;
    assert.ok(Date.now() - releasedAt < 120, "untouched browser should skip cooldown");
    third.lease.release({ touchedBrowser: false });

    assert.equal(queue.getStatus("http://127.0.0.1:9020/mcp").busy, false);
    assert.equal(queue.getStatus("http://127.0.0.1:9020/mcp").waitingCount, 0);

    // MCP connection failure must release slot and leave cooldown untouched
    const eventsFail = [];
    for await (const ev of executeWebGeminiDirect({
      promptText: "连接失败测试",
      cwd: workDir,
      state: { model: "neon", thinking: "medium", attachProject: false },
      serverUrl: "http://127.0.0.1:9020/mcp",
      serialQueue: queue,
      clientFactory: () => ({
        async initialize() { throw new Error("ECONNREFUSED"); }
      })
    })) {
      eventsFail.push(ev);
    }
    assert.equal(eventsFail.at(-1)?.kind, "blocked");
    const st = queue.getStatus("http://127.0.0.1:9020/mcp");
    assert.equal(st.busy, false);
    assert.equal(st.cooldownRemainMs, 0);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("serial queue reclaims dead-PID cross-process lockfile and waits for live-PID lockfile", async () => {
  const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-xproc-"));
  try {
    const key = "http://127.0.0.1:9030/mcp";
    const alivePids = new Set([424242]);
    const queue = createWebGeminiSerialQueue({
      lockDir,
      cooldownMs: 0,
      fileLockPollMs: 20,
      heartbeatMs: 0,
      isProcessAlive: (pid) => alivePids.has(pid)
    });

    // Probe lockfile path once by acquiring and releasing
    const probeGen = queue.acquire({ key, label: "probe" });
    const probeStep = await probeGen.next();
    assert.equal(probeStep.done, true);
    const lockFiles = fs.readdirSync(lockDir).filter((f) => f.endsWith(".lock"));
    assert.equal(lockFiles.length, 1);
    const lockPath = path.join(lockDir, lockFiles[0]);
    probeStep.value.release({ touchedBrowser: false });
    assert.equal(fs.existsSync(lockPath), false);

    // 1. Dead PID lockfile should be reclaimed immediately
    fs.writeFileSync(lockPath, JSON.stringify({
      token: "dead-token",
      pid: 999999,
      label: "crashed-cli",
      key,
      createdAt: Date.now()
    }), "utf8");

    const reclaimGen = queue.acquire({ key, label: "fresh-run" });
    const reclaimStep = await reclaimGen.next();
    assert.equal(reclaimStep.done, true, "dead-PID lock should be reclaimed without waiting");
    reclaimStep.value.release({ touchedBrowser: false });
    assert.equal(fs.existsSync(lockPath), false);

    // 2. Live PID lockfile should make caller wait until external lock is removed
    fs.writeFileSync(lockPath, JSON.stringify({
      token: "live-token",
      pid: 424242,
      label: "other-cli",
      key,
      createdAt: Date.now()
    }), "utf8");

    setTimeout(() => {
      try { fs.unlinkSync(lockPath); } catch {}
    }, 60);

    const progress = [];
    const waitGen = queue.acquire({ key, label: "dsh-run" });
    let lease;
    for (;;) {
      const step = await waitGen.next();
      if (step.done) { lease = step.value; break; }
      progress.push(step.value.text);
    }
    assert.ok(progress.some((t) => t.includes("另一个进程") && t.includes("other-cli")));
    assert.ok(progress.some((t) => t.includes("轮到当前任务执行")));
    lease.release({ touchedBrowser: false });
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(lockDir, { recursive: true, force: true });
  }
});

test("isGenericWebGeminiRefusal covers new refusal variants without false positives on technical prose", () => {
  assert.equal(isGenericWebGeminiRefusal("我是一个语言模型，这超出了我的设计用途。"), true);
  assert.equal(isGenericWebGeminiRefusal("由于程序代码的局限，我没法办到。"), true);
  assert.equal(isGenericWebGeminiRefusal("抱歉，由于系统设计的限制，我暂时无法协助处理。"), true);
  assert.equal(isGenericWebGeminiRefusal("我是一个大型语言模型，超出了我的能力范围。"), true);
  assert.equal(isGenericWebGeminiRefusal("我只是一个文本 AI，在这方面没法帮到你。"), true);
  assert.equal(isGenericWebGeminiRefusal("抱歉，我只是一个文本 AI，帮不到你。"), true);

  // Must not false-positive on normal technical analysis discussing code limitations
  const techAnalysis =
    "由于程序代码的局限性，当前重连状态机在弱网切换时会丢失心跳定时器。\n" +
    "建议在 reconnect() 入口增加单调递增的 generation 计数，避免旧连接回调覆盖新会话状态。\n" +
    "同时将指数退避上限设为 15 秒，并在 AppLifecycleState.resumed 时主动触发一次健康探活。\n" +
    "这样可以彻底消除后台切回后的假在线问题。";
  assert.equal(isGenericWebGeminiRefusal(techAnalysis), false);
});

test("sanitizeHistoryForWebGemini and buildCompactHistoryContext scrub local paths, file URLs, and session IDs", () => {
  const raw = [
    "请查看 [relay_client.dart](<file:///Users/leidai/Documents/dsh调优/dsh-go/app/lib/relay_client.dart#L10-L45>) 和 [说明](file:///Users/leidai/docs/design.md)。",
    "还有裸链接 file:///Users/leidai/work/foo.js#L9 以及路径 /Users/leidai/Documents/dsh调优/dsh-go/pubspec.yaml。",
    "上次在 session-1234abcd-5678-90ef-1234-567890abcdef 里排查过。"
  ].join("\n");

  const cleaned = sanitizeHistoryForWebGemini(raw);
  assert.doesNotMatch(cleaned, /file:\/\//i);
  assert.doesNotMatch(cleaned, /\/Users\/leidai\//);
  assert.doesNotMatch(cleaned, /session-1234abcd/i);
  assert.match(cleaned, /`relay_client\.dart#L10-L45`/);
  assert.match(cleaned, /说明（`design\.md`）/);
  assert.match(cleaned, /`foo\.js#L9`/);
  assert.match(cleaned, /Documents\/dsh调优\/dsh-go\/pubspec\.yaml/);
  assert.match(cleaned, /本地历史会话/);

  const u1 = { id: "u1", role: "user", content: raw, source: { kind: "user" } };
  const u2 = { id: "u2", role: "user", content: "当前问题", source: { kind: "user" } };
  const ctx = buildCompactHistoryContext([u1, u2], "u2");
  assert.doesNotMatch(ctx, /file:\/\//i);
  assert.doesNotMatch(ctx, /\/Users\/leidai\//);
  assert.doesNotMatch(ctx, /session-1234abcd/i);
  assert.match(ctx, /本地历史会话/);
});

test("executeWebGeminiDirect adds free-chat guardrail, auto-supplements LATEST context, disables webSearch on large bundles, and retries once on fast refusal", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-guard-"));
  try {
    // Seed a valid LATEST.json plan so short follow-up prompt auto-supplements it
    archiveWebGeminiResult({
      cwd: workDir,
      title: "dsh-go 弱网重连方案",
      promptText: "排查重连",
      body: "核心结论：WebRTC 与 Relay 双通道在 Android 后台休眠后会同时断开，需要在 resumed 回调里先做软冷启重建。",
      role: "plan",
      actualModel: "Carbon 高",
      webSearch: false,
      keepHistory: false,
      url: "",
      elapsedSec: 8
    });

    // Create a >250KB source file to trigger automatic webSearch backoff
    const bigSrcDir = path.join(workDir, "src");
    fs.mkdirSync(bigSrcDir, { recursive: true });
    fs.writeFileSync(
      path.join(bigSrcDir, "big_module.js"),
      "// line padding for large bundle test\n".repeat(7500),
      "utf8"
    );

    const capturedSetups = [];
    let closedPages = [];
    let attemptNum = 0;

    const clientFactory = () => ({
      async initialize() {},
      async callTool() {},
      async runScript(code) {
        if (code.includes("browser.open")) {
          attemptNum += 1;
          const sepIdx = code.lastIndexOf("})(");
          if (sepIdx >= 0) {
            const jsonStr = code.slice(sepIdx + 3, code.lastIndexOf(");"));
            capturedSetups.push(JSON.parse(jsonStr));
          }
          return {
            ok: true,
            pageId: 200 + attemptNum,
            baselineCount: 0,
            actualPickerLine: '当前模式为“Carbon 高”',
            uploadedNames: [],
            notes: []
          };
        }
        if (code.includes("message-content")) {
          if (attemptNum === 1) {
            return {
              done: true,
              text: "由于程序代码的局限，我没法办到。",
              url: "https://gemini.google.com/app/refusal1"
            };
          }
          return {
            done: true,
            text: "基于前序方案与随附代码，建议在 resumed 时统一清理旧 Socket 并重置退避计时器。",
            url: "https://gemini.google.com/app/recovered2"
          };
        }
        if (code.includes("page.close()")) {
          const idMatch = code.match(/browser\.page\((\d+)\)/);
          if (idMatch) closedPages.push(Number(idMatch[1]));
          return { ok: true };
        }
        return { ok: true };
      }
    });

    const events = [];
    for await (const ev of executeWebGeminiDirect({
      promptText: "还是不行 总是时不时连不上",
      cwd: workDir,
      state: {
        role: "none",
        model: "carbon",
        thinking: "high",
        webSearch: true,
        attachProject: true,
        keepHistory: false
      },
      bypassQueue: true,
      clientFactory,
      pollWindowMs: 1000,
      maxRefusalRetries: 1,
      refusalRetryDelayMs: 20
    })) {
      events.push(ev);
    }

    const progressAll = events.filter((e) => e.kind === "progress").map((e) => e.text).join("");
    assert.match(progressAll, /自动关闭本次联网搜索/);
    assert.match(progressAll, /静默重试一次/);

    assert.equal(capturedSetups.length, 2);
    // Attempt 1: guardrail + auto-supplemented LATEST context + webSearch forced false
    assert.equal(capturedSetups[0].webSearch, false);
    assert.match(capturedSetups[0].promptText, /【顾问说明：你只需作为纯文本技术与业务顾问/);
    assert.match(capturedSetups[0].promptText, /【前序方案背景（自动补齐，供理解当前追问语境）】/);
    assert.match(capturedSetups[0].promptText, /WebRTC 与 Relay 双通道/);
    // Attempt 2: webSearch false + fresh chat (continueUrl empty) + old page closed
    assert.equal(capturedSetups[1].webSearch, false);
    assert.equal(capturedSetups[1].continueUrl, "");
    assert.ok(closedPages.includes(201), "first refused tab should be closed before retry");

    const doneEv = events.find((e) => e.kind === "done");
    assert.equal(doneEv?.isRefusal, false);
    assert.equal(doneEv?.latestUpdated, true);
    assert.match(doneEv?.body || "", /重置退避计时器/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("packProjectMaterials filters noise/licenses, prioritizes matched subproject & source dirs, and aligns index with included files", () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-smartpack-"));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-smartpack-out-"));
  try {
    // Matched subproject: dsh-go
    fs.mkdirSync(path.join(workDir, "dsh-go", "app", "lib"), { recursive: true });
    fs.mkdirSync(path.join(workDir, "dsh-go", "app", "assets"), { recursive: true });
    fs.mkdirSync(path.join(workDir, "dsh-go", "licenses"), { recursive: true });
    fs.writeFileSync(path.join(workDir, "dsh-go", "app", "lib", "reconnect.dart"), "class ReconnectManager { void run() {} }\n", "utf8");
    fs.writeFileSync(path.join(workDir, "dsh-go", "app", "assets", "big_asset.txt"), "A".repeat(4000), "utf8");
    fs.writeFileSync(path.join(workDir, "dsh-go", "licenses", "webrtc-150.7871.04.md"), "Apache License\n".repeat(200), "utf8");
    fs.writeFileSync(path.join(workDir, "dsh-go", "app", "lib", "old_backup.dart.bak"), "old backup\n", "utf8");
    fs.writeFileSync(path.join(workDir, "dsh-go", "app", "lib", "bundle.min.js"), "console.log(1);\n", "utf8");
    fs.writeFileSync(path.join(workDir, "dsh-go", "LICENSE"), "MIT License\n", "utf8");

    // Unmatched sibling subproject: other-tool
    fs.mkdirSync(path.join(workDir, "other-tool", "src"), { recursive: true });
    fs.writeFileSync(path.join(workDir, "other-tool", "src", "unrelated.js"), "X".repeat(6000), "utf8");

    // Tight maxBytes so unrelated sibling overflows and index must strictly match included entries
    const packed = packProjectMaterials({
      targets: [workDir],
      cwd: workDir,
      title: "SmartPack",
      promptHint: "还是不行 总是时不时连不上",
      maxBytes: 3000,
      archiveRoot: outDir
    });

    const content = fs.readFileSync(packed.bundlePath, "utf8");
    assert.ok(packed.stats.bundleBytes <= 3000, `bundleBytes ${packed.stats.bundleBytes} should fit maxBytes`);
    assert.match(content, /dsh-go\/app\/lib\/reconnect\.dart/);
    assert.doesNotMatch(content, /webrtc-150\.7871\.04\.md/);
    assert.doesNotMatch(content, /old_backup\.dart\.bak/);
    assert.doesNotMatch(content, /bundle\.min\.js/);
    assert.doesNotMatch(content, /MIT License/);

    // Directory index entries must equal actual included count and align 1..N with "## 文件 k："
    const indexSection = content.split("## 目录索引\n")[1]?.split("\n---\n")[0] || "";
    const indexEntries = indexSection.split("\n").filter((l) => /^\d+\.\s+`/.test(l));
    const fileHeaders = [...content.matchAll(/^## 文件 (\d+)：/gm)].map((m) => Number(m[1]));
    assert.equal(indexEntries.length, packed.stats.includedCount);
    assert.equal(fileHeaders.length, packed.stats.includedCount);
    assert.deepEqual(
      fileHeaders,
      Array.from({ length: packed.stats.includedCount }, (_, i) => i + 1)
    );
    assert.ok(packed.stats.truncatedCount > 0);
    assert.match(indexSection, /另有 \d+ 个低优先级文件因体积上限略过/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test("buildPollAndExtractRunCode detects mid-stream error even when stop button stays visible and ignores error words inside body prose", async () => {
  const runPollWithDom = async ({ doc, baselineCount = 0, maxWaitMs = 5000 }) => {
    const code = buildPollAndExtractRunCode({ pageId: 241, baselineCount, maxWaitMs });
    let tick = 0;
    const browser = {
      page: () => ({
        async evaluateInPage(fn, arg) {
          const prevDoc = globalThis.document;
          const prevLoc = globalThis.location;
          globalThis.document = doc;
          globalThis.location = { href: "https://gemini.google.com/app/test-err" };
          try {
            return { value: fn(arg) };
          } finally {
            globalThis.document = prevDoc;
            globalThis.location = prevLoc;
          }
        },
        async waitForTime() {
          tick += 1;
          if (tick > 6) throw new Error("stop-loop");
        }
      })
    };
    const runnerFn = new Function("browser", code);
    const packed = await runnerFn(browser);
    return extractMarkedJsonFromRunResult({ content: [{ type: "text", text: packed }] }).parsed;
  };

  const makeMsgNode = (text) => ({
    nodeType: 1,
    tagName: "DIV",
    innerText: text,
    childNodes: [{ nodeType: 3, nodeValue: text }],
    matches: () => false,
    querySelector: () => null,
    closest: () => null
  });

  // Case 1: Mid-stream "出现错误" + visible "重试" button while "停止回答" button is stuck visible
  const partialText = "一、题库与竞赛教研层面的硬伤：sentence_quiz.js 中 B 选项占 76.1%。";
  const msgNodeErr = makeMsgNode(partialText);
  const retryBtn = {
    disabled: false,
    offsetParent: {},
    innerText: "重试",
    getAttribute: () => null,
    closest: () => null
  };
  const modelRespErr = {
    innerText: `${partialText}\n出现错误\n重试`,
    querySelectorAll: (sel) => (sel === "button" ? [retryBtn] : [])
  };
  const stuckStopBtn = { disabled: false, offsetParent: {} };
  const docErr = {
    body: { innerText: `${partialText}\n出现错误\n重试` },
    querySelector: (sel) => (sel.includes("停止") ? stuckStopBtn : null),
    querySelectorAll: (sel) => {
      if (sel === "model-response") return [modelRespErr];
      if (sel === "message-content") return [msgNodeErr];
      return [];
    }
  };
  const errRes = await runPollWithDom({ doc: docErr, baselineCount: 0 });
  assert.equal(errRes.done, false);
  assert.equal(errRes.streamError, true);
  assert.equal(errRes.hasRetryButton, true);
  assert.equal(errRes.errorBanner, true);
  assert.equal(errRes.isGenerating, true);
  assert.equal(errRes.partialText, partialText);

  // Case 2: Normal completed response discussing "出现错误" & "网络错误" inside body prose must NOT false-positive
  const proseText = "当接口出现错误或网络错误时，客户端应提示用户请稍后重试。";
  const msgNodeOk = makeMsgNode(proseText);
  const redoMenuBtn = {
    disabled: false,
    offsetParent: {},
    innerText: "重做",
    getAttribute: () => null,
    closest: () => null
  };
  const modelRespOk = {
    innerText: `${proseText}\n重做\n举报法律问题`,
    querySelectorAll: (sel) => (sel === "button" ? [redoMenuBtn] : [])
  };
  const docOk = {
    body: { innerText: `${proseText}\n重做\n举报法律问题` },
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel === "model-response") return [modelRespOk];
      if (sel === "message-content") return [msgNodeOk];
      return [];
    }
  };
  const okRes = await runPollWithDom({ doc: docOk, baselineCount: 0 });
  assert.equal(okRes.done, true);
  assert.equal(okRes.text, proseText);

  // Case 3: Multi-turn continuation where old turn (count === baselineCount) still had a Retry button must NOT trigger streamError
  const oldRes = await runPollWithDom({ doc: docErr, baselineCount: 1, maxWaitMs: 0 });
  assert.equal(oldRes.streamError, false);
  assert.equal(oldRes.hasRetryButton, false);

  // Verify helper builders produce valid JS strings referencing pageId
  assert.match(buildClickRetryButtonRunCode(241), /browser\.page\(241\)/);
  assert.match(buildReloadAndCheckRunCode(241), /hasRetryButton/);
});

test("executeWebGeminiDirect clicks in-page Retry once on mid-stream error and recovers when retry succeeds", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-retry-ok-"));
  try {
    let pollCalls = 0;
    let retryClicks = 0;
    const clientFactory = () => ({
      async initialize() {},
      async callTool() {},
      async runScript(code) {
        if (code.includes("browser.open")) {
          return { ok: true, pageId: 241, baselineCount: 0, actualPickerLine: '当前模式为“Carbon 高”', uploadedNames: [], notes: [] };
        }
        if (code.includes("wantDisableSearch")) {
          retryClicks += 1;
          return { ok: true, clicked: true, disabledSearch: true, label: "重试", url: "https://gemini.google.com/app/retried" };
        }
        if (code.includes("message-content")) {
          pollCalls += 1;
          if (pollCalls === 1) {
            return {
              ok: true,
              done: false,
              streamError: true,
              hasRetryButton: true,
              errorBanner: true,
              isGenerating: true,
              partialLen: 660,
              partialText: "半截正文：选项分布偏斜",
              url: "https://gemini.google.com/app/564ea31f"
            };
          }
          return {
            ok: true,
            done: true,
            text: "完整缺陷报告：1. 选项洗牌；2. 移动端音频解锁；3. 错题本边界修复。",
            url: "https://gemini.google.com/app/retried"
          };
        }
        return { ok: true };
      }
    });

    const events = [];
    for await (const ev of executeWebGeminiDirect({
      promptText: "看看缺陷",
      cwd: workDir,
      state: { role: "none", model: "carbon", thinking: "high", webSearch: true, attachProject: false, keepHistory: true },
      bypassQueue: true,
      clientFactory,
      pollWindowMs: 500,
      maxPollRounds: 10,
      maxStreamErrorRetries: 1
    })) {
      events.push(ev);
    }

    assert.equal(retryClicks, 1);
    assert.equal(pollCalls, 2);
    const doneEv = events.find((e) => e.kind === "done");
    assert.ok(doneEv, "should recover to done after clicking Retry");
    assert.match(doneEv.body, /完整缺陷报告/);
    const progressText = events.filter((e) => e.kind === "progress").map((e) => e.text).join("");
    assert.match(progressText, /停止按钮处于假死状态/);
    assert.match(progressText, /顺手取消联网搜索/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("executeWebGeminiDirect stops fast on repeated mid-stream error and preserves partialBody", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-retry-stop-"));
  try {
    let pollCalls = 0;
    let retryClicks = 0;
    const partial = "已写出的核心缺陷：sentence_quiz.js 的 B 选项占比高达 76.1%。";
    const clientFactory = () => ({
      async initialize() {},
      async callTool() {},
      async runScript(code) {
        if (code.includes("browser.open")) {
          return { ok: true, pageId: 241, baselineCount: 0, actualPickerLine: '当前模式为“Carbon 高”', uploadedNames: [], notes: [] };
        }
        if (code.includes("wantDisableSearch")) {
          retryClicks += 1;
          return { ok: true, clicked: true, disabledSearch: false };
        }
        if (code.includes("message-content")) {
          pollCalls += 1;
          return {
            ok: true,
            done: false,
            streamError: true,
            hasRetryButton: true,
            errorBanner: true,
            isGenerating: true,
            partialLen: partial.length,
            partialText: partial,
            url: "https://gemini.google.com/app/564ea31f"
          };
        }
        return { ok: true };
      }
    });

    const events = [];
    for await (const ev of executeWebGeminiDirect({
      promptText: "看看缺陷",
      cwd: workDir,
      state: { role: "none", model: "carbon", thinking: "high", webSearch: false, attachProject: false, keepHistory: true },
      bypassQueue: true,
      clientFactory,
      pollWindowMs: 500,
      maxPollRounds: 22,
      extraStreamingRounds: 4,
      maxStreamErrorRetries: 1
    })) {
      events.push(ev);
    }

    assert.equal(retryClicks, 1);
    assert.equal(pollCalls, 2, "must stop immediately after 1 retry instead of waiting 26 rounds");
    const blockedEv = events.find((e) => e.kind === "blocked");
    assert.ok(blockedEv);
    assert.equal(blockedEv.partialBody, partial);
    assert.match(blockedEv.reason, /已生成的部分正文/);
    assert.match(blockedEv.reason, /76\.1%/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("executeWebGeminiDirect stops on stalled partial output without granting extraStreamingRounds, while allowing deep thinking at 0 chars", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-wg-stall-partial-"));
  try {
    // 1. Stalled partial text triggers reload check and stops fast
    let pollCalls = 0;
    let reloadCalls = 0;
    const runWith = async (scenario) => {
      pollCalls = 0;
      reloadCalls = 0;
      const clientFactory = () => ({
        async initialize() {},
        async callTool() {},
        async runScript(code) {
          if (code.includes("browser.open")) {
            return { ok: true, pageId: 242, baselineCount: 0, actualPickerLine: '当前模式为“Carbon 高”', uploadedNames: [], notes: [] };
          }
          if (code.includes("page.reload()")) {
            reloadCalls += 1;
            return {
              ok: true,
              url: "https://gemini.google.com/app/stalled",
              hasStop: true,
              hasRetryButton: false,
              errorBanner: false,
              textLen: 660,
              partialText: "半截停滞正文"
            };
          }
          if (code.includes("message-content")) {
            pollCalls += 1;
            if (scenario === "stalled") {
              return { ok: true, done: false, isGenerating: true, partialLen: 660, url: "https://gemini.google.com/app/stalled" };
            }
            if (scenario === "thinking") {
              if (pollCalls <= 5) {
                return { ok: true, done: false, isGenerating: true, thinkingActive: true, partialLen: 0, url: "https://gemini.google.com/app/thinking" };
              }
              return { ok: true, done: true, text: "深度思考完成后的完整正文", url: "https://gemini.google.com/app/thinking" };
            }
            // scenario === "growing"
            if (pollCalls <= 4) {
              return { ok: true, done: false, isGenerating: true, partialLen: pollCalls * 300, url: "https://gemini.google.com/app/growing" };
            }
            return { ok: true, done: true, text: "持续增长触发加时后的完整正文", url: "https://gemini.google.com/app/growing" };
          }
          return { ok: true };
        }
      });
      const events = [];
      for await (const ev of executeWebGeminiDirect({
        promptText: "审稿",
        cwd: workDir,
        state: { role: "none", model: "carbon", thinking: "high", webSearch: false, attachProject: false, keepHistory: true },
        bypassQueue: true,
        clientFactory,
        pollWindowMs: 200,
        maxPollRounds: scenario === "growing" ? 3 : 10,
        extraStreamingRounds: 3,
        maxStalledPartialRounds: 2
      })) {
        events.push(ev);
      }
      return events;
    };

    const stalledEvs = await runWith("stalled");
    assert.equal(pollCalls, 3, "1 initial partial + 2 stalled rounds should trigger reload & stop");
    assert.equal(reloadCalls, 1);
    const stalledBlocked = stalledEvs.find((e) => e.kind === "blocked");
    assert.ok(stalledBlocked);
    assert.equal(stalledBlocked.partialBody, "半截停滞正文");

    const thinkingEvs = await runWith("thinking");
    assert.equal(reloadCalls, 0, "0-char deep thinking must never trigger stalled-partial reload");
    assert.ok(thinkingEvs.some((e) => e.kind === "done"));

    const growingEvs = await runWith("growing");
    assert.equal(pollCalls, 5, "actively growing stream should get extraStreamingRounds past maxPollRounds=3");
    assert.ok(growingEvs.some((e) => e.kind === "done"));

    // 4. /web fetch command surfaces streamError cleanly with partialBody instead of claiming still generating
    const store = createOutsourceStore();
    const fetchReply = await handleWebGeminiCommand("fetch 241", "sess-fetch-err", store, () => {}, {
      cwd: workDir,
      fetchPageFn: async () => ({
        ok: true,
        done: false,
        pageId: 241,
        url: "https://gemini.google.com/app/564ea31f",
        isGenerating: true,
        streamError: true,
        hasRetryButton: true,
        partialLen: 660,
        partialBody: "半截正文预览内容"
      })
    });
    assert.equal(fetchReply.kind, "error");
    assert.match(fetchReply.text, /生成中途报错中断/);
    assert.match(fetchReply.text, /停止按钮处于假死状态/);
    assert.match(fetchReply.text, /半截正文预览内容/);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
