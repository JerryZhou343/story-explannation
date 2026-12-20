---
name: episode-plan
description: "基于差异矩阵生成三个选题方案，等待用户选择后推进 topic 检查点。"
---

# 选题策划

1. 读取 `analysis/diff-matrix.json`、`analysis/evidence.json` 和 `sources/source-manifest.json`。
2. 生成恰好 3 个差异明显的选题方案，写入 `creative/plan.json`：
   - 每个方案包含标题、核心命题、切入角度、至少两个结构段落、预计时长、证据编号和风险。
   - 预计时长必须处于 `config.effective.json` 的目标范围。
   - 不引用 `not_covered` 或 `conflict` 证据作为已证实卖点。
3. 向用户展示 3 个方案并推荐一个，但不得替用户选择。
4. 用户选择后写入 `selectedOptionId`。
5. 运行 `npm run story-diff -- complete <projectDir> plan`，再运行 `npm run story-diff -- gate <projectDir> topic --approve`。

规则：
- 资料不足时把选题缩到已覆盖范围，不编造差异。
- 选择前不得进入脚本阶段。
