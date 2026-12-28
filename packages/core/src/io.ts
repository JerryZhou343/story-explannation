import { createHash, randomUUID } from "node:crypto";
import { copyFile, readFile, rename, rm, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ZodType, ZodTypeAny, z } from "zod";

export async function sha256File(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  return createHash("sha256").update(content).digest("hex");
}

export async function readJsonFile<T extends ZodTypeAny>(
  filePath: string,
  schema: T
): Promise<z.output<T>> {
  return schema.parse(JSON.parse(await readFile(filePath, "utf8")));
}

export async function readJsonFileWithFallback<T extends ZodTypeAny>(
  filePath: string,
  schema: T
): Promise<z.output<T>> {
  try {
    return await readJsonFile(filePath, schema);
  } catch (primaryError) {
    try {
      const recovered = await readJsonFile(`${filePath}.last-good`, schema);
      await writeJsonAtomic(filePath, recovered, schema);
      return recovered;
    } catch {
      throw primaryError;
    }
  }
}

export async function writeJsonAtomic<T extends ZodTypeAny>(
  filePath: string,
  value: unknown,
  schema: T
): Promise<z.output<T>> {
  const parsed = schema.parse(value);
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const backupPath = `${filePath}.last-good`;
  const backupTempPath = `${backupPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    await rename(tempPath, filePath);
    await copyFile(filePath, backupTempPath);
    await rename(backupTempPath, backupPath);
    return parsed;
  } catch (error) {
    await rm(tempPath, { force: true });
    await rm(backupTempPath, { force: true });
    throw error;
  }
}
