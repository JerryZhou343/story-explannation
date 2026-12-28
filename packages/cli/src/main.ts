#!/usr/bin/env node
import { readFile, stat } from "node:fs/promises";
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
  approveVoiceAudition,
  buildClipCandidates,
  buildReleasePackage,
  createVoiceAudition,
  cutClip,
  generateCover,
  indexProjectMedia,
  materializeAssets,
  probeMedia,
  prepareRenderProps,
  prepareContentQa,
  recordContentQa,
  runPostRenderQa,
  renderVideo,
  scanSources,
  synthesizeVoiceover,
  writeSubtitleFiles,
  type ClipTranscriptSegment
} from "@story-diff/media";
import {
  GATE_STAGE,
  STAGE_DEPENDENCIES,
  STAGE_ORDER,
  canStartStage,
  estimateStoryDuration,
  isGateValid,
  QaReportSchema,
  readJsonFile,
  ScriptSchema,
  sha256File,
  SourceManifestSchema,
  TimelineSchema,
  TranscriptIndexSchema,
  writeJsonAtomic
} from "@story-diff/core";
import type { GateId, ProjectState, StageId } from "@story-diff/core";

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

function stageDependsOn(
  candidate: StageId,
  dependency: StageId,
  seen = new Set<StageId>()
): boolean {
  if (seen.has(candidate)) return false;
  seen.add(candidate);
  return STAGE_DEPENDENCIES[candidate].some(
    (item) => item === dependency || stageDependsOn(item, dependency, seen)
  );
}

function nextActionHint(state: ProjectState, projectDir: string): string {
  const stages = STAGE_ORDER.filter((stage) => stage !== "init");
  for (const stage of stages) {
    const record = state.stages[stage];
    if (record.status !== "complete") {
      if (!canStartStage(state, stage)) {
        for (const [gate, gateStage] of Object.entries(GATE_STAGE) as Array<[GateId, StageId]>) {
          const gateIsPrerequisite =
            gateStage === stage || stageDependsOn(stage, gateStage);
          if (gateIsPrerequisite && !isGateValid(state, gate)) {
            return `Gate ${gate} is pending. Run: npm run story-diff -- gate ${projectDir} ${gate} --approve`;
          }
        }
        const blockedDependency = STAGE_DEPENDENCIES[stage].find(
          (dependency) => state.stages[dependency].status !== "complete"
        );
        if (blockedDependency) {
          return `Stage ${stage} is blocked by ${blockedDependency}. Complete that dependency first.`;
        }
        return `Stage ${stage} is blocked by an invalidated gate or stale upstream artifact.`;
      }
      return `Next: run the ${stage} workflow, validate its artifacts, then: npm run story-diff -- complete ${projectDir} ${stage}`;
    }

    const gate = (Object.entries(GATE_STAGE) as Array<[GateId, StageId]>)
      .find(([, gateStage]) => gateStage === stage)?.[0];
    if (gate && !isGateValid(state, gate)) {
      return `Next: review and approve ${gate}. Run: npm run story-diff -- gate ${projectDir} ${gate} --approve`;
    }
  }
  return "All stages are complete. Review the release package and upload manually; automatic publishing is disabled.";
}

