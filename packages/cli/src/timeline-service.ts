import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import {
  AssetManifestSchema,
  EffectiveConfigSchema,
  EpisodePlanSchema,
  EvidenceStoreSchema,
  QaReportSchema,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema,
  buildTimeline,
  readJsonFile,
  validatePreRender,
  validateTimelineAssetIntegrity,
  writeJsonAtomic,
  type QaIssue,
  type QaReport,
  type Timeline,
  type TimelineBuildInput
} from "@story-diff/core";

export function mergeQaIssues(...groups: QaIssue[][]): QaIssue[] {
  const merged = new Map<string, QaIssue>();
  for (const issue of groups.flat()) {
    const key = `${issue.code}|${issue.stage ?? ""}|${issue.message}`;
    const existing = merged.get(key);
    if (!existing || (existing.severity === "warning" && issue.severity === "error")) {
      merged.set(key, issue);
    }
  }
  return [...merged.values()];
}

async function loadTimelineInputs(projectDir: string): Promise<TimelineBuildInput> {
  const root = path.resolve(projectDir);
  const [config, script, storyboard, voiceTiming, subtitles, assets, evidence, sourceManifest, plan] = await Promise.all([
    readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema),
    readJsonFile(path.join(root, "creative/script.json"), ScriptSchema),
    readJsonFile(path.join(root, "creative/storyboard.json"), StoryboardSchema),
    readJsonFile(path.join(root, "assets/voice-timing.json"), VoiceTimingSchema),
    readJsonFile(path.join(root, "assets/subtitles.json"), SubtitleFileSchema),
    readJsonFile(path.join(root, "assets/asset-manifest.json"), AssetManifestSchema),
    readJsonFile(path.join(root, "analysis/evidence.json"), EvidenceStoreSchema),
    readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    ).catch(() => null),
    readJsonFile(path.join(root, "creative/plan.json"), EpisodePlanSchema)
      .catch(() => null)
  ]);
  const selectedOption = plan?.options.find(
    (option) => option.id === plan.selectedOptionId
  );
  return {
    config,
    script,
    storyboard,
    voiceTiming,
    subtitles,
    assets,
    evidence,
    expectedDurationSeconds: selectedOption?.estimatedSeconds,
    hasAnimeSource: sourceManifest?.sources.some(
      (source) => source.kind === "anime_video"
    ) ?? false
  };
}

export async function evaluateProjectTimeline(
  projectDir: string,
  persistedTimeline?: Timeline
): Promise<{ timeline: Timeline; report: QaReport }> {
  const input = await loadTimelineInputs(projectDir);
  const built = buildTimeline(input);
  const preRender = validatePreRender({
    timeline: built.timeline,
    script: input.script,
    evidence: input.evidence,
    assets: input.assets,
    voiceTiming: input.voiceTiming,
    subtitles: input.subtitles,
    config: input.config,
    expectedDurationSeconds: input.expectedDurationSeconds,
    hasAnimeSource: input.hasAnimeSource
  });
  const integrityIssues = await validateTimelineAssetIntegrity({
    projectDir,
    timeline: built.timeline,
    assets: input.assets,
    voiceTiming: input.voiceTiming
  });
  const groups: QaIssue[][] = [built.issues, preRender.issues, integrityIssues];
  if (persistedTimeline && !isDeepStrictEqual(persistedTimeline, built.timeline)) {
    groups.push([{
      code: "timeline_mismatch",
      severity: "error",
      message: "已保存的时间轴与源产物重算结果不一致",
      stage: "timeline"
    }]);
  }
  const issues = mergeQaIssues(...groups);
  const report = QaReportSchema.parse({
    ...preRender,
    passed: issues.every((issue) => issue.severity !== "error"),
    issues
  });
  return { timeline: built.timeline, report };
}

export async function buildProjectTimeline(
  projectDir: string
): Promise<{ timeline: Timeline; report: QaReport }> {
  const root = path.resolve(projectDir);
  const evaluated = await evaluateProjectTimeline(root);
  await writeJsonAtomic(
    path.join(root, "render/timeline.json"),
    evaluated.timeline,
    TimelineSchema
  );
  await writeJsonAtomic(
    path.join(root, "reports/prerender-qa.json"),
    evaluated.report,
    QaReportSchema
  );
  return evaluated;
}
