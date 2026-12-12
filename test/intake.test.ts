import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import {
  ensureConfig,
  intakeTask,
  loadConfig,
  validSkillId,
} from "../src/observe/intake.js";
import { slugifyTask } from "./util.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BOM = "\uFEFF";

// v0.5.0 fix-cli-skill-id-traversal: v0.4.0 added validSkillId at the HTTP
// handler boundary; v0.5.0 extends it to the CLI commands (cmdVerify /
// cmdPromote) so a raw `../` id can no longer traverse out of the store via
// skillDir=join(skillsDir(home), id). Lock the guard contract that BOTH the
// HTTP and CLI entry points rely on: a traversal payload (containing "/" or
// "." or "..") must never match, and a real deriveSkillId output must always
// match. The CLI receives RAW (not URL-decoded) ids, so assert against the
// raw `../` form the CLI path sees.
test("validSkillId: accepts real forged ids and rejects traversal payloads", () => {
  // real deriveSkillId outputs: <slug>-<8 lowercase hex>
  assert.equal(validSkillId("slugify-a-string-1a2b3c4d"), true);
  assert.equal(validSkillId("skill-deadbeef"), true);
  assert.equal(validSkillId("a1b2c3d4-abcd1234"), true);

  // traversal / non-skill ids must be rejected (no file outside the store
  // is ever read/written for one of these)
  assert.equal(validSkillId("../../.claude/skills/victim"), false);
  assert.equal(validSkillId("../foo"), false);
  assert.equal(validSkillId("../../../etc/passwd"), false);
  assert.equal(validSkillId("victim"), false, "no -<sha8> suffix");
  assert.equal(validSkillId("skill-deadbe"), false, "short hash");
  assert.equal(validSkillId("skill-DEADBEEF"), false, "uppercase hex");
  assert.equal(validSkillId("skill-deadbeef-aaa"), false, "trailing segment");
  assert.equal(validSkillId(""), false);
  assert.equal(validSkillId("."), false);
  assert.equal(validSkillId(".."), false);
});

// v0.9.0 fix-config-load-fails-closed-on-unreadable-file: loadConfig's single
// catch returned DEFAULT_CONFIG for ENOENT, EACCES and a JSON syntax error
// alike, so a hand-edited config with a trailing comma was silently discarded
// and forge ran with auto/mock (or an unconfigured vendor) and exit 0. Only an
// absent file is "no config"; everything else must be reported.
test("loadConfig/ensureConfig fail closed when config.json is malformed", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-config-bad-"));
  try {
    const bad = '{"provider":"openai","model":"gpt-4o-mini",}\n';
    await writeFile(join(home, "config.json"), bad, "utf8");

    await assert.rejects(
      () => loadConfig(home),
      (e: Error) => /config\.json/.test(e.message) && /invalid/.test(e.message),
      "a malformed config must throw, not return the default",
    );
    await assert.rejects(() => ensureConfig(home), /config\.json/);
    // init must not overwrite the file it could not parse
    assert.equal(await readFile(join(home, "config.json"), "utf8"), bad);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("loadConfig defaults only when config.json is absent and honors a valid config", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-config-ok-"));
  try {
    assert.deepEqual(await loadConfig(home), { provider: "auto", model: null });

    const cfg = { provider: "openai", model: "gpt-4o" };
    await writeFile(join(home, "config.json"), JSON.stringify(cfg), "utf8");
    assert.deepEqual(await loadConfig(home), cfg);
    assert.deepEqual(await ensureConfig(home), cfg);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("ensureConfig writes the default only when config.json is absent", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-config-default-"));
  try {
    assert.deepEqual(await ensureConfig(home), {
      provider: "auto",
      model: null,
    });
    assert.deepEqual(
      JSON.parse(await readFile(join(home, "config.json"), "utf8")),
      { provider: "auto", model: null },
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// v0.9.0 fix-bom-normalization-json-inputs: readFile(...,"utf8") and readStdin
// keep a leading U+FEFF, which JSON.parse rejects; intakeTask trimmed only the
// inline branch, so a BOM-prefixed task file failed while the identical JSON
// inline forged. The same bytes must parse on every input path.
test("intakeTask: a BOM-prefixed task file parses like the identical inline JSON", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-bom-task-"));
  try {
    const json = JSON.stringify(slugifyTask);
    const bomPath = join(dir, "task-bom.json");
    const plainPath = join(dir, "task-plain.json");
    await writeFile(bomPath, BOM + json, "utf8");
    await writeFile(plainPath, json, "utf8");

    assert.deepEqual(await intakeTask(bomPath), slugifyTask, "BOM file parses");
    assert.deepEqual(await intakeTask(plainPath), slugifyTask, "plain file unchanged");
    assert.deepEqual(await intakeTask(json), slugifyTask, "inline JSON unchanged");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// A BOM-prefixed config.json must yield its provider/model rather than falling
// through to the default (or, with the v0.9.0 fail-closed loader, throwing).
test("loadConfig/ensureConfig honor a BOM-prefixed config.json", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-config-bom-"));
  try {
    const cfg = { provider: "openai", model: "gpt-4o" };
    const text = BOM + JSON.stringify(cfg) + "\n";
    await writeFile(join(home, "config.json"), text, "utf8");

    assert.deepEqual(await loadConfig(home), cfg);
    assert.deepEqual(await ensureConfig(home), cfg);
    assert.equal(
      await readFile(join(home, "config.json"), "utf8"),
      text,
      "init must not rewrite a readable existing config",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// End-to-end at the CLI boundary: the file and inline forms of the same task
// must forge the same skill id and both exit 0; stdin (--task -) is the third
// documented input path and must accept the BOM too.
test("CLI forge: BOM file, inline JSON and stdin forge the same skill id", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-bom-cli-"));
  try {
    const json = JSON.stringify(slugifyTask);
    const bomPath = join(home, "task-bom.json");
    await writeFile(bomPath, BOM + json, "utf8");

    const run = (taskArg: string, input?: string) =>
      execa(
        "node",
        ["--import", "tsx", "src/index.ts", "forge", "--task", taskArg, "--mock"],
        {
          cwd: ROOT,
          env: { ...process.env, CAPFORGE_HOME: home },
          ...(input === undefined ? {} : { input }),
          reject: false,
          timeout: 60_000,
        },
      );
    const forgedId = (stdout: string) =>
      /forged skill: (\S+)/.exec(stdout)?.[1];

    const fromFile = await run(bomPath);
    assert.equal(fromFile.exitCode, 0, fromFile.stderr);
    const fromInline = await run(json);
    assert.equal(fromInline.exitCode, 0, fromInline.stderr);
    const fromStdin = await run("-", BOM + json);
    assert.equal(fromStdin.exitCode, 0, fromStdin.stderr);

    const id = forgedId(fromFile.stdout);
    assert.ok(id, "the file run reports a forged skill id");
    assert.equal(forgedId(fromInline.stdout), id, "inline JSON derives the same id");
    assert.equal(forgedId(fromStdin.stdout), id, "stdin derives the same id");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
