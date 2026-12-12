import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ed from "@noble/ed25519";
import {
  loadOrCreateKeypair,
  signMessage,
  verifyMessage,
} from "../src/forge/sign.js";

test("loadOrCreateKeypair generates + persists a hex keypair", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-"));
  try {
    const kp = await loadOrCreateKeypair(dir);
    assert.match(kp.pubkey, /^[0-9a-f]{64}$/);
    assert.match(kp.seckey, /^[0-9a-f]{64}$/);
    const pubBefore = await readFile(join(dir, "ed25519.pub"), "utf8");
    const secBefore = await readFile(join(dir, "ed25519.sec"), "utf8");
    // re-load returns the same pair (persisted, byte-identical)
    const kp2 = await loadOrCreateKeypair(dir);
    assert.equal(kp2.pubkey, kp.pubkey);
    assert.equal(kp2.seckey, kp.seckey);
    assert.equal(await readFile(join(dir, "ed25519.pub"), "utf8"), pubBefore);
    assert.equal(await readFile(join(dir, "ed25519.sec"), "utf8"), secBefore);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// v0.9.0 fix-keypair-identity-preservation-and-validation: the old loader
// generated a fresh pair on ANY read failure, so deleting only ed25519.pub and
// re-running init rotated the identity (destroying the only secret). The secret
// is now authoritative and the pubkey is re-derived from it.
test("keypair identity: deleting only ed25519.pub restores it from the secret", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-restore-"));
  try {
    const kp = await loadOrCreateKeypair(dir);
    const secBefore = await readFile(join(dir, "ed25519.sec"), "utf8");
    await rm(join(dir, "ed25519.pub"));

    const restored = await loadOrCreateKeypair(dir);
    assert.equal(restored.seckey, kp.seckey, "the secret must not rotate");
    assert.equal(restored.pubkey, kp.pubkey, "the identity must be preserved");
    assert.equal(
      await readFile(join(dir, "ed25519.sec"), "utf8"),
      secBefore,
      "ed25519.sec must stay byte-identical",
    );
    const derived = Buffer.from(
      await ed.getPublicKey(Buffer.from(restored.seckey, "hex")),
    ).toString("hex");
    assert.equal(restored.pubkey, derived, "pub must be ed.getPublicKey(sec)");
    assert.equal(
      await readFile(join(dir, "ed25519.pub"), "utf8"),
      derived + "\n",
      "the missing pubkey is rewritten from the secret",
    );
    // the restored pair still signs and verifies
    const sig = await signMessage("payload", restored.seckey);
    assert.equal(verifyMessage("payload", sig, restored.pubkey), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("keypair validation: an empty, truncated, or foreign pubkey is repaired from the secret", async () => {
  const cases: Array<{ label: string; pub: string }> = [
    { label: "empty", pub: "" },
    { label: "truncated", pub: "a".repeat(63) },
    { label: "foreign", pub: "cd".repeat(32) },
  ];
  for (const c of cases) {
    const dir = await mkdtemp(join(tmpdir(), "capforge-keys-repair-"));
    try {
      const kp = await loadOrCreateKeypair(dir);
      await writeFile(join(dir, "ed25519.pub"), c.pub + "\n", "utf8");

      const fixed = await loadOrCreateKeypair(dir);
      assert.equal(fixed.seckey, kp.seckey, `${c.label}: secret is unchanged`);
      assert.equal(fixed.pubkey, kp.pubkey, `${c.label}: pub is re-derived`);
      assert.equal(
        (await readFile(join(dir, "ed25519.pub"), "utf8")).trim(),
        fixed.pubkey,
        `${c.label}: on-disk pub matches the secret`,
      );
      // never a pair where pub != ed.getPublicKey(sec)
      const derived = Buffer.from(
        await ed.getPublicKey(Buffer.from(fixed.seckey, "hex")),
      ).toString("hex");
      assert.equal(fixed.pubkey, derived, `${c.label}: pub == getPublicKey(sec)`);
      const sig = await signMessage("m", fixed.seckey);
      assert.equal(verifyMessage("m", sig, fixed.pubkey), true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("keypair validation: an invalid secret throws a path-naming diagnostic and does not sign", async () => {
  for (const bad of ["abc", "a".repeat(63), "z".repeat(64)]) {
    const dir = await mkdtemp(join(tmpdir(), "capforge-keys-badsec-"));
    try {
      await mkdir(dir, { recursive: true });
      const secPath = join(dir, "ed25519.sec");
      await writeFile(secPath, bad + "\n", "utf8");

      await assert.rejects(
        () => loadOrCreateKeypair(dir),
        (e: Error) =>
          /keypair unreadable\/corrupted/.test(e.message) &&
          e.message.includes(secPath),
        "an invalid secret must be reported, not rotated into a new pair",
      );
      // no silent rotation: the bad secret is untouched and no pub was minted
      assert.equal(await readFile(secPath, "utf8"), bad + "\n");
      await assert.rejects(() => readFile(join(dir, "ed25519.pub"), "utf8"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

test("sign + verify round-trips; a tampered message fails verification", async () => {
  const dir = await mkdtemp(join(tmpdir(), "capforge-keys-"));
  const kp = await loadOrCreateKeypair(dir);
  const msg = "the skill body";
  const sig = await signMessage(msg, kp.seckey);
  assert.equal(verifyMessage(msg, sig, kp.pubkey), true);
  assert.equal(verifyMessage(msg + "!", sig, kp.pubkey), false);
  assert.equal(verifyMessage(msg, "00".repeat(64), kp.pubkey), false);
});
