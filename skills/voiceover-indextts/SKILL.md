---
name: voiceover-indextts
description: "调用本机 IndexTTS 为脚本语义段生成旁白，并记录真实音频时长。"
---

# IndexTTS 配音

1. 读取 `config.effective.json` 的 `voice` 配置，确认 Python 路径、IndexTTS 仓库、模型目录、配置文件和参考音频正确。
2. 确认 `voice.profile` 描述的是参考音频的真实音色（性别、年龄层、描述），不要仅凭文件名判断。
3. 运行 `npm run story-diff -- voice-audition <projectDir>`。系统会选取开场、中间和结尾最多 3 句生成试听，写入 `assets/voice/audition.json`。
4. 将试听样本交给用户确认音色；用户确认后运行 `npm run story-diff -- voice-audition <projectDir> --approve`。默认情况下，未批准试听不能生成正式配音。
5. 运行 `npm run story-diff -- voiceover <projectDir>`。配音会复用文本、音色指纹和文件哈希均未变化的段落，只重新合成新增或变化的段落。
6. 如果有失败分段，定位模型路径、显存、依赖或文本问题；修复后重跑。修改参考音频、模型或 `voice` 配置后需要重新试听并批准。
7. 检查 `assets/voice-timing.json` 中所有分段为 `ok`，且覆盖全部脚本段。
8. 运行 `npm run story-diff -- complete <projectDir> voiceover`，把 CLI 修改写入 `state.json`。

规则：
- 禁止用静音文件、空文件或未生成的占位音频冒充成功。
- 失败时保留 `response.json` 和日志，不把阶段标记为完成。
- 实际时长不符合故事驱动范围时返回脚本或选题阶段调整内容，不通过加速语音或硬截断解决。
- `voiceover --force` 只在需要全部重做时使用；`--skip-audition` 仅用于自动化测试，不用于正式生产。
