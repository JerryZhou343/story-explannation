import { open, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  AssetManifestSchema,
  DiffMatrixSchema,
  EffectiveConfigSchema,
  EpisodePlanSchema,
  EvidenceStoreSchema,
  LicenseReportSchema,
  QaReportSchema,
  ResearchNotesSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceAuditionSchema,
  VoiceTimingSchema,
  auditScript,
  readJsonFile,
  sha256File,
  validateDiffMatrix,
  validateEpisodePlan,
  validateEvidenceStore,
  validateResearchNotes,
  validateStoryboard,
  validateSubtitles,
  validateAudioLicenses,
  type QaIssue,
  type QaReport,
  type StageId,
  type VoiceAudition
} from "@story-diff/core";
import {
  ReleaseTagsSchema,
  computeVoiceFingerprint,
  validateContentQaReport,
  validateCoverArtifact,
  validateQaSummaryBindings
} from "@story-diff/media";
import { evaluateProjectTimeline } from "./timeline-service";

const VISUAL_ASSET_KINDS = new Set([
  "original_clip",
  "manga_panel",
  "novel_quote",
  "diagram",
  "ai_visual"
]);

const REQUIRED_RELEASE_FILES = [
  "release/video/final.mp4",
  "release/cover/cover.png",
  "release/cover/cover.meta.json",
  "release/metadata/titles.md",
  "release/metadata/description.md",
  "release/metadata/chapters.md",
  "release/metadata/tags.json",
  "release/metadata/bilibili/title.txt",
  "release/metadata/bilibili/description.md",
  "release/metadata/bilibili/tags.txt",
  "release/metadata/bilibili/chapters.md",
  "release/metadata/bilibili/upload-checklist.md",
  "release/sources/sources.md",
  "release/sources/license-report.json",
  "release/qa/qa-report.json",
  "release/project-snapshot.zip"
];

function normalizeNarrationText(text: string): string {
  return text.replace(/\s+/g, "");
}

async function hasZipSignature(filePath: string): Promise<boolean> {
  const handle = await open(filePath, "r");
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, 4, 0);
    if (bytesRead < 4) return false;
    return (
      (header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04) ||
      (header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x05 && header[3] === 0x06) ||
      (header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x07 && header[3] === 0x08)
    );
  } finally {
    await handle.close();
  }
}

