import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ensureConfig,
  loadConfig,
  validSkillId,
} from "../src/observe/intake.js";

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
