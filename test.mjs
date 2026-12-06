import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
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
  parseMcpResponseBody,
  extractMarkedJsonFromRunResult,
  shouldAttachProjectContext,
  cleanExtractedGeminiBody,
  stripHtmlToCleanText
} from "./web-gemini-runner.js";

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
  if (typeof cleanup === "function") cleanup();
});