async function diffProjectArtifacts(
  state: ProjectState,
  projectDir: string
): Promise<{
  changed: Array<{ stage: StageId; path: string; recorded: string; actual: string | null }>;
  affectedStages: StageId[];
}> {
  const changed: Array<{
    stage: StageId;
    path: string;
    recorded: string;
    actual: string | null;
  }> = [];
  for (const stage of STAGE_ORDER) {
    const record = state.stages[stage];
    for (const artifactPath of record.artifactPaths) {
      const recorded = record.artifactHashes[artifactPath] ?? "";
      const absolutePath = path.resolve(projectDir, artifactPath);
      const info = await stat(absolutePath).catch(() => null);
      const actual = info?.isFile() ? await sha256File(absolutePath) : null;
      if (actual !== recorded) {
        changed.push({ stage, path: artifactPath, recorded, actual });
      }
    }
  }
  const affected = new Set<StageId>();
  const queue = changed.map((item) => item.stage);
  while (queue.length > 0) {
    const stage = queue.shift()!;
    if (affected.has(stage)) continue;
    affected.add(stage);
    for (const candidate of STAGE_ORDER) {
      if (STAGE_DEPENDENCIES[candidate].includes(stage)) {
        queue.push(candidate);
      }
    }
  }
  return {
    changed,
    affectedStages: STAGE_ORDER.filter((stage) => affected.has(stage))
  };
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

program.command("estimate-duration <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const sourceManifest = await readJsonFile(
      path.join(root, "sources/source-manifest.json"),
      SourceManifestSchema
    ).catch((error: unknown) => {
      if (isMissingFileError(error)) return null;
      throw error;
    });
    const estimate = estimateStoryDuration(project.config, sourceManifest);
    console.log(JSON.stringify(estimate, null, 2));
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
  .option("--shot <shotId>", "shot id")
  .option("--name <name>", "audio asset name")
  .option("--start-beat <beatId>", "first script beat for background music")
  .option("--end-beat <beatId>", "last script beat for background music")
  .option(
    "--volume <volume>",
    "background music volume; defaults to config.audio.backgroundMusicVolume or backgroundMusicDuckedVolume",
    Number
  )
  .option("--fade-in <seconds>", "fade in seconds", Number)
  .option("--fade-out <seconds>", "fade out seconds", Number)
  .option("--duck-under-voice", "duck background music while narration plays")
  .option("--mood <mood>", "background music mood label")
  .requiredOption("--url <url>", "source URL")
  .requiredOption("--title <title>", "audio title")
  .requiredOption("--author <author>", "audio author")
  .requiredOption("--license <licenseId>", "license id")
  .requiredOption("--attribution <text>", "attribution text")
  .option("--ext <extension>", "file extension", "mp3")
  .action(async (projectDir, options) => {
    const hasPlacement = options.startBeat !== undefined ||
      options.endBeat !== undefined ||
      options.volume !== undefined ||
      options.fadeIn !== undefined ||
      options.fadeOut !== undefined ||
      options.duckUnderVoice === true ||
      options.mood !== undefined;
    if (hasPlacement && options.shot) {
      throw new Error("--shot cannot be combined with background music placement options");
    }
    if (hasPlacement && (options.startBeat === undefined ||
      options.endBeat === undefined)) {
      throw new Error("Background music placement requires --start-beat and --end-beat");
    }
    const manifest = await addAudioAsset(projectDir, {
      shotId: options.shot,
      name: options.name,
      ...(hasPlacement ? {
        audioPlacement: {
          startBeatId: options.startBeat,
          endBeatId: options.endBeat,
          ...(options.volume !== undefined ? { volume: options.volume } : {}),
          ...(options.fadeIn !== undefined ? { fadeInSeconds: options.fadeIn } : {}),
          ...(options.fadeOut !== undefined ? { fadeOutSeconds: options.fadeOut } : {}),
          ...(options.duckUnderVoice === true ? { duckUnderVoice: true } : {}),
          ...(options.mood !== undefined ? { mood: options.mood } : {})
        }
      } : {}),
      url: options.url,
      title: options.title,
      author: options.author,
      licenseId: options.license,
      attributionText: options.attribution,
      extension: options.ext
    });
    console.log(`Registered audio asset; total assets: ${manifest.assets.length}`);
  });

program.command("voice-audition <projectDir>")
  .option("--approve", "approve the generated audition after user confirmation")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    if (options.approve) {
      const audition = await approveVoiceAudition(root);
      console.log(`Approved voice audition with ${audition.segments.length} samples`);
      return;
    }
    const project = await readProject(root);
    const script = await readJsonFile(
      path.join(root, "creative/script.json"),
      ScriptSchema
    );
    const audition = await createVoiceAudition({
      projectDir: root,
      script,
      config: project.config
    });
    console.log(`Generated voice audition (${audition.voiceFingerprint})`);
    for (const segment of audition.segments) {
      console.log(`- ${segment.beatId}: ${segment.path}`);
    }
    console.log("Listen to the samples, then run voice-audition --approve after user confirmation.");
  });

