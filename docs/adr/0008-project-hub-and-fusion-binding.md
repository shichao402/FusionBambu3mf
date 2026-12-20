# ADR 0008：以本工具为核心的项目总控台、Fusion 文档绑定与 `.f3d` 离线备份

## 状态

已接受

## 背景

在 [ADR 0003](0003-two-sources.md) 的双源模型中，源 3MF 没有记录自己对应的 Fusion 360 文档身份，桌面端也没有本地项目库概念。结果出现两个典型问题：

1. **串台风险**：用户打开 `水位阀挂架.3mf` 时，Fusion 活动标签页却停留在 `推拉干燥盒`，界面依然显示已连接，预览、纳入、写回甚至导出都可能误操作到错误模型。
2. **入口割裂**：用户既希望「改设计时从 Fusion 跟进创建/切换」，也希望「平时只开本工具，直接切换项目、控制 Fusion 打开/关闭、复用已导出变体，并保留 `.f3d` 离线备份」。

经本机 Fusion 360（`2707.1.38`）实测，原生 Add-In API 已完整支持：
- `doc.dataFile.id`（跨版本稳定的 Lineage URN）、`versionNumber`、`isModified`、`hasExternalRefs`（`isReferencedComponent`）；
- 读取非活动后台标签页（`app.documents`）的 `Design`、参数与组件树；
- `app.data.findFileById(id)` + `app.documents.open(dataFile, True)`、`doc.activate()`、`doc.close(False)`；
- `design.exportManager.createFusionArchiveExportOptions`（导出 `.f3d`）与 `app.importManager.createFusionArchiveImportOptions`（应急导入 `.f3d`）。

## 决定

### 1. 工具总控台模型

- **桌面端**是日常主入口：维护本地项目库（`localStorage` 键 `fb3mf.projectLibrary.v1`），记录最近打开/创建的项目及 `documentId -> sourcePath` 映射。
- **本地项目目录**自包含：源 `.3mf`（打印配方 + 变体表 + 参数快照 + 绑定信息 + 导出指纹）、可选的同目录 `.f3d` 离线备份，以及 `变体/` 导出成品。
- **Fusion 360** 是按需调度的 CAD 建模与参数计算引擎，**Bambu Studio** 是最终切片打印端。

### 2. 源 3MF 扩展元数据（`Metadata/fusion_batch_variants.json`）

保持对旧 3MF 100% 向后兼容，新增三个可选字段：

- `sourceFusion`：
  - `documentId`（Fusion `dataFile.id` URN）
  - `documentName`
  - `projectName`、`folderName`（可选，供回退检索与展示）
  - `f3dFile`（可选，相对源 3MF 的备份文件名）
  - `lastBackedUpVersion`、`lastBackedUpAt`（可选，用于增量备份判断）
- `parameterSchema`：缓存最近一次读取到的标星参数定义（`{ name, expression, comment, unit }`），离线或文档未打开时仍可正常查看与编辑变体表。
- `variantExports`：按导出标签（`原始模型` 或变体名）记录 `{ fileName, paramsHash, fusionVersion, exportedAt }`，用于判断本地成品是否仍为最新就绪态。

### 3. 防串台与桥协议契约

- `GET /health` 除兼容字段外返回 `documentId`、`activeDocument` 与 `openDocuments`（含 `id`、`name`、`projectName`、`folderName`、`versionNumber`、`isActive`、`isSaved`、`isModified`、`hasDesign`、`hasExternalRefs`）。
- 读接口（`GET /parameters`、`GET /structure`）支持 `?documentId=<id>`，命中后台已打开标签页时直接读取，**不抢焦点**。
- 写/预览/导出接口（`POST /parameters/apply`、`POST /parameters/restore`、`POST /export/mesh3mf`、`POST /preview/mesh`、`POST /attributes/set`、`POST /export/f3d`）接收 `expectedDocumentId`；目标文档在后台标签页时先 `doc.activate()`，未打开时返回 HTTP `409` 与 `code: "DOCUMENT_NOT_OPEN"`，绝不静默操作错误文档。
- 参数恢复备份 `_backups` 改为按 `documentId` 分桶，避免多标签切换时覆盖。

### 4. 文档生命周期控制（不自动保存 Fusion）

- `POST /document/open`：按「已打开标签页激活 → `findFileById` → 有界 Hub 项目扫描（最多 4 层）→ 可选本地 `f3dPath` 应急导入」顺序打开目标文档。
- `POST /document/close`：若目标文档存在未保存修改（`isModified == True`）且未显式传入 `forceDiscard: true`，返回 HTTP `409` 与 `code: "UNSAVED_CHANGES"`，由桌面端弹窗交由用户确认。**任何路径都不自动保存 Fusion 文档。**

### 5. `.f3d` 单向离线备份策略

- Fusion 云端文档仍是唯一活体设计源，本地 `.f3d` 定位为**单向归档备份与应急兜底**，不做双活编辑。
- `POST /export/f3d` 先写入同目录临时文件，成功且非空后将旧文件备份为 `.bak` 再原子替换目标 `.f3d`。
- 若设计包含外部引用组件（`hasExternalRefs == True`），返回 HTTP `409` 与 `code: "HAS_EXTERNAL_REFS"`，明确提示 Fusion 要求 `.f3z` 格式。
- 桌面端支持在导出时按 `versionNumber` 增量触发自动备份。

### 6. 统一工作目录与智能自动绑定

- **统一工作目录**：默认 `~/Documents/FusionBambu3mf`（配置保存在应用配置目录 `workspace.json`，界面支持随时打开与更换）。
  - 目录结构为 `<工作目录>/<项目名>/<项目名>.3mf` + `<项目名>.f3d` + `变体/`。
  - 新建项目无需再弹「另存为」对话框，直接按 Fusion 文档名在工作目录建独立文件夹（同名已有 `.3mf` 时自动追加 `(2)` 防覆盖）。
  - 外部打开的旧 `.3mf` 会显式标出「外部」，概览页提供一键「收入工作目录」，同步复制同目录 `.f3d` 与 `变体/`。
- **智能自动绑定**：
  - 打开未绑定的旧工程时，自动对比 Fusion 所有已打开设计（含后台标签页）的零件匹配率与文件名。
  - 只有唯一最优匹配且无文件名冲突时才静默自动绑定；出现文件名与内容不符或歧义时，在顶部横条与概览页「绑定 / 改绑」栏列出匹配度供用户一键确认。

## 后果

- 离线或未打开对应 Fusion 文档时，仍可浏览项目库、查看源 3MF 3D 网格、编辑切片配方与变体参数表，并直接用 Bambu Studio 打开「已就绪」成品。
- 计算全新参数值、实时 3D 预览与导出网格仍需经由 Fusion 内核；桌面端可直接激活后台标签页、按 ID 打开云端设计或拉起 Fusion 客户端。
- 未保存过的新 Fusion 草稿没有永久 `dataFile.id`，需先在 Fusion 中保存一次后再建立绑定。
