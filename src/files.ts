import { readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { execFileSync } from "node:child_process";
import { parse as parseToml } from "smol-toml";
import type { QueryConfig, DuneTomlConfig } from "./types";

export function extractQueryId(name: string): number | null {
  const match = name.match(/_(\d+)\.sql$/);
  return match ? parseInt(match[1], 10) : null;
}

export function readQueryFile(path: string): string {
  try {
    return readFileSync(path, { encoding: "utf8" });
  } catch {
    return "";
  }
}

export function readDuneToml(sqlFilePath: string): DuneTomlConfig | null {
  const dir = dirname(sqlFilePath);
  const tomlPath = join(dir, "dune.toml");
  if (!existsSync(tomlPath)) return null;

  try {
    const content = readFileSync(tomlPath, { encoding: "utf8" });
    const parsed = parseToml(content) as {
      query?: { id?: number; name?: string; description?: string };
    };
    if (!parsed.query || typeof parsed.query.id !== "number") return null;
    return {
      queryId: parsed.query.id,
      name: parsed.query.name,
      description: parsed.query.description,
    };
  } catch {
    return null;
  }
}

// Throws when a dune.toml directory holds more than one .sql file: the toml
// maps a single query ID, so multiple files would silently overwrite the
// same query on Dune.
export function resolveQueryConfig(filePath: string): QueryConfig | null {
  const tomlConfig = readDuneToml(filePath);
  if (tomlConfig) {
    const dir = dirname(filePath);
    const sqlFiles = readdirSync(dir).filter(f => f.endsWith(".sql"));
    if (sqlFiles.length > 1) {
      throw new Error(
        `dune.toml in '${dir}' maps a single query, but the directory ` +
          `contains ${sqlFiles.length} .sql files (${sqlFiles.join(", ")}). ` +
          `Keep one query per directory.`,
      );
    }
    return { ...tomlConfig, file: filePath };
  }

  const queryId = extractQueryId(filePath);
  if (queryId === null) return null;
  return { queryId, file: filePath };
}

export function detectChangedFiles(queryPath: string, base?: string): string[] {
  const diffBase = base || detectDiffBase();

  let result: string;
  try {
    result = execFileSync(
      "git",
      [
        "diff",
        "--name-only",
        "--diff-filter=ACMRT",
        diffBase,
        "HEAD",
        "--",
        queryPath,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    // A failed diff must not read as "nothing changed": that silently skips updates.
    const stderr = String((error as { stderr?: unknown }).stderr ?? "").trim();
    throw new Error(
      `Could not detect changed query files: \`git diff ${diffBase} HEAD\` failed` +
        (stderr ? ` (${stderr})` : "") +
        ". The base commit is probably missing from a shallow clone; set " +
        "`fetch-depth: 0` on actions/checkout, or pass `changed-files`.",
      { cause: error },
    );
  }
  return result
    .trim()
    .split("\n")
    .filter(f => f.endsWith(".sql") && f !== "");
}

function detectDiffBase(): string {
  const baseRef = process.env.GITHUB_BASE_REF;
  if (baseRef) return `origin/${baseRef}`;

  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath) {
    try {
      const event = JSON.parse(readFileSync(eventPath, { encoding: "utf8" }));
      if (
        event.before &&
        event.before !== "0000000000000000000000000000000000000000"
      ) {
        return event.before;
      }
    } catch {
      /* fall through */
    }
  }

  return "HEAD~1";
}
