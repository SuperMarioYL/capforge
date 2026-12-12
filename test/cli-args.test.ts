import { test } from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";

// v0.6.0 fix-provider-flag-silently-swallowed: parseForgeArgs (src/index.ts)
// used to drop an invalid --provider value silently, so `--provider gemini`
// forged via mock/anthropic with exit 0 and no diagnostic — the user's
// explicit choice was a silent no-op. It must now exit 2 with a diagnostic and
// must NOT forge. The companion case asserts a valid provider still reaches
// the next arg check (not over-rejected).

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const PROVIDER_ERR = /must be 'anthropic' or 'openai'/;

test("forge --provider <invalid> is rejected at the CLI boundary (exit 2, no skill forged)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-args-neg-"));
  try {
    const r = await execa(
      "node",
      [
        "--import",
        "tsx",
        "src/index.ts",
        "forge",
        "--task",
        "examples/task-slugify.json",
        "--provider",
        "gemini",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(r.exitCode, 2, "invalid --provider must exit 2, got " + r.exitCode);
    assert.match(
      (r.stderr || "") + (r.stdout || ""),
      PROVIDER_ERR,
      "must print the provider-rejection diagnostic",
    );
    const skills = await readdir(join(home, "skills")).catch(() => []);
    assert.equal(
      skills.length,
      0,
      "no skill must be forged when the provider is invalid",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("forge --provider anthropic is accepted (reaches the --task check, not over-rejected)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-args-pos-"));
  try {
    // A valid provider must NOT trip the provider guard. With no --task, the
    // next validation fires ("--task is required", exit 2) — proving the valid
    // provider value was accepted and parseForgeArgs returned normally.
    const r = await execa(
      "node",
      ["--import", "tsx", "src/index.ts", "forge", "--provider", "anthropic"],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(r.exitCode, 2, "missing --task exits 2");
    const combined = (r.stderr || "") + (r.stdout || "");
    assert.doesNotMatch(combined, PROVIDER_ERR, "valid provider must not be rejected");
    assert.match(combined, /is required/, "reaches the --task-required check");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// v0.8.0 fix-ui-port-handling: `ui --port abc` used to reach @hono/node-server,
// which rejected NaN with its own internal message and exit 1. The CLI must
// reject a non-integer/out-of-range port itself with a usage error (exit 2).
test("ui --port <invalid> is rejected at the CLI boundary (exit 2, no server started)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-ui-port-"));
  try {
    for (const bad of ["abc", "99999", ""]) {
      const r = await execa(
        "node",
        ["--import", "tsx", "src/index.ts", "ui", "--port", bad],
        {
          cwd: ROOT,
          env: { ...process.env, CAPFORGE_HOME: home },
          reject: false,
          timeout: 30_000,
        },
      );
      assert.equal(r.exitCode, 2, `--port ${JSON.stringify(bad)} must exit 2`);
      assert.match(
        (r.stderr || "") + (r.stdout || ""),
        /--port must be an integer between 0 and 65535/,
        `--port ${JSON.stringify(bad)} must print the CLI diagnostic`,
      );
    }
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// v0.9.0 fix-cli-unknown-flag-rejected: an unmatched "-"-prefixed token used
// to fall through parseForgeArgs, so `--provder openai` (typo) was silently
// dropped and forge succeeded with the mock provider. Every CLI verb must
// reject an unknown flag with exit 2 before doing any work.
test("forge rejects an unknown flag (exit 2, no skill forged)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-unknown-forge-"));
  try {
    const r = await execa(
      "node",
      [
        "--import",
        "tsx",
        "src/index.ts",
        "forge",
        "--task",
        "examples/task-slugify.json",
        "--provder",
        "openai",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(r.exitCode, 2, "an unknown flag is a usage error (exit 2)");
    assert.match(
      (r.stderr || "") + (r.stdout || ""),
      /unknown option: --provder/,
      "the diagnostic names the unrecognized flag",
    );
    const skills = await readdir(join(home, "skills")).catch(() => []);
    assert.equal(skills.length, 0, "no skill may be forged for an unknown flag");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("ui rejects an unknown flag (exit 2, no server started)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-unknown-ui-"));
  try {
    const r = await execa(
      "node",
      ["--import", "tsx", "src/index.ts", "ui", "--prot", "8080"],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(r.exitCode, 2, "an unknown ui flag is a usage error (exit 2)");
    assert.match(
      (r.stderr || "") + (r.stdout || ""),
      /unknown option: --prot/,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("promote rejects an unknown flag (exit 2, no copy)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-unknown-promote-"));
  const target = await mkdtemp(join(tmpdir(), "capforge-cli-unknown-target-"));
  const id = "slugify-a-string-a3c15efc";
  try {
    const r = await execa(
      "node",
      ["--import", "tsx", "src/index.ts", "promote", id, "--forc"],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home, CLAUDE_SKILLS_DIR: target },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(r.exitCode, 2, "an unknown promote flag is a usage error (exit 2)");
    assert.match(
      (r.stderr || "") + (r.stdout || ""),
      /unknown option: --forc/,
    );
    await assert.rejects(
      () => access(join(target, id, "SKILL.md")),
      "a rejected promote must copy nothing",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});

test("promote --force still copies a signed skill", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-force-"));
  const target = await mkdtemp(join(tmpdir(), "capforge-cli-force-target-"));
  try {
    const forged = await execa(
      "node",
      [
        "--import",
        "tsx",
        "src/index.ts",
        "forge",
        "--task",
        "examples/task-slugify.json",
        "--mock",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home, ANTHROPIC_API_KEY: "", OPENAI_API_KEY: "" },
        reject: false,
        timeout: 60_000,
      },
    );
    assert.equal(forged.exitCode, 0, forged.stderr);
    const m = /forged skill:\s*(\S+)/.exec(forged.stdout || "");
    assert.ok(m, "forge prints the derived skill id");
    const id = m![1];

    const p = await execa(
      "node",
      ["--import", "tsx", "src/index.ts", "promote", id, "--force"],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home, CLAUDE_SKILLS_DIR: target },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.equal(p.exitCode, 0, p.stderr);
    await access(join(target, id, "SKILL.md"));
  } finally {
    await rm(home, { recursive: true, force: true });
    await rm(target, { recursive: true, force: true });
  }
});
