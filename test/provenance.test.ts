import { test } from "node:test";
import assert from "node:assert/strict";
import {
  embedProvenance,
  splitProvenance,
  canonicalSkillMd,
  forge,
  verifySkill,
  listForgedSkills,
} from "../src/forge/provenance.js";
import { reviewAndPromote } from "../src/promote/review.js";
import { serializeSkill } from "../src/skill/format.js";
import {
  FORGE_VERSION,
  type ForgeRecord,
  type SkillSpec,
  type TaskContext,
} from "../src/skill/schema.js";
import { verifyMessage } from "../src/forge/sign.js";
import { loadOrCreateKeypair, signMessage } from "../src/forge/sign.js";
import { keysDir, skillDir } from "../src/observe/intake.js";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  slugifyTask,
  failingTask,
  mkHome,
  mkClaudeTarget,
  cleanup,
} from "./util.js";

const spec: SkillSpec = {
  frontmatter: { name: "slugify", description: "d", tools: ["Bash"] },
  body: "## When\n\ndo the thing.\n\n```bash\necho $1\n```",
  script: "echo $1",
};

function fakeRecord(sig: string, pubkey: string): ForgeRecord {
  return {
    skill: spec,
    origin: {
      task_context: {
        goal: "g",
        available_tools: [],
        available_skills: [],
        example_inputs: ["a"],
        expected_assert: "true",
      },
      observed_at: "2026-07-12T00:00:00.000Z",
      harness: "claude-code",
      agent_version: "test",
    },
    synthesis: { model: "capforge-mock", prompt_hash: "h", synthesized_at: "2026-07-12T00:00:00.000Z" },
    test: { pass: true, traces: [], duration_ms: 0 },
    signature: { algo: "ed25519", pubkey, sig, signed_at: "2026-07-12T00:00:00.000Z" },
    provenance: { forge_version: FORGE_VERSION },
  };
}

test("embed + split round-trips: skill text is byte-identical, record parses", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-"));
  const kp = await loadOrCreateKeypair(dir);
  const skillMd = canonicalSkillMd(spec);
  const sig = await signMessage(skillMd, kp.seckey);
  const record = fakeRecord(sig, kp.pubkey);

  const embedded = embedProvenance(skillMd, record);
  assert.ok(embedded.includes("<!-- capforge:provenance -->"));
  assert.ok(embedded.includes("<!-- /capforge:provenance -->"));

  const split = splitProvenance(embedded);
  assert.equal(split.skillMd, skillMd, "extracted skill text must equal the signed canonical text");
  assert.equal(split.record?.signature.sig, sig);
  assert.equal(split.record?.provenance.forge_version, FORGE_VERSION);
});

test("splitProvenance on unsigned text returns record null", () => {
  const md = serializeSkill(spec);
  const split = splitProvenance(md);
  assert.equal(split.record, null);
  assert.equal(split.skillMd, md.replace(/\s+$/, ""));
});

test("signature verifies over the split skill text; tampering breaks it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-"));
  const kp = await loadOrCreateKeypair(dir);
  const skillMd = canonicalSkillMd(spec);
  const sig = await signMessage(skillMd, kp.seckey);
  const record = fakeRecord(sig, kp.pubkey);

  const embedded = embedProvenance(skillMd, record);
  const split = splitProvenance(embedded);
  assert.equal(
    verifyMessage(split.skillMd, record.signature.sig, record.signature.pubkey),
    true,
  );

  // tamper the embedded body, then re-split: extracted text differs -> sig invalid
  const tampered = embedded.replace("do the thing", "do another thing");
  const split2 = splitProvenance(tampered);
  assert.notEqual(split2.skillMd, skillMd);
  assert.equal(
    verifyMessage(split2.skillMd, record.signature.sig, record.signature.pubkey),
    false,
  );
});

