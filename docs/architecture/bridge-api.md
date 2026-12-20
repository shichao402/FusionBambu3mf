# 桥 HTTP API

基址：`http://127.0.0.1:17890`

响应头按本机来源白名单回显 `Access-Control-Allow-Origin`（仅放行 `http://127.0.0.1:17890`、`http://localhost:17890`、`http://localhost:1420`、`http://127.0.0.1:1420`、`tauri://localhost`、`http://tauri.localhost`），监听地址不是 `0.0.0.0`。

## GET /health

```json
{
  "ok": true,
  "version": "0.1.0",
  "documentName": "当前文档",
  "hasDesign": true
}
```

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
