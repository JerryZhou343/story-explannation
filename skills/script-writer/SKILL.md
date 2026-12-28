---
name: script-writer
description: "根据已选选题和差异矩阵撰写出事实可追溯、符合目标时长的口播稿。"
---

# 脚本撰写

1. 读取已批准的 `creative/plan.json`、`analysis/diff-matrix.json`、`analysis/evidence.json`，并运行 `estimate-duration` 查看故事驱动窗口。
2. 以选中方案的 `estimatedSeconds` 为脚本目标时长，按 `durationPolicy.toleranceRatio` 计算允许误差；不要套用固定 10 分钟上限。故事确实需要更多篇幅时，回到 `episode-plan` 重新估算。
3. 将结构写成 `creative/script.json` 的 `beats`：
   - `claimType` 使用 `factual`、`opinion` 或 `transition`。
   - 每个 `factual` 段落至少绑定一个 `verified` 证据编号，并提供覆盖全部绑定证据的 `claimChecks`。
   - `claimChecks.support` 使用 `direct`；有 locator quote 时必须提供能规范化匹配的 `quote`。含推断的句子改成 `opinion`，或补充直接证据。
   - 通过 `answersQuestionIds` 确保脚本回答了选中方案的全部观众问题。
   - 通过 `characterArcIds` 呈现全部人物弧光，通过 `causalChainIds` 解释人物“处境 → 信念 → 选择 → 后果”的完整因果链。
   - 每个段落的 `plannedSeconds` 之和应落在目标区间内；优先增加有效解释和原片承载，不用空话或重复过渡硬凑时长。
4. 运行事实审查和阶段校验，修复所有错误后请求用户确认脚本。
5. 用户确认后运行 `npm run story-diff -- complete <projectDir> script`，再运行 `npm run story-diff -- gate <projectDir> script --approve`。

规则：
- 不把推测写成事实；无法证实的句子改成明确观点或删除。
- 原作未说明的政治动机、改革计划或人物心理不能补写成既定剧情；只能基于已核实证据解释，或明确标注为解读。
- 不改变已选选题的核心命题。
- 不通过加速语音或硬截断掩盖时长问题。
