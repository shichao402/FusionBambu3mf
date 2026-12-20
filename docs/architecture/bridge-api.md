# 桥 HTTP API

基址：`http://127.0.0.1:17890`

响应头按本机来源白名单回显 `Access-Control-Allow-Origin`（仅放行 `http://127.0.0.1:17890`、`http://localhost:17890`、`http://localhost:1420`、`http://127.0.0.1:1420`、`tauri://localhost`、`http://tauri.localhost`），监听地址不是 `0.0.0.0`。

## GET /health

```json
{
  "ok": true,
  "version": "0.2.0",
  "documentId": "urn:adsk.wipprod:dm.lineage:...",
  "documentName": "当前文档",
  "hasDesign": true,
  "activeDocument": {
    "id": "urn:adsk.wipprod:dm.lineage:...",
    "name": "当前文档",
    "projectName": "Admin Project",
    "projectId": "a.xxx",
    "folderName": "杂七杂八",
    "versionNumber": 5,
    "isActive": true,
    "isSaved": true,
    "isModified": false,
    "hasDesign": true,
    "hasExternalRefs": false
  },
  "openDocuments": []
}
```

## 文档身份与防串台约定

- **读接口**（`GET /parameters`、`GET /structure`）支持 `?documentId=<id>` 查询参数：若目标文档已在 Fusion 后台标签页打开，则直接读取其 `Design` 而不抢焦点；未打开时返回 HTTP `409` 与 `code: "DOCUMENT_NOT_OPEN"`。
- **写 / 预览 / 导出接口**（`POST /parameters/apply`、`POST /parameters/restore`、`POST /export/mesh3mf`、`POST /preview/mesh`、`POST /attributes/set`、`POST /export/f3d`）接收可选字段 `expectedDocumentId`：若目标文档在后台标签页，先调用 `doc.activate()` 切到前台再执行；若未打开则返回 HTTP `409` 与 `code: "DOCUMENT_NOT_OPEN"`。

## POST /document/open

按「已打开标签页激活 → `findFileById` → 有界 Hub 项目扫描（最多 4 层）→ 可选本地 `f3dPath` 应急导入」顺序打开目标文档。

```json
{
  "documentId": "urn:adsk.wipprod:dm.lineage:...",
  "documentName": "水位阀挂架",
  "projectName": "Admin Project",
  "f3dPath": "F:\\models\\水位阀挂架\\水位阀挂架.f3d"
}
```

返回：`{ "ok": true, "action": "activated|opened|imported_f3d", "document": { ... } }`。找不到时返回 `404`（`code: "DOCUMENT_NOT_FOUND"`）。

## POST /document/close

关闭指定文档（省略 `documentId` 时为当前活动文档）。若 `doc.isModified` 为真且未传入 `forceDiscard: true`，返回 HTTP `409`（`code: "UNSAVED_CHANGES"`），绝不静默丢弃或自动保存。

```json
{ "documentId": "urn:adsk.wipprod:dm.lineage:...", "forceDiscard": false }
```

## POST /export/f3d

导出指定文档的单文件 `.f3d` 离线备份（先写同目录临时文件，成功且非空后将旧文件备份为 `.bak` 再原子替换）。若设计包含外部链接组件（`hasExternalRefs` 为真），返回 HTTP `409`（`code: "HAS_EXTERNAL_REFS"`）。

```json
{
  "path": "F:\\models\\水位阀挂架\\水位阀挂架.f3d",
  "expectedDocumentId": "urn:adsk.wipprod:dm.lineage:..."
}
```

返回：`{ "ok": true, "path": "...", "documentId": "...", "versionNumber": 5 }`。

## GET /parameters

标星的用户参数（同时在 `allParameters` 字段附带全部用户参数列表）。

```json
{
  "parameters": [
    { "name": "length", "expression": "10 mm", "comment": "", "unit": "mm" }
  ],
  "allParameters": [
    { "name": "length", "expression": "10 mm", "comment": "", "unit": "mm", "isFavorite": true }
  ]
}
```

## GET /structure

可见组件树。`path` 用 `/` 连接。每个节点附带 `printIntent`（来自 Fusion `Attributes` 分组 `FusionBambu3mf`，Body 覆盖 Component/Occurrence）；顶层附带 `designIntent`（文档级属性）以及 `hiddenNodes`（在 Fusion 中关闭小眼睛或被抑制、因此不会进入导出与对齐列表的组件/实体）。

```json
{
  "designIntent": { "material_hint": "PETG" },
  "hiddenNodes": [
    {
      "kind": "component",
      "name": "参考_水箱:1",
      "componentName": "参考_水箱",
      "path": "参考_水箱:1",
      "reason": "hidden"
    }
  ],
  "nodes": [
    {
      "kind": "component",
      "name": "底座",
      "componentName": "底座",
      "path": "底座",
      "printIntent": { "wall_loops": "5" },
      "children": [
        {
          "kind": "body",
          "name": "主体",
          "componentName": "底座",
          "path": "底座/主体",
          "printIntent": { "wall_loops": "5", "material_hint": "PETG" },
          "children": []
        }
      ]
    }
  ]
}
```

## POST /attributes/set

写入或删除 Fusion 设计中的 `FusionBambu3mf` 属性组键值。`path` 为空表示写入 `Design` 文档级属性；传可见组件或实体路径时写入对应对象（单 Body 非根组件写入其 `Component` 并清理该 Body 上的同名旧键，空字符串表示删除）。

```json
{
  "path": "底座/主体",
  "attributes": {
    "wall_loops": "5",
    "sparse_infill_density": "25%",
    "print_note": "侧躺打印，零支撑"
  }
}
```

返回：

```json
{
  "ok": true,
  "path": "底座/主体",
  "attributes": {
    "wall_loops": "5",
    "sparse_infill_density": "25%",
    "print_note": "侧躺打印，零支撑"
  }
}
```

## POST /parameters/apply

```json
{ "parameters": { "length": "12 mm" } }
```

先备份当前表达式，再写入，并等待设计计算完成。

## POST /parameters/restore

恢复最近一次备份。没有备份时返回错误。

## POST /preview/mesh

快速预览可见实体的显示网格（直接读取 Fusion `displayMeshes.bestMesh`，不做 C3MF 重新导出/细分）。可选传入 `parameters` 临时应用参数并在返回前自动恢复（默认 `restore: true`）。

```json
{
  "parameters": { "water_level": "100 mm" },
  "restore": true
}
```

返回：

```json
{
  "ok": true,
  "elapsedMs": 295.4,
  "parts": [
    {
      "id": "挂壁滑轨:1/挂壁滑轨",
      "name": "挂壁滑轨",
      "path": "挂壁滑轨:1/挂壁滑轨",
      "vertexCount": 644,
      "triangleCount": 492,
      "bboxMm": [-37, -15, -175, 22, 15, 9],
      "verticesB64": "...",
      "indicesB64": "..."
    }
  ]
}
```

## POST /export/mesh3mf

```json
{ "directory": "C:\\\\temp" }
```

把根组件导出为一个 3MF，`isOneFilePerBody` 为 false。返回：

```json
{ "path": "C:\\\\temp\\\\fusion-mesh.3mf" }
```

文件是几何包。打印配方由桌面程序合并进去。
