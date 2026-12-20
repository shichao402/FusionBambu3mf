# ADR 0006：在 Fusion 360 中存储打印意图（Attributes 种子层）

## 状态

已接受

## 背景

在 [ADR 0003](0003-two-sources.md) 的双源架构里，几何和标星参数在 Fusion 中，打印覆盖和变体在源 3MF 中。如果源 3MF 丢失重建，或者设计师/AI 在 Fusion 建模阶段就已经确定了「某承重件需要 5 层墙、建议用 PETG、侧躺零支撑」等关键经验，这些信息没有地方随 `.f3d` 持久化保存。

## 决定

- **存储位置**：使用 Fusion 原生 `adsk.core.Attributes`，统一分组名 `FusionBambu3mf`。
  - 文档级意图挂在 `Design` 上。
  - 零件级意图挂在 `Component`、`Occurrence` 或 `BRepBody` 上。
- **读取合并规则**：
  - `component` 节点合并 `{component, occurrence}`。
  - `body` 节点合并 `{component, occurrence, body}`（Body 覆盖 Component/Occurrence）。
- **写入归一化规则**：
  - 路径为空时写入 `Design`。
  - 匹配单 Body 非根组件下的 Body 路径时，写入其 `Component` 并清理该 Body 上的同名旧键，避免组件/实体双份状态分叉。
  - 多 Body 组件或根组件下的 Body 写入该 `BRepBody`；空字符串表示删除对应属性。
- **字段分层**：
  - **可导入 3MF 的切片白名单字段**：`subtype`（`normal_part`、`modifier_part`、`negative_part`、`support_enforcer`、`support_blocker`）、`wall_loops`、`top_shell_layers`、`bottom_shell_layers`、`sparse_infill_density`、`sparse_infill_pattern`。
  - **提示性字段**（仅在桌面端展示、编辑并写回 Fusion，**不写入** Bambu `model_settings.config`）：`material_hint`、`print_note`。
- **与 3MF 的冲突规则**（不推翻 ADR 0003）：
  - Fusion `Attributes` 定位为**「设计意图 / 初始种子层」**；3MF 仍是摆盘、多盘布局、变体和 Bambu Studio 终态配置的真相源。
  - 仅在「从当前模型新建」或「纳入」新零件时，自动将白名单切片字段预填到 3MF。
  - 已有 3MF 永不静默覆盖；桌面端对比 Fusion 属性与当前 3MF 的切片字段差异，提供显式的「从 Fusion 采纳」和「写回 Fusion」操作。

## 后果

- 设计师或 AI 可以在 Fusion 建模时就把关键强度与朝向经验随 `.f3d` 版本保存；重建 3MF 时不再丢失。
- Fusion 原生界面不直接显示 `Attributes`，需通过桥 API（`GET /structure`、`POST /attributes/set`）和桌面端「零件」页查看与维护。
- 写回 Fusion 后，用户仍需在 Fusion 中手动保存文档才会持久化到磁盘或云端。
