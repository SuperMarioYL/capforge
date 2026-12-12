import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { nowIso } from "../observe/intake.js";

/**
 * sign — local ed25519. Not a PKI, not a network — a tamper-evident tag so a
 * promoted skill says who forged it and that it passed its own test. ~offline.
 *
 * @noble/ed25519 v2 leaves the sha-512 implementation to the caller; we wire
 * the sync sha512 from @noble/hashes so sign/getPublicKey/verify are hermetic
 * and don't depend on the host's WebCrypto subtle.
 */
(ed.etc as { sha512Sync: unknown }).sha512Sync = sha512;

export interface KeyPair {
  /** hex-encoded ed25519 public key */
  pubkey: string;
  /** hex-encoded ed25519 secret key (never leaves the local store) */
  seckey: string;
}

const PUB_FILE = "ed25519.pub";
const SEC_FILE = "ed25519.sec";
/** A raw ed25519 secret key is 32 bytes = 64 hex characters. */
const SECRET_HEX_RE = /^[0-9a-f]{64}$/;

function keypairError(keysDir: string, file: string, detail: string): Error {
  return new Error(
    `keypair unreadable/corrupted at ${file}: ${detail}; remove ${keysDir} to regenerate`,
  );
}

/** Read a key file, returning null only when it does not exist. */
async function readKeyMaterial(
  keysDir: string,
  path: string,
): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw keypairError(keysDir, path, (e as Error).message);
  }
}

/** Replace a key file atomically (write a sibling temp file, then rename). */
async function writeAtomic(
  path: string,
  data: string,
  mode?: number,
): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  await writeFile(tmp, data, { encoding: "utf8", mode });
  await rename(tmp, path);
}

/**
 * Load the local keypair, generating + persisting one on first run.
 *
 * v0.9.0 (fix-keypair-identity-preservation-and-validation): `ed25519.sec` is
 * the authoritative identity. The old loader wrapped both reads in one
 * try/catch and generated a fresh pair on ANY failure, so deleting only
 * `ed25519.pub` (or an empty/truncated/foreign pubkey) rotated the identity
 * and destroyed the only copy of the secret, and forge could sign with key
 * material that verify then rejected. Read the secret first and:
 *   - derive the public key from it, restoring a missing/mismatched pub;
 *   - generate a fresh pair only when the secret is ENOENT;
 *   - throw a path-naming diagnostic for an unreadable or invalid secret
 *     instead of rotating (a malformed key must never be trusted to sign).
 * The secret is created exclusively ("wx") and the pubkey written atomically,
 * so a failed or interleaved write cannot leave a mismatched pair.
 */
export async function loadOrCreateKeypair(keysDir: string): Promise<KeyPair> {
  const pubPath = join(keysDir, PUB_FILE);
  const secPath = join(keysDir, SEC_FILE);

  const secRaw = await readKeyMaterial(keysDir, secPath);
  if (secRaw === null) {
    return generateKeypair(keysDir, pubPath, secPath);
  }

  const seckey = secRaw.trim();
  if (!SECRET_HEX_RE.test(seckey)) {
    throw keypairError(
      keysDir,
      secPath,
      "ed25519.sec must be 64 hex characters",
    );
  }

  let derived: Uint8Array;
  try {
    derived = await ed.getPublicKey(Buffer.from(seckey, "hex"));
  } catch (e) {
    throw keypairError(keysDir, secPath, (e as Error).message);
  }
  const pubkey = Buffer.from(derived).toString("hex");

  const pubRaw = await readKeyMaterial(keysDir, pubPath);
  if (pubRaw === null || pubRaw.trim() !== pubkey) {
    await mkdir(keysDir, { recursive: true });
    await writeAtomic(pubPath, pubkey + "\n");
  }
  return { pubkey, seckey };
}

async function generateKeypair(
  keysDir: string,
  pubPath: string,
  secPath: string,
): Promise<KeyPair> {
  const seckeyBytes = ed.utils.randomPrivateKey();
  const pubkeyBytes = await ed.getPublicKey(seckeyBytes);
  const seckey = Buffer.from(seckeyBytes).toString("hex");
  const pubkey = Buffer.from(pubkeyBytes).toString("hex");
  await mkdir(keysDir, { recursive: true });
  try {
    // Exclusive create: if another process won the race between our read and
    // this write, reload its pair instead of clobbering it.
    await writeFile(secPath, seckey + "\n", {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      return loadOrCreateKeypair(keysDir);
    }
    throw keypairError(keysDir, secPath, (e as Error).message);
  }
  await writeAtomic(pubPath, pubkey + "\n");
  return { pubkey, seckey };
}

export async function signMessage(
  message: string,
  seckeyHex: string,
): Promise<string> {
  const sig = ed.sign(
    Buffer.from(message, "utf8"),
    Buffer.from(seckeyHex, "hex"),
  );
  return Buffer.from(sig).toString("hex");
}

export function verifyMessage(
  message: string,
  sigHex: string,
  pubkeyHex: string,
): boolean {
  try {
    return ed.verify(
      Buffer.from(sigHex, "hex"),
      Buffer.from(message, "utf8"),
      Buffer.from(pubkeyHex, "hex"),
    );
  } catch {
    return false;
  }
}

/** Sign a SKILL.md blob, returning the signature block fields. */
export async function signSkill(
  skillMd: string,
  keysDir: string,
): Promise<{ pubkey: string; sig: string; signed_at: string }> {
  const kp = await loadOrCreateKeypair(keysDir);
  const sig = await signMessage(skillMd, kp.seckey);
  return { pubkey: kp.pubkey, sig, signed_at: nowIso() };
}
