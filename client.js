window.__ModuleLoader__.load({
  id: "dsh-go-effort",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const name = "dsh-go-effort";
    const inject = ["slots"];

    const API_PATH = "/api/dsh-go-effort/outsource";
    const EFFORT_API_PATH = "/api/dsh-go-effort/effort-mode";
    const STYLE_ID = "dsh-go-effort-outsource-style";
    const SYNC_EVENT = "dsh-go-effort:outsource-updated";
    const EFFORT_SYNC_EVENT = "dsh-go-effort:effort-updated";

    const FALLBACK_ROLES = [
      { id: "none", label: "自由", desc: "原样直聊" },
      { id: "plan", label: "规划", desc: "架构方案" },
      { id: "review", label: "复核", desc: "挑刺审稿" },
      { id: "research", label: "调研", desc: "联网查证" },
    ];

    const ROLE_PRESET_PATCHES = {
      none: { enabled: true, role: "none" },
      plan: { enabled: true, role: "plan", model: "carbon", thinking: "high", webSearch: false, attachProject: true, onceOnly: true },
      review: { enabled: true, role: "review", model: "carbon", thinking: "high", webSearch: false, attachProject: true, onceOnly: true },
      research: { enabled: true, role: "research", model: "neon", thinking: "medium", webSearch: true, attachProject: false, onceOnly: true },
    };

    const TRANSPORT_OPTS = [
      { id: "auto", label: "自动优先桌面" },
      { id: "desktop", label: "仅桌面端" },
      { id: "web", label: "仅网页版" },
    ];

    const FALLBACK_MODELS = [
      { id: "carbon", name: "4 Carbon", shortName: "Carbon", desc: "代码与复杂工作" },
      { id: "neon", name: "4 Neon", shortName: "Neon", desc: "更深入的分析" },
      { id: "hydrogen", name: "4 Hydrogen", shortName: "Hydrogen", desc: "高速日常处理" },
      { id: "auto", name: "自动", shortName: "自动", desc: "按需求自动匹配" },
    ];

    const FALLBACK_THINKING = [
      { id: "low", label: "低" },
      { id: "medium", label: "中" },
      { id: "high", label: "高" },
    ];

    const CSS = `
.dge-pill-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 26px;
  max-width: 116px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid rgba(127, 127, 127, 0.20);
  background: transparent;
  color: var(--dsw-alias-text-secondary, var(--text-secondary, #52525b));
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: none;
  flex-shrink: 1;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.dge-pill-btn:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.12));
  color: var(--dsw-alias-text-primary, var(--text-primary, #18181b));
}
.dge-pill-btn.is-web-active {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.36);
  color: #059669;
  font-weight: 600;
}
.dge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: #9ca3af;
}
.dge-dot.is-online {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.18);
}
.dge-popover {
  position: fixed;
  z-index: 2147483640;
  width: 332px;
  border-radius: 14px;
  background: var(--dsw-alias-bg-elevated, var(--bg-elevated, #ffffff));
  color: var(--dsw-alias-text-primary, var(--text-primary, #18181b));
  border: 1px solid var(--dsw-alias-border-l2, rgba(127, 127, 127, 0.22));
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.16), 0 2px 8px rgba(0, 0, 0, 0.08);
  padding: 11px;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
  user-select: none;
  box-sizing: border-box;
}
.dge-role-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 5px;
  margin-bottom: 10px;
}
.dge-role-btn {
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  border-radius: 8px;
  padding: 5px 4px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  text-align: center;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dge-role-btn:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.08));
}
.dge-role-btn.is-selected {
  background: rgba(16, 185, 129, 0.12);
  border-color: rgba(16, 185, 129, 0.45);
  color: #059669;
  font-weight: 600;
}
.dge-trans-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
  padding: 3px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.09));
  margin-bottom: 10px;
}
.dge-conn-chips {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.dge-conn-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.dge-latest-card {
  margin-top: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.08));
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--dsw-alias-text-secondary, inherit);
}
.dge-latest-title {
  font-weight: 600;
  color: var(--dsw-alias-text-primary, inherit);
  margin-bottom: 2px;
}
.dge-seg {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: 10px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.10));
  margin-bottom: 10px;
}
.dge-seg-btn {
  border: 0;
  border-radius: 8px;
  padding: 6px 8px;
  background: transparent;
  color: var(--dsw-alias-text-secondary, rgba(113, 113, 122, 0.95));
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, box-shadow 0.12s ease;
}
.dge-seg-btn.is-active {
  background: var(--dsw-alias-bg-elevated, #ffffff);
  color: var(--dsw-alias-text-primary, #18181b);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.10);
}
.dge-seg-btn.is-active.is-web {
  color: #059669;
}
.dge-conn-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
  padding: 6px 10px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.08));
  font-size: 12px;
  color: var(--dsw-alias-text-secondary, rgba(113, 113, 122, 0.95));
}
.dge-conn-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.dge-refresh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0;
  opacity: 0.78;
}
.dge-refresh-btn:hover {
  background: rgba(127, 127, 127, 0.14);
  opacity: 1;
}
.dge-refresh-btn.is-spinning svg {
  animation: dge-spin 0.8s linear infinite;
}
@keyframes dge-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.dge-sec-label {
  font-size: 11.5px;
  font-weight: 600;
  opacity: 0.65;
  margin: 0 2px 6px;
}
.dge-model-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-bottom: 10px;
}
.dge-model-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.18));
  background: transparent;
  color: inherit;
  cursor: pointer;
  text-align: left;
  font: inherit;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dge-model-card:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.08));
}
.dge-model-card.is-selected {
  background: rgba(16, 185, 129, 0.10);
  border-color: rgba(16, 185, 129, 0.45);
  color: #059669;
}
.dge-model-name {
  font-size: 12.5px;
  font-weight: 600;
}
.dge-model-desc {
  font-size: 11px;
  opacity: 0.72;
}
.dge-think-row {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
  padding: 3px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-secondary, rgba(127, 127, 127, 0.09));
  margin-bottom: 10px;
}
.dge-think-btn {
  border: 0;
  border-radius: 7px;
  padding: 6px 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.dge-think-btn.is-selected {
  background: var(--dsw-alias-bg-elevated, #ffffff);
  color: #059669;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.10);
}
.dge-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));
  font-size: 12px;
  color: var(--dsw-alias-text-secondary, inherit);
}
.dge-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  user-select: none;
}
.dge-check input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: #059669;
  cursor: pointer;
}
.dge-agy-note {
  padding: 8px 4px 2px;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.78;
}
.dge-web-tip {
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px dashed var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));
  font-size: 11px;
  line-height: 1.45;
  color: var(--dsw-alias-text-secondary, inherit);
  opacity: 0.78;
}
.dge-model-opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  border: 0;
  border-top: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));
  margin-top: 4px;
  padding: 8px 10px 6px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  text-align: left;
}
.dge-model-opt:hover {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.10));
}
.dge-model-opt-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-weight: 500;
}
.dge-model-opt-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  opacity: 0.85;
}
`;

    function ensureStyle() {
      if (typeof document === "undefined") return;
      if (document.getElementById(STYLE_ID)) return;
      const el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = CSS;
      (document.head || document.documentElement).appendChild(el);
    }

    function resolveReact() {
      try { return require("react"); } catch { return null; }
    }

    function resolveReactDom() {
      try { return require("react-dom"); } catch { return null; }
    }

    let latestSessionId = "";

    function detectSessionId(props) {
      const fromProps = props?.sessionId || props?.session?.id || props?.scope?.sessionId || "";
      if (typeof fromProps === "string" && fromProps.trim()) {
        latestSessionId = fromProps.trim();
        return latestSessionId;
      }
      if (typeof window !== "undefined") {
        try {
          const href = `${window.location.pathname || ""} ${window.location.search || ""} ${window.location.hash || ""}`;
          const m = href.match(/session-[0-9a-f]{8}-[0-9a-f-]{12,}/i) || href.match(/session-[a-z0-9_-]{8,}/i);
          if (m && m[0]) {
            latestSessionId = m[0];
            return latestSessionId;
          }
          const q = new URLSearchParams(window.location.search || "").get("sessionId");
          if (q && q.trim()) {
            latestSessionId = q.trim();
            return latestSessionId;
          }
        } catch {}
      }
      return latestSessionId;
    }

    async function fetchOutsourceState(sessionId, refresh = false) {
      const params = new URLSearchParams();
      if (sessionId) params.set("sessionId", sessionId);
      if (refresh) params.set("refresh", "1");
      const res = await fetch(`${API_PATH}?${params.toString()}`, { credentials: "same-origin", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    }

    async function postOutsourceUpdate(sessionId, patch) {
      const res = await fetch(API_PATH, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId: sessionId || "", ...patch }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      try {
        window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: { sessionId: sessionId || "", data } }));
      } catch {}
      return data;
    }

    function renderSparkleIcon(h, size = 13) {
      return h(
        "svg",
        {
          width: size,
          height: size,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 1.9,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", {
          d: "M12 3l1.9 5.6a2 2 0 0 0 1.3 1.3L21 12l-5.8 2.1a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.6a2 2 0 0 0-1.3-1.3L3 12l5.8-2.1a2 2 0 0 0 1.3-1.3L12 3z",
        }),
      );
    }

    function renderRefreshIcon(h) {
      return h(
        "svg",
        {
          width: 13,
          height: 13,
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          strokeWidth: 2,
          strokeLinecap: "round",
          strokeLinejoin: "round",
          "aria-hidden": "true",
        },
        h("path", { d: "M21 12a9 9 0 1 1-2.64-6.36" }),
        h("polyline", { points: "21 3 21 9 15 9" }),
      );
    }

    function formatShortPillText(st, models, thinkingLevels, roles) {
      if (!st?.enabled) return "网页池";
      const m = (models || FALLBACK_MODELS).find((x) => x.id === st.model) || FALLBACK_MODELS[1];
      const t = (thinkingLevels || FALLBACK_THINKING).find((x) => x.id === st.thinking) || FALLBACK_THINKING[1];
      const r = (roles || FALLBACK_ROLES).find((x) => x.id === st.role);
      const head = r && r.id !== "none" ? `网页·${r.label}` : "网页";
      const parts = [head, m.shortName || m.name];
      if (m.id !== "auto") parts.push(t.label);
      if (st.transport === "desktop") parts.push("桌面");
      else if (st.transport === "web") parts.push("网页");
      if (st.webSearch) parts.push("联网");
      if (st.attachProject) parts.push("项目");
      if (st.continueChat) parts.push("续聊");
      return parts.join("·");
    }

    function createOutsourceComponents() {
      const React = resolveReact();
      if (!React || typeof React.createElement !== "function") return null;
      const ReactDOM = resolveReactDom();
      const createPortal = typeof ReactDOM?.createPortal === "function" ? ReactDOM.createPortal : null;
      const { useState, useEffect, useRef, useCallback } = React;
      const h = React.createElement;

      function useOutsourceController(sessionId) {
        const [data, setData] = useState({
          state: { enabled: false, model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false },
          models: FALLBACK_MODELS,
          thinkingLevels: FALLBACK_THINKING,
          browser: { connected: false },
        });
        const [loading, setLoading] = useState(false);

        const refresh = useCallback(
          async (forceProbe = false) => {
            setLoading(true);
            try {
              const next = await fetchOutsourceState(sessionId, forceProbe);
              if (next && next.ok) setData(next);
            } catch {}
            finally {
              setLoading(false);
            }
          },
          [sessionId],
        );

        useEffect(() => {
          refresh(false);
          const onSync = (ev) => {
            const detail = ev?.detail;
            if (!detail?.data?.ok) return;
            if (!detail.sessionId || !sessionId || detail.sessionId === sessionId) {
              setData(detail.data);
            }
          };
          const onFocus = () => refresh(false);
          window.addEventListener(SYNC_EVENT, onSync);
          window.addEventListener("focus", onFocus);
          const timer = setInterval(() => refresh(false), 15000);
          return () => {
            window.removeEventListener(SYNC_EVENT, onSync);
            window.removeEventListener("focus", onFocus);
            clearInterval(timer);
          };
        }, [sessionId, refresh]);

        const mutate = useCallback(
          async (patch) => {
            setLoading(true);
            try {
              const next = await postOutsourceUpdate(sessionId, patch);
              if (next && next.ok) setData(next);
              return next;
            } catch {
              return null;
            } finally {
              setLoading(false);
            }
          },
          [sessionId],
        );

        return { data, loading, refresh, mutate };
      }

      function computePopoverPosition(anchorEl) {
        const width = 332;
        const estHeight = 460;
        const margin = 10;
        const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
        const vh = typeof window !== "undefined" ? window.innerHeight : 800;
        if (!anchorEl || typeof anchorEl.getBoundingClientRect !== "function") {
          return { left: Math.max(margin, vw - width - 24), bottom: 68 };
        }
        const rect = anchorEl.getBoundingClientRect();
        let left = rect.right - width;
        if (left < margin) left = Math.max(margin, rect.left);
        if (left + width > vw - margin) left = Math.max(margin, vw - width - margin);
        if (rect.top >= estHeight + 12 || rect.top >= vh - rect.bottom) {
          return { left: Math.round(left), bottom: Math.round(vh - rect.top + 8) };
        }
        return { left: Math.round(left), top: Math.round(rect.bottom + 8) };
      }

      function DualPoolPopover({ open, anchorRef, data, loading, onClose, onRefresh, onMutate }) {
        const popRef = useRef(null);
        const [pos, setPos] = useState(() => computePopoverPosition(anchorRef?.current));

        useEffect(() => {
          if (!open) return;
          setPos(computePopoverPosition(anchorRef?.current));
          const reposition = () => setPos(computePopoverPosition(anchorRef?.current));
          const onPointerDown = (e) => {
            if (popRef.current && popRef.current.contains(e.target)) return;
            if (anchorRef?.current && anchorRef.current.contains(e.target)) return;
            onClose();
          };
          const onKeyDown = (e) => {
            if (e.key === "Escape") onClose();
          };
          window.addEventListener("resize", reposition);
          window.addEventListener("scroll", reposition, true);
          document.addEventListener("pointerdown", onPointerDown, true);
          document.addEventListener("keydown", onKeyDown, true);
          return () => {
            window.removeEventListener("resize", reposition);
            window.removeEventListener("scroll", reposition, true);
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown, true);
          };
        }, [open, anchorRef, onClose]);

        if (!open) return null;

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false, transport: "" };
        const roles = Array.isArray(data?.roles) && data.roles.length ? data.roles : FALLBACK_ROLES;
        const models = Array.isArray(data?.models) && data.models.length ? data.models : FALLBACK_MODELS;
        const thinkingLevels = Array.isArray(data?.thinkingLevels) && data.thinkingLevels.length ? data.thinkingLevels : FALLBACK_THINKING;
        const webConnected = Boolean(data?.browser?.connected);
        const desktopAvailable = Boolean(data?.desktop?.available);
        const activeTransport = st.transport || "auto";
        const latestRec = data?.latest?.latest || null;
        const pendingPage = data?.pendingPage || null;
        const queueBusy = Boolean(data?.queue?.busy);

        const content = h(
          "div",
          {
            ref: popRef,
            className: "dge-popover",
            role: "dialog",
            "aria-label": "双池切换：反重力模型池与 Gemini 免费池",
            style: pos,
            onClick: (e) => e.stopPropagation(),
          },
          h(
            "div",
            { className: "dge-seg" },
            h(
              "button",
              {
                type: "button",
                className: `dge-seg-btn${!st.enabled ? " is-active" : ""}`,
                onClick: async () => {
                  await onMutate({ enabled: false });
                  onClose();
                },
              },
              "反重力池",
            ),
            h(
              "button",
              {
                type: "button",
                className: `dge-seg-btn is-web${st.enabled ? " is-active" : ""}`,
                onClick: () => onMutate({ enabled: true }),
              },
              "Gemini 免费池",
            ),
          ),
          !st.enabled
            ? h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dge-agy-note" },
                  "当前使用本地反重力模型（可直接改文件、跑命令）。想省额度做深度规划、审稿或调研时，切到右侧「Gemini 免费池」即可直通。",
                ),
                latestRec
                  ? h(
                      "div",
                      { className: "dge-latest-card" },
                      h("div", { className: "dge-latest-title" }, `最近成果：${latestRec.actualLabel || "双子星"} · ${latestRec.charCount || 0} 字`),
                      h("div", null, "新开线程直接说「按刚才网页聊的做」即可自动读回接力。"),
                    )
                  : null,
              )
            : h(
                React.Fragment,
                null,
                h(
                  "div",
                  { className: "dge-conn-bar" },
                  h(
                    "span",
                    { className: "dge-conn-chips" },
                    h(
                      "span",
                      { className: "dge-conn-chip", title: data?.desktop?.reason || "macOS 官方 Gemini.app" },
                      h("span", { className: `dge-dot${desktopAvailable ? " is-online" : ""}` }),
                      h("span", null, desktopAvailable ? "桌面端在线" : "桌面端未开"),
                    ),
                    h(
                      "span",
                      { className: "dge-conn-chip", title: "BrowserOS neo 专属浏览器" },
                      h("span", { className: `dge-dot${webConnected ? " is-online" : ""}` }),
                      h("span", null, webConnected ? "网页版在线" : "网页版离线"),
                    ),
                  ),
                  h(
                    "button",
                    {
                      type: "button",
                      className: `dge-refresh-btn${loading ? " is-spinning" : ""}`,
                      title: "重新检测双通道在线状态",
                      onClick: () => onRefresh(true),
                    },
                    renderRefreshIcon(h),
                  ),
                ),
                h("div", { className: "dge-sec-label" }, "工作流预设（一键配齐模型与护栏）"),
                h(
                  "div",
                  { className: "dge-role-row" },
                  roles.map((r) =>
                    h(
                      "button",
                      {
                        key: r.id,
                        type: "button",
                        className: `dge-role-btn${(st.role || "none") === r.id ? " is-selected" : ""}`,
                        title: r.desc || r.name || r.label,
                        onClick: () => onMutate(ROLE_PRESET_PATCHES[r.id] || { enabled: true, role: r.id }),
                      },
                      r.label,
                    ),
                  ),
                ),
                h("div", { className: "dge-sec-label" }, "模型与思考强度"),
                h(
                  "div",
                  { className: "dge-model-grid" },
                  models.map((m) =>
                    h(
                      "button",
                      {
                        key: m.id,
                        type: "button",
                        className: `dge-model-card${st.model === m.id ? " is-selected" : ""}`,
                        onClick: () => onMutate({ enabled: true, model: m.id }),
                      },
                      h("span", { className: "dge-model-name" }, m.name),
                      h("span", { className: "dge-model-desc" }, m.desc || ""),
                    ),
                  ),
                ),
                st.model !== "auto"
                  ? h(
                      "div",
                      { className: "dge-think-row" },
                      thinkingLevels.map((t) =>
                        h(
                          "button",
                          {
                            key: t.id,
                            type: "button",
                            className: `dge-think-btn${st.thinking === t.id ? " is-selected" : ""}`,
                            onClick: () => onMutate({ enabled: true, thinking: t.id }),
                          },
                          `思考 ${t.label}`,
                        ),
                      ),
                    )
                  : null,
                h("div", { className: "dge-sec-label" }, "执行通道"),
                h(
                  "div",
                  { className: "dge-trans-row" },
                  TRANSPORT_OPTS.map((tr) =>
                    h(
                      "button",
                      {
                        key: tr.id,
                        type: "button",
                        className: `dge-think-btn${activeTransport === tr.id ? " is-selected" : ""}`,
                        onClick: () => onMutate({ enabled: true, transport: tr.id }),
                      },
                      tr.label,
                    ),
                  ),
                ),
                h(
                  "div",
                  { className: "dge-footer" },
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.onceOnly),
                      onChange: (e) => onMutate({ onceOnly: e.target.checked }),
                    }),
                    h("span", null, "仅本次"),
                  ),
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.webSearch),
                      onChange: (e) => onMutate({ webSearch: e.target.checked }),
                    }),
                    h("span", null, "联网搜索"),
                  ),
                  h(
                    "label",
                    { className: "dge-check", title: "勾选后自动脱敏打包当前项目源码（含 L0 骨架）上传" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.attachProject),
                      onChange: (e) => onMutate({ attachProject: e.target.checked }),
                    }),
                    h("span", null, "附带项目"),
                  ),
                  h(
                    "label",
                    { className: "dge-check" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.keepHistory),
                      onChange: (e) => onMutate({ keepHistory: e.target.checked }),
                    }),
                    h("span", null, "保留记录"),
                  ),
                  h(
                    "label",
                    { className: "dge-check", title: "在网页版原对话链接上继续追问（会自动保留记录）" },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(st.continueChat),
                      onChange: (e) => onMutate({ continueChat: e.target.checked, ...(e.target.checked ? { keepHistory: true } : {}) }),
                    }),
                    h("span", null, "续聊原网页"),
                  ),
                ),
                queueBusy
                  ? h("div", { className: "dge-latest-card" }, `🚦 队列运行中：${data?.queue?.activeLabel || "前序任务"}（新发送将自动排队防风控）`)
                  : null,
                pendingPage?.pageId
                  ? h("div", { className: "dge-latest-card" }, `📌 存在未拉回的后台标签页（pageId=${pendingPage.pageId}），发 /web fetch ${pendingPage.pageId} 可一键补抓`)
                  : null,
                h(
                  "div",
                  { className: "dge-web-tip" },
                  "支持边写边看真流式输出，写完自动归档 .md 并做质量门禁；发 /web doctor 可随时一键体检双通道。",
                ),
              ),
        );

        if (createPortal && typeof document !== "undefined" && document.body) {
          return createPortal(content, document.body);
        }
        return content;
      }

      function WebGeminiComposerPill(props) {
        const sessionId = detectSessionId(props);
        const { data, loading, refresh, mutate } = useOutsourceController(sessionId);
        const [open, setOpen] = useState(false);
        const btnRef = useRef(null);

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false, transport: "" };
        const connected = Boolean(data?.browser?.connected) || Boolean(data?.desktop?.available);
        const label = formatShortPillText(st, data?.models, data?.thinkingLevels, data?.roles);

        return h(
          React.Fragment,
          null,
          h(
            "button",
            {
              ref: btnRef,
              type: "button",
              className: `dge-pill-btn${st.enabled ? " is-web-active" : ""}`,
              title: st.enabled
                ? `当前走 Gemini 网页免费池（${label}），不消耗反重力额度`
                : "当前走反重力额度池，点击可切换至 Gemini 网页免费池",
              onClick: () => {
                const next = !open;
                setOpen(next);
                if (next) refresh(true);
              },
            },
            renderSparkleIcon(h, 12),
            h("span", { style: { overflow: "hidden", textOverflow: "ellipsis" } }, label),
            h("span", { className: `dge-dot${connected ? " is-online" : ""}` }),
          ),
          h(DualPoolPopover, {
            open,
            anchorRef: btnRef,
            data,
            loading,
            onClose: () => setOpen(false),
            onRefresh: refresh,
            onMutate: mutate,
          }),
        );
      }

      function WebGeminiModelOption(props) {
        const sessionId = detectSessionId(props);
        const { data, loading, refresh, mutate } = useOutsourceController(sessionId);
        const [open, setOpen] = useState(false);
        const rowRef = useRef(null);

        const st = data?.state || { enabled: false, role: "none", model: "neon", thinking: "medium", webSearch: false, onceOnly: true, keepHistory: false, attachProject: false, continueChat: false, transport: "" };
        const connected = Boolean(data?.browser?.connected) || Boolean(data?.desktop?.available);
        const label = formatShortPillText(st, data?.models, data?.thinkingLevels, data?.roles);

        return h(
          React.Fragment,
          null,
          h(
            "button",
            {
              ref: rowRef,
              type: "button",
              className: "dge-model-opt",
              onClick: (e) => {
                e.stopPropagation();
                const next = !open;
                setOpen(next);
                if (next) refresh(true);
              },
            },
            h(
              "span",
              { className: "dge-model-opt-left" },
              renderSparkleIcon(h, 13),
              h("span", null, "Gemini 网页免费池"),
            ),
            h(
              "span",
              { className: "dge-model-opt-right" },
              h("span", null, label),
              h("span", { className: `dge-dot${connected ? " is-online" : ""}` }),
            ),
          ),
          h(DualPoolPopover, {
            open,
            anchorRef: rowRef,
            data,
            loading,
            onClose: () => setOpen(false),
            onRefresh: refresh,
            onMutate: mutate,
          }),
        );
      }

      function renderBoltIcon(h, size = 13) {
        return h(
          "svg",
          {
            width: size,
            height: size,
            viewBox: "0 0 24 24",
            fill: "none",
            stroke: "currentColor",
            strokeWidth: "2",
            strokeLinecap: "round",
            strokeLinejoin: "round",
            style: { flexShrink: 0 },
          },
          h("polygon", { points: "13 2 3 14 12 14 11 22 21 10 12 10 13 2" }),
        );
      }

      const EFFORT_ZH_MAP = {
        low: "低档",
        medium: "中档",
        high: "高档",
        xhigh: "超高档",
        max: "极高档",
        minimal: "极低档",
        none: "关闭",
        off: "关闭",
      };

      function formatSmartEffortTitle(state) {
        const smartOn = Boolean(state?.smartEnabled);
        const mode = String(state?.mode || "auto").toLowerCase();
        const last = state?.lastDecision || null;
        if (smartOn) {
          if (last && last.effort) {
            const effLabel = EFFORT_ZH_MAP[String(last.effort).toLowerCase()] || last.effort;
            const detail = last.reason ? ` · ${last.reason}` : "";
            return `已开启智能思考（上轮自动选：${effLabel}${detail}），点击关闭`;
          }
          return "已开启智能思考：按任务难易、报错与 5 分钟热缓存自动升降档位，点击关闭";
        }
        if (mode && mode !== "auto") {
          const effLabel = EFFORT_ZH_MAP[mode] || mode;
          return `当前手动锁定思考档位（${effLabel}），点击一键切换为智能思考`;
        }
        return "智能思考已关闭（当前按所选模型档位直出），点击一键开启";
      }

      function SmartEffortComposerPill() {
        const [state, setState] = useState({ mode: "auto", smartEnabled: false, lastDecision: null });
        const [busy, setBusy] = useState(false);

        const fetchMode = useCallback(async () => {
          try {
            const res = await fetch(EFFORT_API_PATH, {
              method: "GET",
              credentials: "same-origin",
              cache: "no-store",
            });
            if (!res.ok) return;
            const json = await res.json();
            if (json && json.ok) {
              setState({
                mode: json.mode || "auto",
                smartEnabled: Boolean(json.smartEnabled),
                lastDecision: json.lastDecision || null,
              });
            }
          } catch {}
        }, []);

        useEffect(() => {
          fetchMode();
          const onSync = (ev) => {
            const detail = ev?.detail;
            if (detail && detail.ok) {
              setState({
                mode: detail.mode || "auto",
                smartEnabled: Boolean(detail.smartEnabled),
                lastDecision: detail.lastDecision || null,
              });
            } else {
              fetchMode();
            }
          };
          const onFocus = () => fetchMode();
          const timer = window.setInterval(() => {
            if (typeof document === "undefined" || document.visibilityState === "visible") {
              fetchMode();
            }
          }, 15000);
          window.addEventListener(EFFORT_SYNC_EVENT, onSync);
          window.addEventListener("focus", onFocus);
          return () => {
            window.clearInterval(timer);
            window.removeEventListener(EFFORT_SYNC_EVENT, onSync);
            window.removeEventListener("focus", onFocus);
          };
        }, [fetchMode]);

        const toggleSmart = useCallback(async () => {
          if (busy) return;
          const nextEnabled = !state.smartEnabled;
          const prev = state;
          setBusy(true);
          setState({
            ...prev,
            mode: nextEnabled ? "smart" : "auto",
            smartEnabled: nextEnabled,
          });
          try {
            const res = await fetch(EFFORT_API_PATH, {
              method: "POST",
              credentials: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ enabled: nextEnabled }),
            });
            const json = await res.json().catch(() => null);
            if (res.ok && json && json.ok) {
              const updated = {
                ok: true,
                mode: json.mode || (nextEnabled ? "smart" : "auto"),
                smartEnabled: Boolean(json.smartEnabled),
                lastDecision: json.lastDecision || null,
              };
              setState({
                mode: updated.mode,
                smartEnabled: updated.smartEnabled,
                lastDecision: updated.lastDecision,
              });
              window.dispatchEvent(new CustomEvent(EFFORT_SYNC_EVENT, { detail: updated }));
            } else {
              setState(prev);
            }
          } catch {
            setState(prev);
          } finally {
            setBusy(false);
          }
        }, [busy, state]);

        return h(
          "button",
          {
            type: "button",
            className: `dge-pill-btn${state.smartEnabled ? " is-web-active" : ""}`,
            title: formatSmartEffortTitle(state),
            "aria-pressed": state.smartEnabled ? "true" : "false",
            onClick: toggleSmart,
          },
          renderBoltIcon(h, 12),
          h("span", null, "智思"),
        );
      }

      return { SmartEffortComposerPill, WebGeminiComposerPill, WebGeminiModelOption };
    }

    function apply(ctx) {
      const install = () => {
        ensureStyle();
        const comps = createOutsourceComponents();
        const disposers = [];

        if (typeof window !== "undefined" && typeof window.EventSource === "function") {
          try {
            const es = new window.EventSource("/api/dsh-go-effort/host-reload-stream");
            es.addEventListener("reload", () => {
              try {
                window.location.reload();
              } catch {}
            });
            disposers.push(() => {
              try {
                es.close();
              } catch {}
            });
          } catch (err) {
            console.warn("[dsh-go-effort] failed to connect host-reload-stream:", err);
          }
        }

        if (comps && ctx?.slots && typeof ctx.slots.inject === "function" && typeof ctx.slots.register === "function") {
          try {
            const offSmart = ctx.slots.inject("conversation.input.right", () =>
              ctx.slots.register(
                {
                  name: "conversation.input.right",
                  id: "dge-smart-effort-pill",
                  order: 38,
                },
                comps.SmartEffortComposerPill,
              ),
            );
            if (typeof offSmart === "function") disposers.push(offSmart);
          } catch (err) {
            console.warn("[dsh-go-effort] failed to mount dge-smart-effort-pill slot:", err);
          }

          try {
            const offRight = ctx.slots.inject("conversation.input.right", () =>
              ctx.slots.register(
                {
                  name: "conversation.input.right",
                  id: "dge-web-gemini-pill",
                  order: 40,
                },
                comps.WebGeminiComposerPill,
              ),
            );
            if (typeof offRight === "function") disposers.push(offRight);
          } catch (err) {
            console.warn("[dsh-go-effort] failed to mount conversation.input.right slot:", err);
          }

          try {
            const offModelOpt = ctx.slots.inject("conversation.input.model.options", () =>
              ctx.slots.register(
                {
                  name: "conversation.input.model.options",
                  id: "dge-web-gemini-option",
                  order: 90,
                },
                comps.WebGeminiModelOption,
              ),
            );
            if (typeof offModelOpt === "function") disposers.push(offModelOpt);
          } catch (err) {
            console.warn("[dsh-go-effort] failed to mount conversation.input.model.options slot:", err);
          }
        }

        return () => {
          for (const off of disposers) {
            try {
              if (typeof off === "function") off();
              else off?.dispose?.();
            } catch {}
          }
          document.getElementById(STYLE_ID)?.remove();
        };
      };

      if (ctx && typeof ctx.effect === "function") {
        ctx.effect(install);
      } else {
        install();
      }
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  },
});
