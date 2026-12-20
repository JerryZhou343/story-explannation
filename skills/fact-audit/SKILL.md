---
name: fact-audit
description: "独立审查脚本中的事实性表述、证据状态和来源绑定。"
---

# 事实审查

1. 运行 `npm run story-diff -- validate <projectDir> --stage script`。
2. 逐条检查错误：
   - `unknown_evidence`：修正编号或回到证据阶段补建证据。
   - `unverified_evidence`：改为观点、缩小结论或补充可核实来源。
   - `duration_out_of_range`：返回 `script-writer` 调整脚本长度。
3. 修复后重新运行校验，直到没有 error。

规则：
- 不通过修改证据状态把 `conflict` 伪装成 `verified`。
- 不删除事实来源来让校验通过；应修改或删除无依据的表述。
