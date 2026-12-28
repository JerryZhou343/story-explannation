---
name: fact-audit
description: "独立审查脚本中的事实性表述、证据状态和来源绑定。"
---

# 事实审查

1. 运行 `npm run story-diff -- validate <projectDir> --stage script`。
2. 逐条检查错误：
   - `unknown_evidence`：修正编号或回到证据阶段补建证据。
   - `unverified_evidence`：改为观点、缩小结论或补充可核实来源。
   - `claim_check_missing` / `claim_check_missing_evidence`：为事实段补齐语义级 `claimChecks`，并覆盖每一个绑定证据。
   - `claim_evidence_mismatch`：确保 `claimCheck.evidenceId` 也出现在该段的 `evidenceIds` 中。
   - `unsupported_claim`：删除无依据结论，或补充能够直接支持它的证据。
   - `inference_marked_factual`：把推断改为 `opinion`，或补充直接证据。
   - `claim_quote_missing` / `claim_quote_mismatch` / `claim_quote_unverified`：引用必须来自证据 locator 的原文片段，且规范化后可见。
   - `duration_out_of_range`：按故事驱动窗口返回 `script-writer` 调整内容，或回到 `episode-plan` 重新估算篇幅。
   - `unanswered_audience_question` / `unreferenced_character_arc` / `unreferenced_causal_chain`：回到脚本补齐人物行为和选择的解释，不能只在选题中占位。
3. 修复后重新运行校验，直到没有 error。

规则：
- 不通过修改证据状态把 `conflict` 伪装成 `verified`。
- 不删除事实来源来让校验通过；应修改或删除无依据的表述。
- 不把“原作没有写”的内容改写成事实；明确标为观点，并说明它建立在哪些已核实证据上。
