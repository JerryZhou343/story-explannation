#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Command, Help } from "commander";
import {
  approveProjectGate,
  completeProjectStage,
  initProject,
  reconfigureProject,
  recordProjectStageFailure,
  readProject,
  validateProjectStage
} from "./project-service";
import { installSkills } from "./install-skills";
import { buildProjectTimeline } from "./timeline-service";
import {
  addAudioAsset,
  buildClipCandidates,
  buildReleasePackage,
  cutClip,
  indexProjectMedia,
  materializeAssets,
  probeMedia,
  prepareRenderProps,
  runPostRenderQa,
  renderCover,
  renderVideo,
  scanSources,
  synthesizeVoiceover,
  writeSubtitleFiles,
  type ClipTranscriptSegment
} from "@story-diff/media";
import {
  canStartStage,
  QaReportSchema,
  readJsonFile,
  ScriptSchema,
  SourceManifestSchema,
  TimelineSchema,
  TranscriptIndexSchema,
  writeJsonAtomic
} from "@story-diff/core";
import type { GateId, StageId } from "@story-diff/core";

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

function parsePositiveInteger(raw: string, optionName: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  return parsed;
}

function parseNonNegativeSeconds(raw: string, optionName: string): number {
  if (raw.trim().length === 0) {
    throw new Error(`${optionName} must be a finite non-negative number`);
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${optionName} must be a finite non-negative number`);
  }
  return parsed;
}

function resolveInsideProject(root: string, relativePath: string): string {
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(`Output path must stay inside project directory: ${relativePath}`);
  }
  return resolved;
}

function resolveInsideAssets(root: string, relativePath: string): string {
  const resolved = resolveInsideProject(root, relativePath);
  const assetsRoot = path.resolve(root, "assets");
  const relativeToAssets = path.relative(assetsRoot, resolved);
  if (
    !relativeToAssets ||
    relativeToAssets === ".." ||
    relativeToAssets.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeToAssets)
  ) {
    throw new Error(`Output path must stay inside project assets directory: ${relativePath}`);
  }
  return resolved;
}

const program = new Command();
program.name("story-diff").description("Story diff video production CLI");
program.configureHelp({
  subcommandTerm(command) {
    return Help.prototype.subcommandTerm.call(this, command).replace(" [options]", "");
  }
});

program.command("init <projectDir>")
  .requiredOption("--work <title>", "work title")
  .requiredOption("--scope <scope>", "episode or arc")
  .option("--scope-label <label>", "human-readable scope")
  .option("--config <file>", "JSON config overrides")
  .option("--force", "overwrite an existing project")
  .action(async (projectDir, options) => {
    if (options.scope !== "episode" && options.scope !== "arc") {
      throw new Error("--scope must be episode or arc");
    }
    const configOverrides = options.config
      ? JSON.parse(await readFile(options.config, "utf8"))
      : {};
    const result = await initProject({
      projectDir,
      workTitle: options.work,
      scope: options.scope,
      scopeLabel: options.scopeLabel,
      configOverrides,
      force: options.force
    });
    console.log(`Initialized ${result.project.projectId}`);
  });

program.command("intake <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const manifest = await scanSources(root);
    await writeJsonAtomic(
      path.join(root, "sources/source-manifest.json"),
      manifest,
      SourceManifestSchema
    );
    console.log(`Indexed ${manifest.sources.length} sources, ${manifest.gaps.length} gaps`);
  });

program.command("index-media <projectDir>")
  .action(async (projectDir) => {
    const manifest = await indexProjectMedia(projectDir);
    console.log(`Indexed media metadata for ${manifest.sources.length} sources`);
  });

program.command("find-clips <projectDir>")
  .requiredOption("--query <text>", "search query")
  .option("--limit <number>", "max candidates", "5")
  .option("--source <sourceId>", "filter to a single anime source")
  .action(async (projectDir, options) => {
    const limit = parsePositiveInteger(options.limit, "--limit");
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const manifest = await readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    let segments: ClipTranscriptSegment[] = [];
    try {
      segments = (await readJsonFile(
        path.join(root, "analysis/source-index/transcript.json"),
        TranscriptIndexSchema
      )).segments;
    } catch (error) {
      if (!isMissingFileError(error)) throw error;
    }
    const animeSources = manifest.sources.filter(
      (source) =>
        source.kind === "anime_video" &&
        (options.source === undefined || source.id === options.source)
    );
    if (options.source !== undefined && animeSources.length === 0) {
      throw new Error(`Unknown anime source: ${options.source}`);
    }
    const sources = await Promise.all(animeSources.map(async (source) => {
      const inputPath = path.join(root, source.relativePath);
      const metadata = await probeMedia(inputPath);
      return {
        id: source.id,
        inputPath,
        durationSeconds: metadata.durationSeconds
      };
    }));
    const candidates = await buildClipCandidates({
      sources,
      segments,
      query: options.query,
      minSeconds: project.config.clips.minSeconds,
      maxSeconds: project.config.clips.maxSeconds,
      limit,
      projectDir: root
    });
    console.log(JSON.stringify(candidates, null, 2));
  });

program.command("cut-clip <projectDir>")
  .requiredOption("--source <sourceId>", "source id")
  .requiredOption("--start <seconds>", "start time")
  .requiredOption("--end <seconds>", "end time")
  .requiredOption("--output <relativePath>", "output path inside project assets/")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const outputPath = resolveInsideAssets(root, options.output);
    const startSeconds = parseNonNegativeSeconds(options.start, "--start");
    const endSeconds = parseNonNegativeSeconds(options.end, "--end");
    if (endSeconds <= startSeconds) {
      throw new Error("--end must exceed --start");
    }
    const project = await readProject(root);
    const manifest = await readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    );
    const source = manifest.sources.find((item) => item.id === options.source);
    if (!source) {
      throw new Error(`Unknown source: ${options.source}`);
    }
    if (source.kind !== "anime_video") {
      throw new Error(`Source ${options.source} is not an anime video`);
    }
    const duration = endSeconds - startSeconds;
    if (duration < project.config.clips.minSeconds || duration > project.config.clips.maxSeconds) {
      throw new Error("Clip duration violates project clip policy");
    }
    await cutClip({
      inputPath: path.join(root, source.relativePath),
      startSeconds,
      endSeconds,
      outputPath
    });
    console.log(`Wrote ${options.output}`);
  });

program.command("build-assets <projectDir>")
  .action(async (projectDir) => {
    const manifest = await materializeAssets(projectDir);
    console.log(`Built ${manifest.assets.length} assets; missing ${manifest.missing.length}`);
    for (const missing of manifest.missing) {
      const level = missing.severity === "warning" ? "warning" : "error";
      console.error(`[${level}] ${missing.shotId}: ${missing.reason}`);
    }
    if (manifest.missing.some((item) => item.severity !== "warning")) process.exitCode = 1;
  });

program.command("add-audio <projectDir>")
  .requiredOption("--shot <shotId>", "shot id")
  .requiredOption("--url <url>", "source URL")
  .requiredOption("--title <title>", "audio title")
  .requiredOption("--author <author>", "audio author")
  .requiredOption("--license <licenseId>", "license id")
  .requiredOption("--attribution <text>", "attribution text")
  .option("--ext <extension>", "file extension", "mp3")
  .action(async (projectDir, options) => {
    const manifest = await addAudioAsset(projectDir, {
      shotId: options.shot,
      url: options.url,
      title: options.title,
      author: options.author,
      licenseId: options.license,
      attributionText: options.attribution,
      extension: options.ext
    });
    console.log(`Registered audio asset; total assets: ${manifest.assets.length}`);
  });

program.command("voiceover <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const script = await readJsonFile(
      path.join(root, "creative/script.json"),
      ScriptSchema
    );
    const timing = await synthesizeVoiceover({
      projectDir: root,
      script,
      config: project.config
    });
    const failures = timing.segments.filter((segment) => segment.status === "failed");
    if (failures.length > 0) {
      for (const failure of failures) {
        console.error(`${failure.beatId}: ${failure.error}`);
      }
      process.exitCode = 1;
    } else {
      console.log(`Generated ${timing.segments.length} voice segments`);
    }
  });

program.command("subtitles <projectDir>")
  .action(async (projectDir) => {
    const file = await writeSubtitleFiles(projectDir);
    console.log(`Generated ${file.cues.length} subtitle cues`);
  });

program.command("timeline <projectDir>")
  .action(async (projectDir) => {
    const { timeline, report } = await buildProjectTimeline(projectDir);
    const errors = report.issues.filter((issue) => issue.severity === "error");
    if (errors.length > 0) {
      for (const issue of errors) {
        console.error(`${issue.code}: ${issue.message}`);
      }
      process.exitCode = 1;
      return;
    }
    console.log(
      `Built timeline: ${timeline.shots.length} shots, ${timeline.durationSeconds.toFixed(2)}s; pre-render QA passed`
    );
  });

program.command("render <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    if (!canStartStage(project.state, "render")) {
      throw new Error(
        "Render stage is blocked: complete the timeline stage and approve the render gate first"
      );
    }
    await prepareRenderProps(root);
    await renderVideo({ projectDir: root });
    await renderCover({ projectDir: root });
    console.log("Rendered render/final.mp4 and render/cover.png");
  });

program.command("postrender-qa <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const timeline = await readJsonFile(
      path.join(root, "render/timeline.json"),
      TimelineSchema
    );
    const report = await runPostRenderQa({
      videoPath: path.join(root, "render/final.mp4"),
      config: project.config,
      timeline,
      contactSheetPath: path.join(root, "reports/contact-sheet.png"),
      coverPath: path.join(root, "render/cover.png"),
      timelinePath: path.join(root, "render/timeline.json"),
      propsPath: path.join(root, "render/props.json")
    });
    await writeJsonAtomic(
      path.join(root, "reports/postrender-qa.json"),
      report,
      QaReportSchema
    );
    await writeJsonAtomic(
      path.join(root, "reports/qa-report.json"),
      report,
      QaReportSchema
    );
    for (const issue of report.issues.filter((item) => item.severity === "warning")) {
      console.warn(`[warning] ${issue.code}: ${issue.message}`);
    }
    if (!report.passed) {
      for (const issue of report.issues.filter((item) => item.severity === "error")) {
        console.error(`${issue.code}: ${issue.message}`);
      }
      process.exitCode = 1;
      return;
    }
    console.log(
      `Post-render QA passed (${String(report.metrics.integratedLoudnessLufs)} LUFS)`
    );
  });

program.command("package <projectDir>")
  .action(async (projectDir) => {
    await buildReleasePackage(path.resolve(projectDir));
    console.log("Release package created");
  });

program.command("status <projectDir>")
  .option("--json", "print JSON")
  .action(async (projectDir, options) => {
    const project = await readProject(projectDir);
    if (options.json) {
      console.log(JSON.stringify(project, null, 2));
      return;
    }
    for (const [stage, record] of Object.entries(project.state.stages)) {
      console.log(`${stage.padEnd(12)} ${record.status.padEnd(12)} rev=${record.revision}`);
    }
    for (const [gate, record] of Object.entries(project.state.gates)) {
      console.log(`gate:${gate.padEnd(8)} ${record.status}`);
    }
  });

program.command("validate <projectDir>")
  .requiredOption("--stage <stage>", "stage id")
  .action(async (projectDir, options) => {
    const result = await validateProjectStage(projectDir, options.stage as StageId);
    console.log(`Valid ${result.relativePath} (${result.hash})`);
  });

program.command("complete <projectDir> <stage>")
  .option("--artifact <path>", "artifact path, repeatable", (value, previous: string[]) => [...previous, value], [])
  .action(async (projectDir, stage, options) => {
    const next = await completeProjectStage(projectDir, stage as StageId, options.artifact);
    console.log(`Completed ${stage} at revision ${next.stages[stage as StageId].revision}`);
  });

program.command("reconfigure <projectDir>")
  .action(async (projectDir) => {
    await reconfigureProject(projectDir);
    console.log("Effective configuration updated");
  });

program.command("gate <projectDir> <gate>")
  .requiredOption("--approve", "approve the current stage revision")
  .action(async (projectDir, gate) => {
    const next = await approveProjectGate(projectDir, gate as GateId);
    console.log(`Gate ${gate} is ${next.gates[gate as GateId].status}`);
  });

program.command("fail <projectDir> <stage>")
  .requiredOption("--message <message>", "failure reason")
  .action(async (projectDir, stage, options) => {
    const next = await recordProjectStageFailure(
      projectDir,
      stage as StageId,
      options.message
    );
    const record = next.stages[stage as StageId];
    console.log(`Recorded failure for ${stage}: ${record.status} (attempt ${record.retryCount})`);
  });

program.command("install")
  .option("--codex-home <dir>", "Codex home", path.join(os.homedir(), ".codex"))
  .option("--config-dir <dir>", "config directory", path.join(os.homedir(), ".config/story-diff-video"))
  .option("--force", "replace symlinks that point to another checkout")
  .action(async (options) => {
    const installed = await installSkills({
      repoRoot: process.cwd(),
      codexHome: options.codexHome,
      configDir: options.configDir,
      force: options.force
    });
    console.log(`Installed skills: ${installed.join(", ")}`);
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
