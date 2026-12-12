import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";

// v0.8.0 fix-init-clobbers-existing-config: cmdInit used to call
// saveConfig({provider:"auto",model:null}) unconditionally, so re-running
// `capforge init` silently reset the user's provider/model — the only
// configuration surface the product has (config.json). Re-running init must
// leave an existing config alone and report the effective provider.

const ROOT = fileURLToPath(new URL("../", import.meta.url));

function runInit(home: string) {
  return execa("node", ["--import", "tsx", "src/index.ts", "init"], {
    cwd: ROOT,
    env: { ...process.env, CAPFORGE_HOME: home },
    reject: false,
    timeout: 30_000,
  });
}

test("init preserves an existing config.json and reports the effective provider", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-init-"));
  try {
    const first = await runInit(home);
    assert.equal(first.exitCode, 0, first.stderr);

    const configPath = join(home, "config.json");
    const chosen = { provider: "openai", model: "gpt-4o-mini" };
    await writeFile(configPath, JSON.stringify(chosen) + "\n", "utf8");

    const second = await runInit(home);
    assert.equal(second.exitCode, 0, second.stderr);
    assert.deepEqual(
      JSON.parse(await readFile(configPath, "utf8")),
      chosen,
      "re-running init must not overwrite the user's provider/model",
    );
    assert.match(
      (second.stdout || "") + (second.stderr || ""),
      /provider: openai\s+model: gpt-4o-mini/,
      "init must report the config that is actually in effect",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("init writes the default config when none exists", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-init-default-"));
  try {
    const r = await runInit(home);
    assert.equal(r.exitCode, 0, r.stderr);
    assert.deepEqual(JSON.parse(await readFile(join(home, "config.json"), "utf8")), {
      provider: "auto",
      model: null,
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// v0.9.0 fix-bom-normalization-json-inputs: readFile keeps a leading U+FEFF,
// which JSON.parse rejects, so a BOM-prefixed config.json used to be ignored
// and init reported the default. The pin must be read on the CLI path.
test("init reads a BOM-prefixed config.json and reports its provider/model", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-bomcfg-"));
  try {
    const text = "\uFEFF" + JSON.stringify({ provider: "openai", model: "gpt-4o" }) + "\n";
    await writeFile(join(home, "config.json"), text, "utf8");

    const r = await runInit(home);
    assert.equal(r.exitCode, 0, r.stderr);
    assert.match(
      (r.stdout || "") + (r.stderr || ""),
      /provider: openai\s+model: gpt-4o/,
      "init must report the provider/model stored in a BOM-prefixed config",
    );
    assert.equal(
      await readFile(join(home, "config.json"), "utf8"),
      text,
      "init must not rewrite a readable existing config",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

// v0.9.0 fix-config-load-fails-closed-on-unreadable-file: a malformed
// config.json used to be silently discarded, so `capforge forge` exited 0 with
// a mock-forged, signed skill and no diagnostic. It must now fail with the
// config.json message and forge nothing.
test("forge fails closed when config.json is malformed (no silent mock forge)", async () => {
  const home = await mkdtemp(join(tmpdir(), "capforge-cli-badcfg-"));
  try {
    await writeFile(
      join(home, "config.json"),
      '{"provider":"openai","model":"gpt-4o-mini",}\n',
      "utf8",
    );
    const r = await execa(
      "node",
      [
        "--import",
        "tsx",
        "src/index.ts",
        "forge",
        "--task",
        "examples/task-slugify.json",
      ],
      {
        cwd: ROOT,
        env: { ...process.env, CAPFORGE_HOME: home },
        reject: false,
        timeout: 30_000,
      },
    );
    assert.notEqual(r.exitCode, 0, "a malformed config must not exit 0");
    const combined = (r.stderr || "") + (r.stdout || "");
    assert.match(combined, /config\.json/, "the diagnostic names config.json");
    assert.match(combined, /invalid/, "the diagnostic says the config is invalid");
    const skills = await readdir(join(home, "skills")).catch(() => []);
    assert.equal(skills.length, 0, "no skill must be forged from an unreadable config");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