// v0.9.0 fix-provenance-delimiter-escaping: embedProvenance interpolated the
// record JSON verbatim, and JSON does not escape "<", so a field containing
// the literal close marker closed the block early and a just-signed skill
// re-read as unsigned/INVALID. The serialized record escapes "<" as \u003c
// (valid JSON, parses back losslessly), so the round-trip is lossless for every
// field.
test("fix-provenance-delimiter-escaping: marker text in record fields round-trips", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-markers-"));
  try {
    const kp = await loadOrCreateKeypair(dir);
    const markers =
      "magic <!-- capforge:provenance --> middle <!-- /capforge:provenance --> tail";
    const specWithMarkers: SkillSpec = {
      ...spec,
      body: spec.body + "\n\n" + markers,
    };
    const skillMd = canonicalSkillMd(specWithMarkers);
    const sig = await signMessage(skillMd, kp.seckey);
    const record = fakeRecord(sig, kp.pubkey);
    record.skill = specWithMarkers;
    record.origin.task_context.goal = markers;
    record.origin.task_context.example_inputs = [markers];
    record.origin.task_context.expected_assert = `[ "$OUTPUT" = "${markers}" ]`;

    const embedded = embedProvenance(skillMd, record);
    assert.ok(embedded.includes("\\u003c"), "the serialized record escapes '<'");

    const split = splitProvenance(embedded);
    assert.equal(split.skillMd, skillMd, "skill text round-trips");
    assert.deepEqual(split.record, record, "the record round-trips losslessly");
    assert.equal(verifyMessage(split.skillMd, sig, kp.pubkey), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("fix-provenance-delimiter-escaping: a forged skill with marker text verifies, lists, and promotes", async () => {
  const home = await mkHome();
  const target = await mkClaudeTarget();
  try {
    await loadOrCreateKeypair(keysDir(home));
    const markers =
      "x <!-- capforge:provenance --> y <!-- /capforge:provenance --> z";
    const markersTask: TaskContext = {
      goal: "slugify " + markers,
      available_tools: ["Bash"],
      available_skills: [],
      example_inputs: ["a " + markers + " b", "plain"],
      expected_assert: '[ -n "$OUTPUT" ] # ' + markers,
    };

    const r = await forge(
      markersTask,
      { provider: "auto", model: null },
      { home, mock: true },
    );
    assert.equal(r.signed, true, "a marker-bearing task still signs");
    assert.equal(r.test.pass, true);

    const v = await verifySkill(r.id, home);
    assert.equal(v.signed, true);
    assert.equal(v.test_pass, true);
    assert.equal(v.sig_valid, true, "the just-signed skill must verify VALID");

    const list = await listForgedSkills(home);
    const entry = list.find((s) => s.id === r.id)!;
    assert.equal(entry.signed, true);
    assert.equal(entry.sig_valid, true);

    const text = await readFile(join(skillDir(r.id, home), "SKILL.md"), "utf8");
    const split = splitProvenance(text);
    assert.equal(split.record?.origin.task_context.goal, markersTask.goal);
    assert.deepEqual(
      split.record?.origin.task_context.example_inputs,
      markersTask.example_inputs,
    );
    assert.equal(
      split.record?.origin.task_context.expected_assert,
      markersTask.expected_assert,
    );

    const p = await reviewAndPromote(r.id, { home, targetDir: target });
    assert.equal(p.promoted, true, "a verified marker-bearing skill promotes");
  } finally {
    await cleanup(home);
    await cleanup(target);
  }
});

// v0.9.0 fix-failed-reforge-preserves-signed-artifact: deriveSkillId hashes
// name/body/script, so two tasks with the same goal collide on one id.
// persistUnsigned used to rewrite SKILL.md unconditionally, truncating an
// existing signed artifact (and leaving a stale forge-record.json beside it).
// A failing re-forge must keep the signed skill intact and record the attempt
// beside it instead of downgrading.
test("fix-failed-reforge-preserves-signed-artifact: a failing re-forge does not clobber a signed SKILL.md", async () => {
  const home = await mkHome();
  const target = await mkClaudeTarget();
  try {
    await loadOrCreateKeypair(keysDir(home));
    const good = await forge(
      slugifyTask,
      { provider: "auto", model: null },
      { home, mock: true },
    );
    assert.equal(good.signed, true);
    const skillPath = join(skillDir(good.id, home), "SKILL.md");
    const before = await readFile(skillPath, "utf8");

    // Same goal => same id; the failing assert makes the re-forge fail.
    const failingSameGoal: TaskContext = {
      ...slugifyTask,
      expected_assert: '[ "$OUTPUT" = "OK" ]',
    };
    const bad = await forge(
      failingSameGoal,
      { provider: "auto", model: null },
      { home, mock: true },
    );
    assert.equal(bad.id, good.id, "same goal derives the same id");
    assert.equal(bad.signed, false);
    assert.equal(bad.test.pass, false);

    assert.equal(
      await readFile(skillPath, "utf8"),
      before,
      "the signed SKILL.md must stay byte-identical",
    );
    const v = await verifySkill(good.id, home);
    assert.equal(v.signed, true);
    assert.equal(v.sig_valid, true);
    assert.equal(v.test_pass, true);

    const files = await readdir(skillDir(good.id, home));
    assert.ok(
      files.some((f) => f.startsWith("attempt-")),
      "the failed attempt is recorded beside the signed artifact",
    );

    const p = await reviewAndPromote(good.id, { home, targetDir: target });
    assert.equal(p.promoted, true, "the preserved signed skill still promotes");

    // control: a failing forge under a different id still persists unsigned
    const other = await forge(
      { ...failingTask, goal: "a completely different failing goal" },
      { provider: "auto", model: null },
      { home, mock: true },
    );
    assert.notEqual(other.id, good.id);
    assert.equal(other.signed, false);
    const otherText = await readFile(
      join(skillDir(other.id, home), "SKILL.md"),
      "utf8",
    );
    assert.ok(
      !otherText.includes("capforge:provenance"),
      "a new failing id still persists an unsigned SKILL.md",
    );
    await assert.rejects(() =>
      readFile(join(skillDir(other.id, home), "forge-record.json"), "utf8"),
    );
  } finally {
    await cleanup(home);
    await cleanup(target);
  }
});
