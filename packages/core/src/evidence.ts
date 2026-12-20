import type { EvidenceStore, QaIssue, ResearchNotes, SourceManifest } from "./schemas";

export function validateEvidenceStore(store: EvidenceStore, manifest: SourceManifest): QaIssue[] {
  const issues: QaIssue[] = [];
  const ids = new Set<string>();
  const sourceIds = new Set(manifest.sources.map((source) => source.id));

  for (const item of store.items) {
    if (ids.has(item.id)) {
      issues.push({
        code: "duplicate_evidence_id",
        severity: "error",
        message: `重复证据编号: ${item.id}`
      });
    }
    ids.add(item.id);

    for (const locator of item.locators) {
      if (locator.url === undefined && !sourceIds.has(locator.sourceId)) {
        issues.push({
          code: "unknown_source",
          severity: "error",
          message: `证据 ${item.id} 引用了不存在的来源 ${locator.sourceId}`
        });
      }
    }

    if (item.status === "verified" && item.locators.length === 0) {
      issues.push({
        code: "missing_locator",
        severity: "error",
        message: `已核实证据 ${item.id} 缺少定位信息`
      });
    }
  }

  return issues;
}

export function validateResearchNotes(notes: ResearchNotes, evidence: EvidenceStore | null): QaIssue[] {
  const issues: QaIssue[] = [];
  const ids = new Set(evidence?.items.map((item) => item.id) ?? []);

  for (const note of notes.notes) {
    if (note.url === null && note.evidenceId === null) {
      issues.push({
        code: "unlocatable_research",
        severity: "error",
        message: `研究记录 ${note.id} 既无 URL 也无 evidenceId`
      });
    }
    if (note.evidenceId !== null && !ids.has(note.evidenceId)) {
      issues.push({
        code: "unknown_evidence",
        severity: "error",
        message: `研究记录 ${note.id} 引用了不存在的证据 ${note.evidenceId}`
      });
    }
  }

  return issues;
}
