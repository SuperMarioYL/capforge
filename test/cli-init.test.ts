import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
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
