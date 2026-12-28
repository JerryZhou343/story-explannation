import { access, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  AssetManifestSchema,
  ConfigPatchSchema,
  DiffMatrixSchema,
  EffectiveConfigSchema,
  EpisodePlanSchema,
  GATE_STAGE,
  ProjectStateSchema,
  QaReportSchema,
  ResearchNotesSchema,
  SCOPE_PRESETS,
  STAGE_ARTIFACT_PATHS,
  ScriptSchema,
  SourceManifestSchema,
  StoryboardSchema,
  SubtitleFileSchema,
  TimelineSchema,
  VoiceTimingSchema,
  approveGate,
  canStartStage,
  completeStage,
  createInitialState,
  mergeConfig,
  readJsonFile,
  readJsonFileWithFallback,
  recordStageFailure,
  sha256File,
  writeJsonAtomic,
  type ConfigPatch,
  type GateId,
  type ProjectState,
  type StageId
} from "@story-diff/core";
import { validateStageSemantics } from "./stage-validators";

const PROJECT_DIRS = [
  "sources", "research", "analysis/source-index", "creative",
  "assets", "render", "reports", "release"
];

export const ProjectInputSchema = z.object({
  version: z.literal(1),
  projectId: z.string().min(1),
  workTitle: z.string().min(1),
  scope: z.enum(["episode", "arc"]),
  scopeLabel: z.string().min(1),
  configOverrides: ConfigPatchSchema,
  createdAt: z.string().datetime()
}).strict();

export type ProjectInput = z.infer<typeof ProjectInputSchema>;

export const STAGE_SCHEMAS = {
  intake: SourceManifestSchema,
  research: ResearchNotesSchema,
  diff_matrix: DiffMatrixSchema,
  plan: EpisodePlanSchema,
  script: ScriptSchema,
  storyboard: StoryboardSchema,
  assets: AssetManifestSchema,
  voiceover: VoiceTimingSchema,
  subtitles: SubtitleFileSchema,
  timeline: TimelineSchema,
  release_qa: QaReportSchema
} as const;

function slugify(input: string): string {
  const slug = input.trim().toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "project";
}

export async function initProject(input: {
  projectDir: string;
  workTitle: string;
  scope: "episode" | "arc";
  scopeLabel?: string;
  configOverrides?: ConfigPatch;
  force?: boolean;
}): Promise<{ project: ProjectInput; state: ProjectState }> {
  const projectDir = path.resolve(input.projectDir);
  let alreadyInitialized = true;
  try {
    await access(path.join(projectDir, "project.json"));
  } catch {
    alreadyInitialized = false;
  }
  if (alreadyInitialized && !input.force) {
    throw new Error(`Project already initialized at ${projectDir}; pass force to overwrite`);
  }

  await mkdir(projectDir, { recursive: true });
  await Promise.all(PROJECT_DIRS.map((dir) => mkdir(path.join(projectDir, dir), { recursive: true })));

  const now = new Date().toISOString();
  const project = ProjectInputSchema.parse({
    version: 1,
    projectId: slugify(path.basename(projectDir)),
    workTitle: input.workTitle,
    scope: input.scope,
    scopeLabel: input.scopeLabel ?? (input.scope === "episode" ? "单集" : "篇章"),
    configOverrides: ConfigPatchSchema.parse(input.configOverrides ?? {}),
    createdAt: now
  });
  const config = mergeConfig(SCOPE_PRESETS[input.scope], project.configOverrides);
  const projectPath = path.join(projectDir, "project.json");
  await writeJsonAtomic(projectPath, project, ProjectInputSchema);
  const initialState = createInitialState(project.projectId, now);
  const state = ProjectStateSchema.parse({
    ...initialState,
    stages: {
      ...initialState.stages,
      init: {
        ...initialState.stages.init,
        artifactHashes: {
          [STAGE_ARTIFACT_PATHS.init]: await sha256File(projectPath)
        }
      }
    }
  });
  await writeJsonAtomic(
    path.join(projectDir, "config.effective.json"),
    config,
    EffectiveConfigSchema
  );
  await writeJsonAtomic(path.join(projectDir, "state.json"), state, ProjectStateSchema);
  return { project, state };
}

export async function readProject(projectDir: string): Promise<{
  project: ProjectInput;
  config: ReturnType<typeof mergeConfig>;
  state: ProjectState;
}> {
  const root = path.resolve(projectDir);
  const [project, config, state] = await Promise.all([
    readJsonFile(path.join(root, "project.json"), ProjectInputSchema),
    readJsonFile(path.join(root, "config.effective.json"), EffectiveConfigSchema),
    readJsonFileWithFallback(path.join(root, "state.json"), ProjectStateSchema)
  ]);
  try {
    const rawState = JSON.parse(
      await readFile(path.join(root, "state.json"), "utf8")
    ) as {
      stages?: Record<string, unknown>;
      gates?: Record<string, unknown>;
    };
    if (
      rawState?.stages &&
      rawState?.gates &&
      (!("cover" in rawState.stages) || !("cover" in rawState.gates))
    ) {
      await writeJsonAtomic(
        path.join(root, "state.json"),
        state,
        ProjectStateSchema
      );
    }
  } catch {
    // The fallback reader has already surfaced primary state errors.
  }
  return { project, config, state };
}

