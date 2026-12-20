import type { EffectiveConfig } from "./config";
import type { AssetManifest } from "./schemas/assets";
import type { QaIssue } from "./schemas/common";

export function validateAudioLicenses(
  manifest: AssetManifest,
  config: EffectiveConfig
): QaIssue[] {
  const issues: QaIssue[] = [];
  for (const asset of manifest.assets.filter((item) => item.kind === "audio")) {
    const license = asset.provenance.license;
    if (!license) {
      issues.push({
        code: "missing_license",
        severity: "error",
        message: `音频素材 ${asset.id} 缺少许可证信息`,
        stage: "assets"
      });
      continue;
    }
    if (!config.research.allowedAudioLicenses.includes(license.licenseId)) {
      issues.push({
        code: "license_not_allowed",
        severity: "error",
        message: `音频素材 ${asset.id} 的许可证 ${license.licenseId} 不在允许列表`,
        stage: "assets"
      });
    }
    if (license.licenseId.startsWith("CC-BY") && license.attributionText.trim().length === 0) {
      issues.push({
        code: "missing_attribution",
        severity: "error",
        message: `CC-BY 音频素材 ${asset.id} 缺少署名`,
        stage: "assets"
      });
    }
  }
  return issues;
}
