---
name: subtitle-timing
description: "根据 IndexTTS 实际分段时长生成中文断句、SRT 和 ASS 字幕。"
---

# 字幕与时间轴

1. 读取 `assets/voice-timing.json` 与 `config.effective.json`。
2. 运行 `npm run story-diff -- subtitles <projectDir>`，生成：
   - `assets/subtitles.json`
   - `release/subtitles/final.srt`
   - `release/subtitles/final.ass`
3. 运行 `npm run story-diff -- validate <projectDir> --stage subtitles`。
4. 无错误后运行 `npm run story-diff -- complete <projectDir> subtitles`。

规则：
- 字幕时间必须落在对应配音分段内，且不重叠。
- 不手工伪造时间码；修改文本后重新生成字幕。
