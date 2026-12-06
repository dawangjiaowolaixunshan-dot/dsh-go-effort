import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_TASK_RADAR_DIR = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "plugins",
  "migrated-settings",
  "sidecars",
  "task-radar"
);

let cachedMod = null;
let cachedMtimeMs = 0;
let cachedDir = "";

/**
 * Dynamically load task-radar/main.mjs in read-only mode without requiring
 * Antigravity's `sidecar_sdk` package and without modifying the original files.
 */
async function loadTaskRadarModule(radarDir = DEFAULT_TASK_RADAR_DIR) {
  const mainPath = path.join(radarDir, "main.mjs");
  if (!fs.existsSync(mainPath)) {
    throw new Error(`未找到任务进度板源码：${mainPath}`);
  }
  const st = fs.statSync(mainPath);
  if (cachedMod && cachedDir === radarDir && cachedMtimeMs === st.mtimeMs) {
    return cachedMod;
  }

  let src = fs.readFileSync(mainPath, "utf8");
  // Stub out sidecar_sdk (only used when ANTIGRAVITY_SIDECAR_WEB_PORT is set).
  src = src.replace(
    /import\s*\{[^}]*\}\s*from\s*['"]sidecar_sdk['"]\s*;/,
    "const SidecarApp = class {}; const Response = class {};"
  );
  // Pin __dirname to the real task-radar directory when evaluated from a data: URL.
  src = src.replace(
    /const\s+__dirname\s*=\s*dirname\(fileURLToPath\(import\.meta\.url\)\)\s*;/,
    `const __dirname = ${JSON.stringify(radarDir)};`
  );

  const dataUrl = `data:text/javascript;base64,${Buffer.from(src, "utf8").toString("base64")}`;
  const mod = await import(dataUrl);
  cachedMod = mod;
  cachedMtimeMs = st.mtimeMs;
  cachedDir = radarDir;
  return mod;
}

/**
 * Render the exact original task-radar self-contained HTML page with API URL
 * remapped to DSH's plugin route prefix.
 */
export function renderTaskRadarHtml({
  radarDir = DEFAULT_TASK_RADAR_DIR,
  apiPath = "/plugins/task-radar/api/radar"
} = {}) {
  const indexPath = path.join(radarDir, "index.html");
  const cssPath = path.join(radarDir, "styles.css");
  const jsPath = path.join(radarDir, "app.js");
  if (!fs.existsSync(indexPath) || !fs.existsSync(cssPath) || !fs.existsSync(jsPath)) {
    throw new Error(`任务进度板静态文件不完整：${radarDir}`);
  }
  let html = fs.readFileSync(indexPath, "utf8");
  const css = fs.readFileSync(cssPath, "utf8");
  let js = fs.readFileSync(jsPath, "utf8");
  js = js.replace(/(['"])\/api\/radar\1/g, `$1${apiPath}$1`);

  const imgPath = path.join(radarDir, "sundial-imperial.png");
  const dataUriScript = fs.existsSync(imgPath)
    ? `<script>window.__SUNDIAL_URI__ = "data:image/png;base64,${fs.readFileSync(imgPath).toString("base64")}";</script>`
    : "";

  html = html.replace(/<link\s+rel="stylesheet"\s+href="\/styles\.css[^"]*">/, () => `<style>\n${css}\n</style>`);
  html = html.replace(
    /<script\s+src="\/app\.js[^"]*"><\/script>/,
    () => `${dataUriScript}\n<script>\n${js.replace(/<\/script>/gi, "<\\/script>")}\n</script>`
  );
  return html;
}

export async function fetchTaskRadarJson(radarDir = DEFAULT_TASK_RADAR_DIR) {
  const mod = await loadTaskRadarModule(radarDir);
  if (typeof mod.loadSqlite === "function") {
    await mod.loadSqlite();
  }
  if (typeof mod.getRadar !== "function") {
    throw new Error("task-radar 模块未导出 getRadar()");
  }
  return mod.getRadar();
}

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
  Pragma: "no-cache"
};

export function handleTaskRadarViewRequest(_req, res, radarDir = DEFAULT_TASK_RADAR_DIR) {
  try {
    const html = renderTaskRadarHtml({ radarDir, apiPath: "/plugins/task-radar/api/radar" });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", ...NO_STORE_HEADERS });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE_HEADERS });
    res.end(`加载任务进度板失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function handleTaskRadarApiRequest(_req, res, radarDir = DEFAULT_TASK_RADAR_DIR) {
  try {
    const data = await fetchTaskRadarJson(radarDir);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ...NO_STORE_HEADERS });
    res.end(JSON.stringify(data));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8", ...NO_STORE_HEADERS });
    res.end(
      JSON.stringify({
        generatedAt: Date.now(),
        error: `读取本机会话失败：${err instanceof Error ? err.message : String(err)}`,
        summary: {},
        cards: []
      })
    );
  }
}