export async function validateStageSemantics(
  projectDir: string,
  stage: StageId,
  artifact: unknown
): Promise<QaIssue[]> {
  if (stage === "research") {
    const notes = ResearchNotesSchema.parse(artifact);
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    ).catch(() => null);
    return validateResearchNotes(notes, evidence);
  }

  if (stage === "diff_matrix") {
    const manifest = await readJsonFile(
      path.join(projectDir, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    );
    const evidenceIssues = validateEvidenceStore(evidence, manifest);
    const matrix = DiffMatrixSchema.parse(artifact);
    return [...evidenceIssues, ...validateDiffMatrix(matrix, evidence)];
  }

  if (stage === "plan") {
    const plan = EpisodePlanSchema.parse(artifact);
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    );
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    const sourceManifest = await readJsonFile(
      path.join(projectDir, "sources/source-manifest.json"),
      SourceManifestSchema
    ).catch(() => null);
    return validateEpisodePlan(plan, evidence, config, sourceManifest);
  }

  if (stage === "script") {
    const script = ScriptSchema.parse(artifact);
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    );
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    const plan = await readJsonFile(
      path.join(projectDir, "creative/plan.json"),
      EpisodePlanSchema
    );
    const selectedOption = plan.options.find(
      (option) => option.id === plan.selectedOptionId
    );
    return auditScript(script, evidence, config, {
      expectedDurationSeconds: selectedOption?.estimatedSeconds,
      plan
    }).issues;
  }

  if (stage === "storyboard") {
    const storyboard = StoryboardSchema.parse(artifact);
    const script = await readJsonFile(
      path.join(projectDir, "creative/script.json"),
      ScriptSchema
    );
    const evidence = await readJsonFile(
      path.join(projectDir, "analysis/evidence.json"),
      EvidenceStoreSchema
    );
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    return validateStoryboard(storyboard, script, evidence, config);
  }

  if (stage === "assets") {
    const manifest = AssetManifestSchema.parse(artifact);
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    const storyboard = await readJsonFile(
      path.join(projectDir, "creative/storyboard.json"),
      StoryboardSchema
    );
    const issues = validateAudioLicenses(manifest, config);
    for (const missing of manifest.missing) {
      const warning = missing.severity === "warning";
      issues.push({
        code: warning ? "missing_audio" : "missing_asset",
        severity: warning ? "warning" : "error",
        message: `镜头 ${missing.shotId} 缺少素材: ${missing.reason}`,
        stage: "assets"
      });
    }
    for (const asset of manifest.assets) {
      const absolutePath = path.resolve(projectDir, asset.path);
      const relative = path.relative(projectDir, absolutePath);
      if (
        !relative ||
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      ) {
        issues.push({
          code: "asset_path_outside_project",
          severity: "error",
          message: `素材 ${asset.id} 路径超出项目目录: ${asset.path}`,
          stage: "assets"
        });
        continue;
      }
      const fileInfo = await stat(absolutePath).catch(() => null);
      if (!fileInfo?.isFile()) {
        issues.push({
          code: "asset_file_missing",
          severity: "error",
          message: `素材 ${asset.id} 文件不存在: ${asset.path}`,
          stage: "assets"
        });
        continue;
      }
      const actualHash = await sha256File(absolutePath);
      if (actualHash !== asset.sha256) {
        issues.push({
          code: "asset_hash_mismatch",
          severity: "error",
          message: `素材 ${asset.id} 哈希与清单不一致: ${asset.path}`,
          stage: "assets"
        });
      }
    }
    for (const shot of storyboard.shots) {
      if (shot.visual.type === "chapter_card") continue;
      if (!manifest.assets.some(
        (asset) => asset.shotId === shot.id && VISUAL_ASSET_KINDS.has(asset.kind)
      )) {
        issues.push({
          code: "missing_asset",
          severity: "error",
          message: `镜头 ${shot.id} 没有任何已登记素材`,
          stage: "assets"
        });
      }
    }
    return issues;
  }

  if (stage === "voiceover") {
    const root = path.resolve(projectDir);
    const timing = VoiceTimingSchema.parse(artifact);
    const script = await readJsonFile(
      path.join(projectDir, "creative/script.json"),
      ScriptSchema
    );
    const beatById = new Map(script.beats.map((beat) => [beat.id, beat]));
    const config = await readJsonFile(
      path.join(root, "config.effective.json"),
      EffectiveConfigSchema
    );
    const issues: QaIssue[] = [];
    if (config.voice.auditionRequired) {
      const fingerprint = await computeVoiceFingerprint(root, config);
      let audition: VoiceAudition | null = null;
      try {
        audition = await readJsonFile(
          path.join(root, "assets/voice/audition.json"),
          VoiceAuditionSchema
        );
      } catch {
        issues.push({
          code: "voice_audition_missing",
          severity: "error",
          message: "缺少配音试听 assets/voice/audition.json",
          stage: "voiceover"
        });
      }
      if (audition) {
        if (audition.status !== "approved") {
          issues.push({
            code: "voice_audition_not_approved",
            severity: "error",
            message: `配音试听状态为 ${audition.status}，必须由用户确认后批准`,
            stage: "voiceover"
          });
        }
        if (audition.voiceFingerprint !== fingerprint) {
          issues.push({
            code: "voice_audition_stale",
            severity: "error",
            message: "配音配置或参考音频已变化，试听结果需要重新生成并确认",
            stage: "voiceover"
          });
        }
      }
      if (timing.voiceFingerprint !== fingerprint) {
        issues.push({
          code: "voice_fingerprint_mismatch",
          severity: "error",
          message: "配音时间轴缺少当前音色的 voiceFingerprint",
          stage: "voiceover"
        });
      }
    }
    const expectedBeatIds = [...script.beats]
      .sort((left, right) => left.order - right.order)
      .map((beat) => beat.id);
    const expectedBeatIdSet = new Set(expectedBeatIds);
    const seenSegmentIds = new Set<string>();
    const seenBeatIds = new Set<string>();

    for (const segment of timing.segments) {
      if (seenSegmentIds.has(segment.id)) {
        issues.push({
          code: "duplicate_voice_segment_id",
          severity: "error",
          message: `配音分段编号重复: ${segment.id}`,
          stage: "voiceover"
        });
      }
      seenSegmentIds.add(segment.id);

      if (seenBeatIds.has(segment.beatId)) {
        issues.push({
          code: "duplicate_voice_segment",
          severity: "error",
          message: `脚本段存在重复配音: ${segment.beatId}`,
          stage: "voiceover"
        });
      }
      seenBeatIds.add(segment.beatId);

      if (!expectedBeatIdSet.has(segment.beatId)) {
        issues.push({
          code: "unexpected_voice_segment",
          severity: "error",
          message: `配音分段引用了不存在的脚本段: ${segment.beatId}`,
          stage: "voiceover"
        });
      }
      const expectedBeat = beatById.get(segment.beatId);
      if (
        expectedBeat &&
        normalizeNarrationText(segment.text) !==
          normalizeNarrationText(expectedBeat.text)
      ) {
        issues.push({
          code: "voice_text_mismatch",
          severity: "error",
          message: `配音分段 ${segment.beatId} 的文本与当前脚本不一致`,
          stage: "voiceover"
        });
      }
      if (segment.status !== "ok") {
        issues.push({
          code: "voice_failed",
          severity: "error",
          message: `配音失败: ${segment.beatId}`,
          stage: "voiceover"
        });
      } else {
        if (config.voice.auditionRequired && !segment.inputHash) {
          issues.push({
            code: "voice_input_hash_missing",
            severity: "error",
            message: `配音分段 ${segment.beatId} 缺少 inputHash，无法支持增量复用`,
            stage: "voiceover"
          });
        }
        if (!segment.sha256) {
          issues.push({
            code: "voice_hash_missing",
            severity: "error",
            message: `配音分段 ${segment.beatId} 缺少 SHA-256 摘要`,
            stage: "voiceover"
          });
        }
        const absolutePath = path.resolve(root, segment.path);
        const relative = path.relative(root, absolutePath);
        if (
          !relative ||
          relative === ".." ||
          relative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relative)
        ) {
          issues.push({
            code: "voice_path_outside_project",
            severity: "error",
            message: `配音分段 ${segment.beatId} 路径超出项目目录: ${segment.path}`,
            stage: "voiceover"
          });
        } else {
          const fileInfo = await stat(absolutePath).catch(() => null);
          if (!fileInfo?.isFile()) {
            issues.push({
              code: "voice_file_missing",
              severity: "error",
              message: `配音分段 ${segment.beatId} 文件不存在: ${segment.path}`,
              stage: "voiceover"
            });
          } else if (segment.sha256) {
            const actualHash = await sha256File(absolutePath).catch(() => null);
            if (actualHash === null) {
              issues.push({
                code: "voice_file_missing",
                severity: "error",
                message: `配音分段 ${segment.beatId} 文件无法读取: ${segment.path}`,
                stage: "voiceover"
              });
            } else if (actualHash !== segment.sha256) {
              issues.push({
                code: "voice_hash_mismatch",
                severity: "error",
                message: `配音分段 ${segment.beatId} 的 SHA-256 与配音文件不一致`,
                stage: "voiceover"
              });
            }
          }
        }
      }
    }

    for (const beatId of expectedBeatIds) {
      if (!seenBeatIds.has(beatId)) {
        issues.push({
          code: "missing_voice_segment",
          severity: "error",
          message: `缺少脚本段配音: ${beatId}`,
          stage: "voiceover"
        });
      }
    }

    const actualBeatIds = timing.segments.map((segment) => segment.beatId);
    const sameBeatSet = actualBeatIds.length === expectedBeatIds.length &&
      new Set(actualBeatIds).size === actualBeatIds.length &&
      actualBeatIds.every((beatId) => expectedBeatIdSet.has(beatId));
    if (sameBeatSet && actualBeatIds.some((beatId, index) => beatId !== expectedBeatIds[index])) {
      issues.push({
        code: "voice_segment_order",
        severity: "error",
        message: "配音分段顺序与脚本段顺序不一致",
        stage: "voiceover"
      });
    }

    let cursor = 0;
    for (const segment of timing.segments) {
      if (segment.status !== "ok") continue;
      if (Math.abs(segment.startSeconds - cursor) > 0.001) {
        issues.push({
          code: "voice_timing_gap",
          severity: "error",
          message: `配音分段 ${segment.beatId} 的起始时间不连续`,
          stage: "voiceover"
        });
      }
      if (Math.abs(segment.durationSeconds - (segment.endSeconds - segment.startSeconds)) > 0.001) {
        issues.push({
          code: "voice_duration_mismatch",
          severity: "error",
          message: `配音分段 ${segment.beatId} 的时长与起止时间不一致`,
          stage: "voiceover"
        });
      }
      cursor = segment.endSeconds;
    }
    if (Math.abs(timing.totalDurationSeconds - cursor) > 0.001) {
      issues.push({
        code: "voice_total_duration_mismatch",
        severity: "error",
        message: "配音总时长与有效分段结束时间不一致",
        stage: "voiceover"
      });
    }
    return issues;
  }

  if (stage === "cover") {
    const artifactPath = typeof artifact === "string"
      ? artifact
      : "render/cover.png";
    return validateCoverArtifact(projectDir, artifactPath);
  }

  if (stage === "subtitles") {
    const subtitles = SubtitleFileSchema.parse(artifact);
    const timing = await readJsonFile(
      path.join(projectDir, "assets/voice-timing.json"),
      VoiceTimingSchema
    );
    const config = await readJsonFile(
      path.join(projectDir, "config.effective.json"),
      EffectiveConfigSchema
    );
    const issues = validateSubtitles(subtitles, timing, config);
    for (const segment of timing.segments) {
      if (segment.status !== "ok") {
        issues.push({
          code: "voice_failed",
          severity: "error",
          message: `配音失败: ${segment.beatId}`,
          stage: "subtitles"
        });
      }
    }
    return issues;
  }

  if (stage === "timeline") {
    const timeline = TimelineSchema.parse(artifact);
    const evaluated = await evaluateProjectTimeline(projectDir, timeline);
    return evaluated.report.issues;
  }

  if (stage === "release_qa") {
    const root = path.resolve(projectDir);
    const report = QaReportSchema.parse(artifact);
    const issues: QaIssue[] = [];
    const pushIssue = (code: string, message: string) => {
      const key = `${code}|release_qa|${message}`;
      if (!issues.some(
        (issue) => `${issue.code}|${issue.stage ?? ""}|${issue.message}` === key
      )) {
        issues.push({
          code,
          severity: "error",
          message,
          stage: "release_qa"
        });
      }
    };
    if (report.phase !== "postrender") {
      pushIssue(
        "release_qa_wrong_phase",
        "发布质检报告必须是 postrender 阶段"
      );
    }
    if (
      !report.passed ||
      report.issues.some((issue) => issue.severity === "error")
    ) {
      pushIssue(
        "release_qa_failed",
        "成片质检未通过，不能完成发布阶段"
      );
    }

    const config = await readJsonFile(
      path.join(root, "config.effective.json"),
      EffectiveConfigSchema
    );
    if (config.qa.requireContentReview) {
      issues.push(...await validateContentQaReport(root, config));
    }
    const requiredFiles = [
      ...REQUIRED_RELEASE_FILES,
      ...config.subtitles.formats.map((format) => `release/subtitles/final.${format}`)
    ];
    const existingFiles = new Set<string>();
    for (const relativePath of requiredFiles) {
      const fileInfo = await stat(path.join(root, relativePath)).catch(() => null);
      if (!fileInfo?.isFile()) {
        pushIssue(
          "release_file_missing",
          `发布包缺少 ${relativePath}`
        );
      } else {
        existingFiles.add(relativePath);
      }
    }

    let sourceQa: QaReport | null = null;
    const sourceQaPath = path.join(root, "reports/qa-report.json");
    const sourceQaInfo = await stat(sourceQaPath).catch(() => null);
    if (!sourceQaInfo?.isFile()) {
      pushIssue(
        "release_qa_report_invalid",
        "缺少源 QA 报告 reports/qa-report.json"
      );
    } else {
      try {
        sourceQa = await readJsonFile(sourceQaPath, QaReportSchema);
      } catch {
        pushIssue(
          "release_qa_report_invalid",
          "源 QA 报告 reports/qa-report.json 无法解析"
        );
      }
    }

    let packagedQa: QaReport | null = null;
    if (existingFiles.has("release/qa/qa-report.json")) {
      const releaseQaPath = path.join(root, "release/qa/qa-report.json");
      try {
        packagedQa = await readJsonFile(releaseQaPath, QaReportSchema);
      } catch {
        pushIssue(
          "release_qa_report_invalid",
          "发布包中的 QA 报告无法读取"
        );
      }
      if (
        packagedQa &&
        (
          packagedQa.phase !== "postrender" ||
          !packagedQa.passed ||
          packagedQa.issues.some((issue) => issue.severity === "error")
        )
      ) {
        pushIssue(
          "release_qa_report_invalid",
          "发布包中的 QA 报告未通过或无法读取"
        );
      }
    }

    const qaMismatch =
      (sourceQa !== null && !isDeepStrictEqual(sourceQa, report)) ||
      (packagedQa !== null && !isDeepStrictEqual(packagedQa, report)) ||
      (
        sourceQa !== null &&
        packagedQa !== null &&
        !isDeepStrictEqual(sourceQa, packagedQa)
      );
    if (qaMismatch) {
      pushIssue(
        "release_qa_report_mismatch",
        "源 QA 报告与打包 QA 报告不一致"
      );
    }

    if (existingFiles.has("release/metadata/tags.json")) {
      try {
        await readJsonFile(
          path.join(root, "release/metadata/tags.json"),
          ReleaseTagsSchema
        );
      } catch {
        pushIssue(
          "release_json_invalid",
          "release/metadata/tags.json 不是有效的字符串数组"
        );
      }
    }

    if (existingFiles.has("release/sources/license-report.json")) {
      try {
        await readJsonFile(
          path.join(root, "release/sources/license-report.json"),
          LicenseReportSchema
        );
      } catch {
        pushIssue(
          "release_json_invalid",
          "release/sources/license-report.json 不符合许可证报告结构"
        );
      }
    }

    const qaForBindings = sourceQa ?? report;
    const bindingIssues = await validateQaSummaryBindings({
      qa: qaForBindings,
      stage: "release_qa",
      bindings: [
        {
          label: "release/video/final.mp4",
          filePath: path.join(root, "release/video/final.mp4"),
          sha256Metric: "videoSha256",
          bytesMetric: "videoBytes",
          requiresSummary: true
        },
        {
          label: "release/cover/cover.png",
          filePath: path.join(root, "release/cover/cover.png"),
          sha256Metric: "coverSha256",
          bytesMetric: "coverBytes",
          requiresSummary: true
        },
        {
          label: "render/final.mp4",
          filePath: path.join(root, "render/final.mp4"),
          sha256Metric: "videoSha256",
          bytesMetric: "videoBytes",
          requiresSummary: true
        },
        {
          label: "render/cover.png",
          filePath: path.join(root, "render/cover.png"),
          sha256Metric: "coverSha256",
          bytesMetric: "coverBytes",
          requiresSummary: true
        },
        {
          label: "render/timeline.json",
          filePath: path.join(root, "render/timeline.json"),
          sha256Metric: "timelineSha256",
          requiresSummary: false
        },
        {
          label: "render/props.json",
          filePath: path.join(root, "render/props.json"),
          sha256Metric: "propsSha256",
          requiresSummary: false
        }
      ]
    });
    for (const issue of bindingIssues) {
      pushIssue(issue.code, issue.message);
    }

    if (existingFiles.has("release/project-snapshot.zip")) {
      const snapshotPath = path.join(root, "release/project-snapshot.zip");
      const snapshotInfo = await stat(snapshotPath).catch(() => null);
      if (!snapshotInfo?.isFile() || snapshotInfo.size === 0) {
        pushIssue(
          "release_snapshot_invalid",
          "release/project-snapshot.zip 为空或不可读取"
        );
      } else {
        const zipSignatureValid = await hasZipSignature(snapshotPath).catch(() => false);
        if (!zipSignatureValid) {
          pushIssue(
            "release_snapshot_invalid",
            "release/project-snapshot.zip 不是有效的 ZIP 文件"
          );
        }
      }
    }
    return issues;
  }

  return [];
}
