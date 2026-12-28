import { z } from "zod";
import { GateIdSchema, StageIdSchema } from "./schemas/common";

export const STAGE_ORDER = [
  "init", "intake", "research", "diff_matrix", "plan", "script", "storyboard",
  "assets", "voiceover", "subtitles", "timeline", "cover", "render", "release_qa"
] as const;

export const STAGE_DEPENDENCIES: Record<z.infer<typeof StageIdSchema>, z.infer<typeof StageIdSchema>[]> = {
  init: [],
  intake: ["init"],
  research: ["intake"],
  diff_matrix: ["research"],
  plan: ["diff_matrix"],
  script: ["plan"],
  storyboard: ["script"],
  assets: ["storyboard"],
  voiceover: ["script"],
  subtitles: ["voiceover"],
  timeline: ["assets", "subtitles"],
  cover: ["timeline"],
  render: ["cover"],
  release_qa: ["render", "cover"]
};

export const GATE_STAGE = {
  topic: "plan",
  script: "script",
  cover: "cover",
  render: "timeline"
} as const;

export const STAGE_REQUIRED_GATES: Partial<Record<z.infer<typeof StageIdSchema>, Array<keyof typeof GATE_STAGE>>> = {
  script: ["topic"],
  storyboard: ["script"],
  voiceover: ["script"],
  render: ["render", "cover"]
};

export const STAGE_ARTIFACT_PATHS = {
  init: "project.json",
  intake: "sources/source-manifest.json",
  research: "research/notes.json",
  diff_matrix: "analysis/diff-matrix.json",
  plan: "creative/plan.json",
  script: "creative/script.json",
  storyboard: "creative/storyboard.json",
  assets: "assets/asset-manifest.json",
  voiceover: "assets/voice-timing.json",
  subtitles: "assets/subtitles.json",
  timeline: "render/timeline.json",
  cover: "render/cover.png",
  render: "render/final.mp4",
  release_qa: "reports/qa-report.json"
} as const;

export const StageStatusSchema = z.enum(["pending", "in_progress", "complete", "stale", "blocked"]);
export const StageRecordSchema = z.object({
  status: StageStatusSchema,
  revision: z.number().int().nonnegative(),
  artifactPaths: z.array(z.string()),
  artifactHashes: z.record(z.string()),
  retryCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  updatedAt: z.string().datetime()
}).strict();

export const GateRecordSchema = z.object({
  status: z.enum(["pending", "approved", "invalid"]),
  approvedRevision: z.number().int().nonnegative().nullable(),
  approvedAt: z.string().datetime().nullable()
}).strict();

const StageRecordsSchema = z.object({
  init: StageRecordSchema,
  intake: StageRecordSchema,
  research: StageRecordSchema,
  diff_matrix: StageRecordSchema,
  plan: StageRecordSchema,
  script: StageRecordSchema,
  storyboard: StageRecordSchema,
  assets: StageRecordSchema,
  voiceover: StageRecordSchema,
  subtitles: StageRecordSchema,
  timeline: StageRecordSchema,
  cover: StageRecordSchema,
  render: StageRecordSchema,
  release_qa: StageRecordSchema
}).strict();

const GateRecordsSchema = z.object({
  topic: GateRecordSchema,
  script: GateRecordSchema,
  cover: GateRecordSchema,
  render: GateRecordSchema
}).strict();

const ProjectStateObjectSchema = z.object({
  version: z.literal(1),
  projectId: z.string().min(1),
  stages: StageRecordsSchema,
  gates: GateRecordsSchema,
  updatedAt: z.string().datetime()
}).strict();

function migrateLegacyProjectState(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }
  const state = structuredClone(value) as Record<string, unknown>;
  const stages = typeof state.stages === "object" && state.stages !== null
    ? state.stages as Record<string, unknown>
    : null;
  const gates = typeof state.gates === "object" && state.gates !== null
    ? state.gates as Record<string, unknown>
    : null;
  if (!stages || !gates || stages.cover !== undefined || gates.cover !== undefined) {
    return state;
  }

  const renderStage = stages.render as { status?: unknown; revision?: unknown } | undefined;
  const releaseStage = stages.release_qa as { status?: unknown; revision?: unknown } | undefined;
  const migratedComplete =
    renderStage?.status === "complete" ||
    releaseStage?.status === "complete" ||
    gates.render !== undefined &&
      typeof gates.render === "object" &&
      gates.render !== null &&
      (gates.render as { status?: unknown }).status === "approved";
  const revision = migratedComplete
    ? Math.max(
        1,
        typeof renderStage?.revision === "number" ? renderStage.revision : 1,
        typeof releaseStage?.revision === "number" ? releaseStage.revision : 1
      )
    : 0;
  const updatedAt = typeof state.updatedAt === "string"
    ? state.updatedAt
    : new Date().toISOString();

  stages.cover = {
    status: migratedComplete ? "complete" : "pending",
    revision,
    artifactPaths: migratedComplete ? [STAGE_ARTIFACT_PATHS.cover] : [],
    artifactHashes: {},
    retryCount: 0,
    lastError: null,
    updatedAt
  };
  gates.cover = migratedComplete
    ? {
        status: "approved",
        approvedRevision: revision,
        approvedAt: updatedAt
      }
    : {
        status: "pending",
        approvedRevision: null,
        approvedAt: null
      };
  return state;
}

