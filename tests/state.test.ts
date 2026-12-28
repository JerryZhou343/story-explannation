import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { describe, expect, it } from "vitest";
import {
  ProjectStateSchema,
  approveGate,
  completeStage,
  createInitialState,
  isGateValid,
  recordStageFailure
} from "../packages/core/src/state";
import { readJsonFileWithFallback, writeJsonAtomic } from "../packages/core/src/io";

describe("project state machine", () => {
  it("invalidates downstream stages and gates after an upstream change", () => {
    let state = createInitialState("demo", "2026-12-20T00:00:00.000Z");
    state = completeStage(state, "intake", {
      artifactPaths: ["sources/source-manifest.json"],
      artifactHashes: { "sources/source-manifest.json": "a".repeat(64) },
      now: "2026-12-20T00:01:00.000Z"
    });
    state = completeStage(state, "research", {
      artifactPaths: ["research/notes.json"],
      artifactHashes: { "research/notes.json": "b".repeat(64) },
      now: "2026-12-20T00:02:00.000Z"
    });
    state = completeStage(state, "diff_matrix", {
      artifactPaths: ["analysis/diff-matrix.json"],
      artifactHashes: { "analysis/diff-matrix.json": "c".repeat(64) },
      now: "2026-12-20T00:03:00.000Z"
    });
    state = completeStage(state, "plan", {
      artifactPaths: ["creative/plan.json"],
      artifactHashes: { "creative/plan.json": "d".repeat(64) },
      now: "2026-12-20T00:04:00.000Z"
    });
    state = approveGate(state, "topic", "2026-12-20T00:05:00.000Z");
    state = completeStage(state, "script", {
      artifactPaths: ["creative/script.json"],
      artifactHashes: { "creative/script.json": "e".repeat(64) },
      now: "2026-12-20T00:06:00.000Z"
    });

    expect(isGateValid(state, "topic")).toBe(true);

    state = completeStage(state, "plan", {
      artifactPaths: ["creative/plan.json"],
      artifactHashes: { "creative/plan.json": "f".repeat(64) },
      now: "2026-12-20T00:07:00.000Z"
    });

    expect(state.stages.script.status).toBe("stale");
    expect(isGateValid(state, "topic")).toBe(false);
  });

  it("invalidates completed downstream stages and gates when an upstream stage fails", () => {
    let state = createInitialState("demo", "2026-12-20T00:00:00.000Z");
    const complete = (stage: Parameters<typeof completeStage>[1], now: string) => {
      const artifactPath = `${stage}.json`;
      state = completeStage(state, stage, {
        artifactPaths: [artifactPath],
        artifactHashes: { [artifactPath]: "a".repeat(64) },
        now
      });
    };

    complete("intake", "2026-12-20T00:01:00.000Z");
    complete("research", "2026-12-20T00:02:00.000Z");
    complete("diff_matrix", "2026-12-20T00:03:00.000Z");
    complete("plan", "2026-12-20T00:04:00.000Z");
    state = approveGate(state, "topic", "2026-12-20T00:05:00.000Z");
    complete("script", "2026-12-20T00:06:00.000Z");
    state = approveGate(state, "script", "2026-12-20T00:07:00.000Z");
    complete("storyboard", "2026-12-20T00:08:00.000Z");

    state = recordStageFailure(state, "plan", "plan changed", 2, "2026-12-20T00:09:00.000Z");

    expect(state.stages.plan.status).toBe("in_progress");
    expect(state.stages.script.status).toBe("stale");
    expect(state.stages.storyboard.status).toBe("stale");
    expect(state.gates.topic.status).toBe("invalid");
    expect(state.gates.script.status).toBe("invalid");
  });

  it("writes JSON atomically and leaves the previous file when validation fails", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-io-"));
    const target = path.join(dir, "state.json");
    const schema = z.object({ value: z.number() });
    await writeJsonAtomic(target, { value: 1 }, schema);
    await expect(writeJsonAtomic(target, { value: "bad" }, schema)).rejects.toThrow();
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: 1 });
    expect(JSON.parse(await readFile(`${target}.last-good`, "utf8"))).toEqual({ value: 1 });
  });

  it("recovers a corrupted primary JSON file from its last good backup", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "story-diff-io-"));
    const target = path.join(dir, "state.json");
    const schema = z.object({ value: z.number() });
    await writeJsonAtomic(target, { value: 1 }, schema);
    await writeFile(target, "{broken", "utf8");

    await expect(readJsonFileWithFallback(target, schema)).resolves.toEqual({ value: 1 });
    expect(JSON.parse(await readFile(target, "utf8"))).toEqual({ value: 1 });
  });

  it("migrates legacy state files that predate the cover stage and gate", () => {
    const pending = createInitialState("demo", "2026-12-20T00:00:00.000Z");
    const legacyPending = structuredClone(pending) as unknown as {
      stages: Record<string, unknown>;
      gates: Record<string, unknown>;
    };
    delete legacyPending.stages.cover;
    delete legacyPending.gates.cover;

    const migratedPending = ProjectStateSchema.parse(legacyPending);
    expect(migratedPending.stages.cover).toMatchObject({
      status: "pending",
      revision: 0,
      artifactPaths: []
    });
    expect(migratedPending.gates.cover).toMatchObject({
      status: "pending",
      approvedRevision: null
    });

    const completed = createInitialState("demo", "2026-12-20T00:00:00.000Z");
    completed.stages.render = {
      ...completed.stages.render,
      status: "complete",
      revision: 4
    };
    completed.gates.render = {
      status: "approved",
      approvedRevision: 4,
      approvedAt: "2026-12-20T00:05:00.000Z"
    };
    const legacyCompleted = structuredClone(completed) as unknown as {
      stages: Record<string, unknown>;
      gates: Record<string, unknown>;
    };
    delete legacyCompleted.stages.cover;
    delete legacyCompleted.gates.cover;

    const migratedCompleted = ProjectStateSchema.parse(legacyCompleted);
    expect(migratedCompleted.stages.cover).toMatchObject({
      status: "complete",
      revision: 4,
      artifactPaths: ["render/cover.png"]
    });
    expect(migratedCompleted.gates.cover).toMatchObject({
      status: "approved",
      approvedRevision: 4
    });
  });
});
