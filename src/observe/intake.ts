import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  TARGET_HARNESS,
  TaskContextSchema,
  type Origin,
  type TaskContext,
} from "../skill/schema.js";

/**
 * observe — read the task context and the local environment.
 *
 * v0.1 does NOT hook the agent runtime (auto-observe from inside Claude Code
 * is explicitly out of scope until v0.2). The task context arrives via
 * `task.json` (file, JSON string, or stdin). What capforge *does* observe is
 * the host environment: the harness name (Claude Code), the agent version,
 * and the moment the forge happened.
 */

export interface CapforgeConfig {
  /** "auto" picks the provider whose API key is set in the environment. */
  provider: "anthropic" | "openai" | "auto";
  /** Override the default model id; null = use the per-provider default. */
  model: string | null;
}

const DEFAULT_CONFIG: CapforgeConfig = { provider: "auto", model: null };

/**
 * Parse JSON from any input path after normalizing the text.
 *
 * v0.9.0 (fix-bom-normalization-json-inputs): `readFile(...,"utf8")` and
 * `readStdin` keep a leading U+FEFF, which `JSON.parse` rejects; only the
 * inline-string branch was trimmed. A task or config file written with a UTF-8
 * BOM therefore behaved differently from the identical bytes passed inline
 * (a BOM-prefixed task file failed to parse, a BOM-prefixed config.json was
 * silently ignored). Strip the BOM and surrounding whitespace first so file,
 * stdin and inline inputs are equivalent.
 */
function parseJsonText(raw: string): unknown {
  return JSON.parse(raw.replace(/^\uFEFF/, "").trim());
}

export function capforgeHome(): string {
  return process.env.CAPFORGE_HOME ?? join(homedir(), ".capforge");
}
export function keysDir(home = capforgeHome()): string {
  return join(home, "keys");
}
export function skillsDir(home = capforgeHome()): string {
  return join(home, "skills");
}
export function skillDir(id: string, home = capforgeHome()): string {
  return join(skillsDir(home), id);
}

// v0.4.0 (fix-skill-id-path-traversal-read): the `:id` path param on
// GET /api/skills/:id (and the secret-gated verify/promote POSTs) flows into
// skillDir(id, home) = join(skillsDir(home), id). Hono decodes %2F, so an
// unvalidated `../`-encoded id escaped the capforge store via path.join's
// normalization — a path-traversal read of arbitrary SKILL.md, and a
// write-traversal precondition for the secret-gated promote path. Reject any
// id that is not a real skill id before lookup. deriveSkillId produces
// `<slug>-<sha8>` (lowercase a-z0-9 + hyphens, then a `-` and 8 hex), so this
// shape is the contract every forged id satisfies; a traversal payload
// (containing `/` or `.`) never matches.
const SKILL_ID_RE = /^[a-z0-9-]+-[0-9a-f]{8}$/;
export function validSkillId(id: string): boolean {
  return SKILL_ID_RE.test(id);
}
export function configPath(home = capforgeHome()): string {
  return join(home, "config.json");
}
/** Where promoted skills land so Claude Code loads them. */
export function claudeSkillsDir(): string {
  return process.env.CLAUDE_SKILLS_DIR ?? join(homedir(), ".claude", "skills");
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function agentVersion(): string {
  return process.env.CLAUDE_CODE_VERSION ?? "unknown";
}

/**
 * Load config.json.
 *
 * v0.9.0 (fix-config-load-fails-closed-on-unreadable-file): the old single
 * try/catch returned DEFAULT_CONFIG for ENOENT, EACCES and a JSON syntax error
 * alike, so a hand-edited config with a trailing comma was silently discarded
 * and forge ran with auto/mock (or an unconfigured vendor) and exit 0. Only an
 * absent file is "no config"; any other read or parse failure is reported so
 * cmdForge / cmdInit / POST /api/forge surface it through their existing error
 * mapping instead of forging.
 */
export async function loadConfig(home = capforgeHome()): Promise<CapforgeConfig> {
  let raw: string;
  try {
    raw = await readFile(configPath(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_CONFIG;
    throw new Error(`config.json is invalid: ${(e as Error).message}`);
  }
  try {
    return {
      ...DEFAULT_CONFIG,
      ...(parseJsonText(raw) as Partial<CapforgeConfig>),
    };
  } catch (e) {
    throw new Error(`config.json is invalid: ${(e as Error).message}`);
  }
}

export async function saveConfig(
  cfg: CapforgeConfig,
  home = capforgeHome(),
): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(configPath(home), JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

/**
 * First-run config: write the default only when no config.json exists yet, and
 * always return the effective config.
 *
 * v0.8.0 (fix-init-clobbers-existing-config): `capforge init` is an onboarding
 * command users re-run; it must not reset provider/model, which config.json is
 * the only place to set. v0.9.0: a file that exists but cannot be read must
 * fail closed (the same diagnostic loadConfig throws), not be treated as absent
 * and overwritten or silently defaulted.
 */
export async function ensureConfig(
  home = capforgeHome(),
): Promise<CapforgeConfig> {
  try {
    await readFile(configPath(home), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      await saveConfig(DEFAULT_CONFIG, home);
      return DEFAULT_CONFIG;
    }
    throw new Error(`config.json is invalid: ${(e as Error).message}`);
  }
  return loadConfig(home);
}

/** Read a TaskContext from a file path, a JSON string, or "-" for stdin. */
export async function intakeTask(source: string): Promise<TaskContext> {
  let raw: string;
  const trimmed = source.trim();
  if (trimmed === "-") {
    raw = await readStdin();
  } else if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    raw = trimmed;
  } else {
    raw = await readFile(source, "utf8");
  }
  return TaskContextSchema.parse(parseJsonText(raw));
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

/** Build the ForgeRecord origin block from a task + the observed environment. */
export function observeOrigin(task: TaskContext): Origin {
  return {
    task_context: task,
    observed_at: nowIso(),
    harness: TARGET_HARNESS,
    agent_version: agentVersion(),
  };
}