export async function reconfigureProject(projectDir: string): Promise<ReturnType<typeof mergeConfig>> {
  const root = path.resolve(projectDir);
  const project = await readJsonFile(path.join(root, "project.json"), ProjectInputSchema);
  const config = mergeConfig(SCOPE_PRESETS[project.scope], project.configOverrides);
  await writeJsonAtomic(
    path.join(root, "config.effective.json"),
    config,
    EffectiveConfigSchema
  );
  return config;
}

function artifactRelativePath(projectDir: string, filePath: string): string {
  const relative = path.relative(projectDir, path.resolve(projectDir, filePath));
  if (relative.startsWith("..")) {
    throw new Error(`Artifact must be inside project directory: ${filePath}`);
  }
  return relative.split(path.sep).join("/");
}

export async function validateProjectStage(
  projectDir: string,
  stage: StageId,
  artifactPath: string = STAGE_ARTIFACT_PATHS[stage]
): Promise<{ relativePath: string; hash: string }> {
  const root = path.resolve(projectDir);
  const absolutePath = path.resolve(root, artifactPath);
  await access(absolutePath);
  if (stage === "render") {
    return { relativePath: artifactRelativePath(root, absolutePath), hash: await sha256File(absolutePath) };
  }
  if (stage === "cover") {
    const issues = await validateStageSemantics(root, "cover", artifactPath);
    const errors = issues.filter((issue) => issue.severity === "error");
    if (errors.length > 0) {
      throw new Error(errors.map((issue) => `${issue.code}: ${issue.message}`).join("\n"));
    }
    return {
      relativePath: artifactRelativePath(root, absolutePath),
      hash: await sha256File(absolutePath)
    };
  }
  const schema = (STAGE_SCHEMAS as Record<string, z.ZodTypeAny | undefined>)[stage];
  const parsed = schema
    ? await readJsonFile(absolutePath, schema)
    : JSON.parse(await readFile(absolutePath, "utf8"));
  const issues = await validateStageSemantics(root, stage, parsed);
  const errors = issues.filter((issue) => issue.severity === "error");
  if (errors.length > 0) {
    throw new Error(errors.map((issue) => `${issue.code}: ${issue.message}`).join("\n"));
  }
  return { relativePath: artifactRelativePath(root, absolutePath), hash: await sha256File(absolutePath) };
}

export async function completeProjectStage(
  projectDir: string,
  stage: StageId,
  artifactPaths?: string[]
): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  if (!canStartStage(state, stage)) {
    throw new Error(`Stage ${stage} is blocked by incomplete dependencies or gates`);
  }
  const paths = artifactPaths?.length ? artifactPaths : [STAGE_ARTIFACT_PATHS[stage]];
  const validated = [];
  for (const artifactPath of paths) {
    validated.push(await validateProjectStage(root, stage, artifactPath));
  }
  const artifactPathsRelative = validated.map((item) => item.relativePath);
  const artifactHashes = Object.fromEntries(validated.map((item) => [item.relativePath, item.hash]));
  const nextState = completeStage(state, stage, {
    artifactPaths: artifactPathsRelative,
    artifactHashes
  });
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}

async function validateRecordedStageArtifacts(
  root: string,
  stage: StageId,
  record: ProjectState["stages"][StageId]
): Promise<void> {
  if (record.status !== "complete") {
    throw new Error(`Stage ${stage} must be complete before approval`);
  }
  if (record.artifactPaths.length === 0) {
    throw new Error(`Stage ${stage} has no recorded artifacts`);
  }
  for (const artifactPath of record.artifactPaths) {
    const recordedHash = record.artifactHashes[artifactPath];
    if (!recordedHash) {
      throw new Error(`Stage ${stage} is missing a recorded hash for ${artifactPath}`);
    }
    const validated = await validateProjectStage(root, stage, artifactPath);
    if (validated.relativePath !== artifactPath) {
      throw new Error(`Recorded artifact path mismatch for stage ${stage}: ${artifactPath}`);
    }
    if (validated.hash !== recordedHash) {
      throw new Error(
        `Artifact ${artifactPath} changed since stage ${stage} was completed; re-run complete`
      );
    }
  }
}

export async function approveProjectGate(projectDir: string, gateId: GateId): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  const stageId = GATE_STAGE[gateId];
  const record = state.stages[stageId];
  await validateRecordedStageArtifacts(root, stageId, record);
  if (gateId === "topic") {
    const planPath = record.artifactPaths.includes(STAGE_ARTIFACT_PATHS.plan)
      ? STAGE_ARTIFACT_PATHS.plan
      : record.artifactPaths[0];
    if (!planPath) {
      throw new Error("Topic gate requires a recorded plan artifact");
    }
    const plan = await readJsonFile(path.join(root, planPath), EpisodePlanSchema);
    if (!plan.selectedOptionId || !plan.options.some((option) => option.id === plan.selectedOptionId)) {
      throw new Error("Topic gate requires a valid selectedOptionId");
    }
  }
  const nextState = approveGate(state, gateId);
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}

export async function recordProjectStageFailure(
  projectDir: string,
  stage: StageId,
  message: string
): Promise<ProjectState> {
  const root = path.resolve(projectDir);
  const { state } = await readProject(root);
  const nextState = recordStageFailure(state, stage, message);
  await writeJsonAtomic(path.join(root, "state.json"), nextState, ProjectStateSchema);
  return nextState;
}
