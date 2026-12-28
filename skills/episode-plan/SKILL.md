---
name: episode-plan
description: "基于差异矩阵生成三个选题方案，等待用户选择后推进 topic 检查点。"
---

# 选题策划

1. 读取 `analysis/diff-matrix.json`、`analysis/evidence.json` 和 `sources/source-manifest.json`。
2. 运行 `npm run story-diff -- estimate-duration <projectDir>`，查看故事篇幅、估算依据和目标窗口。不要预设 10 分钟或任何固定总时长。
3. 生成恰好 3 个差异明显的选题方案，写入 `creative/plan.json`：
   - 每个方案包含标题、核心命题、切入角度、至少两个结构段落、预计时长、证据编号和风险。
   - `estimatedSeconds` 必须处于故事驱动的方案范围；默认范围是以故事估算时长为基准的 `0.5×–2×`，可通过 `durationPolicy` 调整。
   - `coreTheme`：用一句话说明故事真正讨论的内核，而不是复述剧情简介。
   - `characterArcs`：至少一条人物弧光，包含人物、起点、转折点和终点。
   - `audienceQuestions`：列出观众在观看前最需要被回答的问题，以及回答它对理解人物选择的意义。
   - `causalChains`：把人物行为写成“处境 → 信念 → 选择 → 后果”，并绑定 `verified` 证据编号。
   - 不引用 `not_covered` 或 `conflict` 证据作为已证实卖点。
4. 向用户展示 3 个方案、各自预计时长与估算依据，并推荐一个，但不得替用户选择。若故事本身需要更长篇幅，应调整方案预计时长，而不是压缩到固定 10 分钟。
5. 用户选择后写入 `selectedOptionId`。
6. 运行 `npm run story-diff -- complete <projectDir> plan`，再运行 `npm run story-diff -- gate <projectDir> topic --approve`。

规则：
- 资料不足时把选题缩到已覆盖范围，不编造差异。
- 原作没有说明的人物动机不得写成事实；只能作为有证据基础的解读，并在脚本中明确区分事实与观点。
- 选择前不得进入脚本阶段。
