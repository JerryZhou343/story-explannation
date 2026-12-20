import type { DiffMatrix, EvidenceStore, QaIssue } from "./schemas";

export function degradeCoverage(available: { anime: boolean; manga: boolean; novel: boolean }): {
  coverage: { anime: boolean; manga: boolean; novel: boolean };
  activeMediums: Array<"anime" | "manga" | "novel">;
  note: string;
} {
  const activeMediums = (["anime", "manga", "novel"] as const).filter((medium) => available[medium]);
  const labels = activeMediums.map((medium) => ({ anime: "动画", manga: "漫画", novel: "小说" }[medium]));
  const countLabel =
    activeMediums.length === 1 ? "单" :
    activeMediums.length === 2 ? "两" :
    activeMediums.length === 3 ? "三" :
    String(activeMediums.length);

  return {
    coverage: { ...available },
    activeMediums: [...activeMediums],
    note: `按${labels.join("、")}${countLabel}版对照生成`
  };
}

export function validateDiffMatrix(matrix: DiffMatrix, evidence: EvidenceStore): QaIssue[] {
  const issues: QaIssue[] = [];
  const evidenceById = new Map(evidence.items.map((item) => [item.id, item]));
  const activeMediums = (["anime", "manga", "novel"] as const).filter((medium) => matrix.coverage[medium]);

  if (activeMediums.length < 2) {
    issues.push({
      code: "insufficient_mediums",
      severity: "error",
      message: "差异矩阵至少需要两个有效版本"
    });
  }

  const dimensionIds = new Set<string>();
  for (const dimension of matrix.dimensions) {
    if (dimensionIds.has(dimension.id)) {
      issues.push({
        code: "duplicate_dimension",
        severity: "error",
        message: `重复比较维度 ${dimension.id}`
      });
    }
    dimensionIds.add(dimension.id);

    for (const evidenceId of dimension.evidenceIds) {
      if (!evidenceById.has(evidenceId)) {
        issues.push({
          code: "unknown_evidence",
          severity: "error",
          message: `差异维度 ${dimension.id} 引用了不存在的证据 ${evidenceId}`
        });
      }
    }

    for (const medium of ["anime", "manga", "novel"] as const) {
      const cell = dimension.cells[medium];
      if (!matrix.coverage[medium] && cell.status !== "not_covered") {
        issues.push({
          code: "missing_medium_must_be_not_covered",
          severity: "error",
          message: `${dimension.id}.${medium} 缺少素材，必须标记 not_covered`
        });
      }

      for (const evidenceId of cell.evidenceIds) {
        const item = evidenceById.get(evidenceId);
        if (!item) {
          issues.push({
            code: "unknown_evidence",
            severity: "error",
            message: `差异格引用了不存在的证据 ${evidenceId}`
          });
        } else if (cell.status === "verified" && item.status !== "verified") {
          issues.push({
            code: "evidence_not_verified",
            severity: "error",
            message: `已核实差异格引用了未核实证据 ${evidenceId}`
          });
        }
      }
    }
  }

  return issues;
}