program.command("voiceover <projectDir>")
  .option("--skip-audition", "skip the approved audition check for automated runs")
  .option("--force", "re-synthesize every segment instead of reusing unchanged audio")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    const script = await readJsonFile(
      path.join(root, "creative/script.json"),
      ScriptSchema
    );
    const timing = await synthesizeVoiceover({
      projectDir: root,
      script,
      config: project.config,
      skipAudition: options.skipAudition === true,
      force: options.force === true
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

program.command("cover <projectDir>")
  .option("--input <path>", "import an existing image and crop it to the configured cover size")
  .option("--comfy", "generate the cover with the configured local ComfyUI workflow")
  .option("--remotion", "explicitly allow the Remotion cover fallback")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    if (!canStartStage(project.state, "cover")) {
      throw new Error(
        "Cover stage is blocked: complete the timeline stage first"
      );
    }
    if (options.comfy && options.remotion) {
      throw new Error("--comfy and --remotion cannot be combined");
    }
    if (options.input && (options.comfy || options.remotion)) {
      throw new Error("--input cannot be combined with --comfy or --remotion");
    }
    const meta = await generateCover({
      projectDir: root,
      ...(options.input ? { inputPath: options.input } : {}),
      ...(options.input
        ? { provider: "import" as const }
        : options.remotion
          ? { provider: "remotion" as const }
          : options.comfy
            ? { provider: "comfyui" as const }
            : {})
    });
    console.log(
      `Cover ready: render/cover.png (${meta.provider}, ${meta.width}x${meta.height}, sha256=${meta.sha256})`
    );
  });

program.command("render <projectDir>")
  .option("--preview", "render a scaled, lower-bitrate preview instead of final.mp4")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    const project = await readProject(root);
    if (options.preview) {
      if (project.state.stages.timeline.status !== "complete") {
        throw new Error("Preview render requires a completed timeline stage");
      }
    } else if (!canStartStage(project.state, "render")) {
      throw new Error(
        "Render stage is blocked: complete the cover stage, approve the cover gate and render gate, and ensure the timeline is current"
      );
    }
    await prepareRenderProps(root);
    await renderVideo({ projectDir: root, preview: options.preview === true });
    console.log(
      options.preview
        ? "Rendered render/preview.mp4"
        : "Rendered render/final.mp4"
    );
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

program.command("content-qa <projectDir>")
  .option("--record <file>", "record a multimodal review JSON into reports/content-qa.json")
  .action(async (projectDir, options) => {
    const root = path.resolve(projectDir);
    if (options.record) {
      const report = await recordContentQa(root, options.record);
      if (!report.passed) {
        for (const finding of report.findings.filter((item) => item.severity === "error")) {
          console.error(`${finding.category}: ${finding.message}`);
        }
        process.exitCode = 1;
        return;
      }
      console.log(`Recorded multimodal content QA (${report.model})`);
      return;
    }
    const packet = await prepareContentQa(root);
    console.log(`Content QA packet: reports/content-qa-packet.json`);
    console.log(`Contact sheet: ${packet.contactSheetPath}`);
    console.log(`Review with ${packet.model} (${packet.contextWindow} context tokens)`);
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

program.command("next <projectDir>")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const { state } = await readProject(root);
    console.log(nextActionHint(state, root));
  });

program.command("diff <projectDir>")
  .alias("changes")
  .action(async (projectDir) => {
    const root = path.resolve(projectDir);
    const { state } = await readProject(root);
    const result = await diffProjectArtifacts(state, root);
    if (result.changed.length === 0) {
      console.log("No recorded artifacts have changed.");
      return;
    }
    console.log("Changed or missing artifacts:");
    for (const item of result.changed) {
      console.log(
        `- ${item.path} (stage ${item.stage}, ${item.actual === null ? "missing" : "changed"})`
      );
    }
    console.log(`Affected stages: ${result.affectedStages.join(" -> ")}`);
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
