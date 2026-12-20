---
name: voiceover-indextts
description: "调用本机 IndexTTS 为脚本语义段生成旁白，并记录真实音频时长。"
---

# IndexTTS 配音

1. 读取 `config.effective.json` 的 `voice` 配置，确认 Python 路径、IndexTTS 仓库、模型目录、配置文件和音色参考音频正确。
2. 运行 `npm run story-diff -- voiceover <projectDir>`。
3. 如果有失败分段，定位模型路径、显存、依赖或文本问题；修复后重跑。
4. 检查 `assets/voice-timing.json` 中所有分段为 `ok`，且覆盖全部脚本段。
5. 运行 `npm run story-diff -- complete <projectDir> voiceover`，把 CLI 修改写入 `state.json`。

规则：
- 禁止用静音文件、空文件或未生成的占位音频冒充成功。
- 失败时保留 `response.json` 和日志，不把阶段标记为完成。
- 实际时长不符合目标范围时返回脚本阶段，不改播放速率。