export const ProjectStateSchema = z.preprocess(
  migrateLegacyProjectState,
  ProjectStateObjectSchema
);

export type StageId = z.infer<typeof StageIdSchema>;
export type GateId = z.infer<typeof GateIdSchema>;
export type ProjectState = z.infer<typeof ProjectStateSchema>;

export function createInitialState(projectId: string, now = new Date().toISOString()): ProjectState {
  const stages = Object.fromEntries(STAGE_ORDER.map((stage) => [stage, {
    status: stage === "init" ? "complete" : "pending",
    revision: stage === "init" ? 1 : 0,
    artifactPaths: stage === "init" ? [STAGE_ARTIFACT_PATHS.init] : [],
    artifactHashes: {},
    retryCount: 0,
    lastError: null,
    updatedAt: now
  }])) as ProjectState["stages"];

  return ProjectStateSchema.parse({
    version: 1,
    projectId,
    stages,
    gates: {
      topic: { status: "pending", approvedRevision: null, approvedAt: null },
      script: { status: "pending", approvedRevision: null, approvedAt: null },
      cover: { status: "pending", approvedRevision: null, approvedAt: null },
      render: { status: "pending", approvedRevision: null, approvedAt: null }
    },
    updatedAt: now
  });
}

function isDownstream(upstream: StageId, candidate: StageId): boolean {
  if (upstream === candidate) return false;
  return STAGE_DEPENDENCIES[candidate].some(
    (dependency) => dependency === upstream || isDownstream(upstream, dependency)
  );
}

export function isGateValid(state: ProjectState, gateId: GateId): boolean {
  const gate = state.gates[gateId];
  const stage = state.stages[GATE_STAGE[gateId]];
  return gate.status === "approved" &&
    stage.status === "complete" &&
    gate.approvedRevision === stage.revision;
}

export function canStartStage(state: ProjectState, stage: StageId): boolean {
  const dependenciesReady = STAGE_DEPENDENCIES[stage].every(
    (dependency) => state.stages[dependency].status === "complete"
  );
  const gatesReady = (STAGE_REQUIRED_GATES[stage] ?? []).every(
    (gateId) => isGateValid(state, gateId)
  );
  return dependenciesReady && gatesReady;
}

function invalidateGatesForStage(state: ProjectState, stage: StageId): void {
  for (const [gateId, gateStage] of Object.entries(GATE_STAGE) as Array<[GateId, StageId]>) {
    if (gateStage === stage || isDownstream(stage, gateStage)) {
      state.gates[gateId] = { status: "invalid", approvedRevision: null, approvedAt: null };
    }
  }
}

function invalidateDownstream(state: ProjectState, stage: StageId, now: string): void {
  for (const candidate of STAGE_ORDER) {
    if (isDownstream(stage, candidate) && state.stages[candidate].status === "complete") {
      state.stages[candidate] = {
        ...state.stages[candidate],
        status: "stale",
        updatedAt: now
      };
    }
  }
  invalidateGatesForStage(state, stage);
}

export function completeStage(
  currentState: ProjectState,
  stage: StageId,
  input: {
    artifactPaths: string[];
    artifactHashes: Record<string, string>;
    now?: string;
  }
): ProjectState {
  if (!canStartStage(currentState, stage)) {
    throw new Error(`Stage ${stage} cannot start before its dependencies and gates are complete`);
  }
  const state = structuredClone(currentState);
  const now = input.now ?? new Date().toISOString();
  const previous = state.stages[stage];
  const unchanged = previous.status === "complete" &&
    JSON.stringify(previous.artifactHashes) === JSON.stringify(input.artifactHashes);
  if (unchanged) return currentState;

  state.stages[stage] = {
    status: "complete",
    revision: previous.revision + 1,
    artifactPaths: input.artifactPaths,
    artifactHashes: input.artifactHashes,
    retryCount: 0,
    lastError: null,
    updatedAt: now
  };

  invalidateDownstream(state, stage, now);
  state.updatedAt = now;
  return ProjectStateSchema.parse(state);
}

export function approveGate(state: ProjectState, gateId: GateId, now = new Date().toISOString()): ProjectState {
  const stageId = GATE_STAGE[gateId];
  const stage = state.stages[stageId];
  if (stage.status !== "complete") {
    throw new Error(`Gate ${gateId} requires stage ${stageId} to be complete`);
  }
  const next = structuredClone(state);
  next.gates[gateId] = {
    status: "approved",
    approvedRevision: stage.revision,
    approvedAt: now
  };
  next.updatedAt = now;
  return ProjectStateSchema.parse(next);
}

export function recordStageFailure(
  state: ProjectState,
  stage: StageId,
  message: string,
  maxAutoAttempts = 2,
  now = new Date().toISOString()
): ProjectState {
  const next = structuredClone(state);
  const record = next.stages[stage];
  const retryCount = record.retryCount + 1;
  next.stages[stage] = {
    ...record,
    retryCount,
    lastError: message,
    status: retryCount > maxAutoAttempts ? "blocked" : "in_progress",
    updatedAt: now
  };
  invalidateDownstream(next, stage, now);
  next.updatedAt = now;
  return ProjectStateSchema.parse(next);
}
