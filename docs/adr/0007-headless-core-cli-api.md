# ADR 0007：无头核心、CLI 与本地 HTTP API 分离

## 状态

已接受

## 背景

此前 Fusion 桥（`bridge/`）已独立提供本机 HTTP API，`desktop/threemf/` 也是纯 TS 库，但「新建 3MF、纳入/移出零件、打印意图预填/采纳/写回、防抖写回 `.bak`、批量套参导出」等业务编排仍写在 React 的 `App.tsx` 中，外部脚本、CI 或 AI Agent 无法直接复用同一套业务流程。

## 决定

拆成清晰的三层，**不引入任何新增 npm 依赖**（保持 `desktop/package-lock.json` 不变）：

1. **纯无头核心（`desktop/core/`）**：
   - `bridge.ts`：定义 `BridgeClient` 接口与默认 HTTP 桥客户端（`http://127.0.0.1:17890`）。
   - `fs.ts`：定义 `FileStore` 抽象与纯路径辅助函数。
   - `workflow.ts`：集中全部业务编排（对齐、建树、新建/打开/保存带 `.bak` 备份、纳入/移出/更新零件、采纳与写回 Fusion 打印意图、导出目录、工程摘要、批量套参导出并在 `finally` 中恢复参数）。
   - 零 React、零 Tauri、零 `node:*` 依赖；通过项目内已有的 `esbuild` 打包为单个 `desktop/dist-cli/core.mjs`。
2. **CLI 与本地 HTTP JSON API（`desktop/cli/`）**：
   - `fb3mf.mjs`：纯 Node 22 ESM CLI，覆盖 `health`、`inspect`、`create`、`export`、`part`、`print`、`export-dir`、`variant`、`serve`，全部输出结构化 JSON。
   - `server.mjs`：默认监听 **`127.0.0.1:17891`** 的回环 HTTP JSON API（与 Fusion 桥 `17890` 分离），提供 `/api/health`、`/api/fusion/state`、`/api/presets`、`/api/project/*` 等业务接口，不暴露通用文件系统接口。
   - **安全底线**：仅绑定 `127.0.0.1`；全端点校验回环 `Host`（非回环返回 `403`）；精确 `Origin` CORS 白名单（同时放行 `tauri://localhost`、`http://tauri.localhost`、`1420` 与当前服务精确端口，绝不使用 `*`）；支持 `--watch-stdin` 随宿主 EOF 退出，停机时显式 `closeAllConnections()`。
3. **薄桌面壳（`desktop/src/`）**：
   - `App.tsx` 通过 `tauriFs.ts` 适配器调用 `desktop/core/workflow.ts`，仅保留 React 状态、防抖自动保存、Toast 与原生文件对话框。
   - Tauri 安装包保持轻量，不随包捆绑 Node 运行时。

## 后果

- 桌面 UI、CLI、本地 HTTP API 与自动化测试共享同一套核心逻辑，行为完全一致。
- 外部工具和 Agent 可直接通过 `fb3mf` CLI 或 `http://127.0.0.1:17891/api/*` 完成从读取 Fusion 状态、生成/编辑 3MF 到批量导出的完整闭环。
