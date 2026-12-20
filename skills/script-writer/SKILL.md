---
name: script-writer
description: "根据已选选题和差异矩阵撰写出事实可追溯、符合目标时长的口播稿。"
---

# 脚本撰写

1. 读取已批准的 `creative/plan.json`、`analysis/diff-matrix.json` 和 `analysis/evidence.json`。
2. 将结构写成 `creative/script.json` 的 `beats`：
   - `claimType` 使用 `factual`、`opinion` 或 `transition`。
   - 每个 `factual` 段落至少绑定一个 `verified` 证据编号。
   - 目标总时长处于 `config.effective.json` 的范围。
3. 运行事实审查和阶段校验，修复所有错误后请求用户确认脚本。
4. 用户确认后运行 `npm run story-diff -- complete <projectDir> script`，再运行 `npm run story-diff -- gate <projectDir> script --approve`。

规则：
- 不把推测写成事实；无法证实的句子改成明确观点或删除。
- 不改变已选选题的核心命题。
- 不通过加速语音或硬截断掩盖时长问题。
