# dsh-go-effort

> **DeepSeek Harness 桌面端 & DSH Go 手机端双端效率增强插件** — 内外双环 AI 余量实时显示、智能思考一键开关、思考强度直选、免费网页双子星双池切换与远程主机维护。

## 核心功能 / Features

1. **输入框底栏「内外双环 AI 余量小徽章」+ 详情弹窗（桌面端 & 手机端双端联动）**
   - **桌面端底栏原生同心双环**：紧贴输入框右侧功能区展示 18×18 高清双层进度环（**外环 = 5 小时短窗余量，内环 = 周总额度余量**）与等宽百分比数字；
   - **iPhone 电量三色阶**：`> 50%` 翡翠绿 → `21%–50%` 暖琥珀黄 → `≤ 20%` 珊瑚红，任意池 `≤ 20%` 时外框自动轻红提醒；
   - **点开看全家族详情弹窗**：一屏展示 Google (Gemini) / Anthropic (Claude) / OpenAI 各模型家族的 5 小时池与周总额度双进度条及**精确重置倒计时**，自动感应并置顶高亮当前会话所用模型池；
   - **零额外轮询驱动手机端双环**：后端直接读取本机 `~/.dsh/agy-accounts/pool.json` 并将 5h/周余量与倒计时透传至模型分组标签，配合 DSH Go 手机端同步绘制同款内外双环。

2. **输入框右侧「智思」一键药丸开关 & ★ 思考强度直选**
   - **一键智能思考（`/effort smart`）**：点击底栏 **「智思」** 开关，综合任务复杂度、上轮工具报错、**配额消耗速率**与 **5 分钟热缓存粘性保护（Cache-Affinity Guard）** 自动四级升降思考档位；
   - **思考强度直选分组（`00-effort-direct`）**：自动展开本机通道下支持思考强度的模型档位（低 / 中 / 高 / 超高）并置顶主力模型（如 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`），补全目录中缺失的 `reasoning` 元数据。

3. **输入框右侧「网页池」一键切换胶囊（双池零消耗直通）**
   - 在反重力额度池与 **Gemini 桌面端 / 网页免费池** 之间一键切换，支持规划 / 复核 / 调研 / 自由预设、模型与思考档位选择、续聊原网页、联网开关与按需附带项目材料；
   - 配套 `/web`、`/web-gemini` 及 `/web doctor` 快捷指令。

4. **电脑端 DSH 远程维护（`/dsh-host`）**
   - 配合手机端 DSH Go 或斜杠命令远程查看电脑端新版本更新、零打断软刷新界面、等活跃任务完成后排队安全重启、取消排队、以及强重启断点自动续跑。

5. **实用快捷斜杠命令集合**
   - `/quota`：一屏表格查看各模型家族 5 小时额度、周额度与重置倒计时；
   - `/go-status`：一屏查看插件状态、热缓存窗口、双池状态与全部模型额度；
   - `/md`：列出授权目录与当前工作区最近修改的 `.md` 文档，支持 `/md 1` 原生排版阅读、`/md 1 p2` 翻页、`/md toc 1` 看目录；
   - `/effort <status|smart|auto|low|medium|high|xhigh|max>`：查看或切换智能思考/固定思考档位；
   - `/compact`：当原生 `/compact` 未启用时自动桥接至 `/acompact` 或 `/acp`。

## 安装方式 / Installation

### 通过 npm 直接安装（推荐）

```bash
dsh plugin add dsh-go-effort
```

### 通过 GitHub 安装

```bash
dsh plugin add github:dawangjiaowolaixunshan-dot/dsh-go-effort
```

## 配置与测试 / Config & Testing

- 配置文件：在你的 DSH 配置目录 `cordis.patch.yml` 的 `id: dsh-go-effort` 区块下自定义 `pinModels`、`sourceProviders`、`mdRoots`、`showQuotaInGroupName` 等项。
- 运行测试：

```bash
npm test
```

## License

MIT
