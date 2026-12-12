#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { exec } from "node:child_process";
import {
  capforgeHome,
  claudeSkillsDir,
  configPath,
  ensureConfig,
  intakeTask,
  keysDir,
  loadConfig,
  skillsDir,
  validSkillId,
} from "./observe/intake.js";
import { loadOrCreateKeypair } from "./forge/sign.js";
import {
  forge,
  listForgedSkills,
  verifySkill,
  type ForgeResult,
} from "./forge/provenance.js";
import { reviewAndPromote } from "./promote/review.js";
import { startServer } from "./server.js";

/**
 * capforge CLI.
 *
 *   init | forge | verify | list | promote | ui
 *
 * Hand-rolled argument parsing — no CLI framework dep. The only verbs v0.1
 * needs are a handful of fixed-shape commands, so a switch + tiny flag loop
 * is smaller and more transparent than pulling in a parser.
 */

const VERSION = "0.9.0";

function usage(): string {
  return [
    `capforge ${VERSION} — just-in-time capability forge for agentic coding agents`,
    "",
    "usage:",
    "  capforge init                              create ~/.capforge (keypair, store, config)",
    "  capforge forge --task <path|json|->        observe → synthesize → test → sign → provenance",
    "         [--mock] [--provider anthropic|openai] [--model <id>]",
    "  capforge verify <id>                       report test-pass + signature-valid",
    "  capforge list                              list forged skills in the store",
    "  capforge promote <id>                      promote a signed skill to ~/.claude/skills/",
    "  capforge ui [--port 7777]                  open the local skill-forge UI",
    "  capforge --version | --help",
    "",
    "env:",
    "  ANTHROPIC_API_KEY / OPENAI_API_KEY   BYO model keys (read at forge time)",
    "  CAPFORGE_HOME                        override ~/.capforge (default)",
    "  CLAUDE_SKILLS_DIR                    override ~/.claude/skills (promote target)",
  ].join("\n");
}

async function main(argv: string[]): Promise<number> {
  const args = argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    console.log(usage());
    return 0;
  }
  if (cmd === "--version" || cmd === "-v") {
    console.log(VERSION);
    return 0;
  }

  switch (cmd) {
    case "init":
      return cmdInit();
    case "forge":
      return cmdForge(args.slice(1));
    case "verify":
      return cmdVerify(args.slice(1));
    case "list":
      return cmdList();
    case "promote":
      return cmdPromote(args.slice(1));
    case "ui":
      return cmdUi(args.slice(1));
    default:
      console.error("unknown command: " + cmd + "\n");
      console.error(usage());
      return 2;
  }
}

async function cmdInit(): Promise<number> {
  const home = capforgeHome();
  await mkdir(keysDir(home), { recursive: true });
  await mkdir(skillsDir(home), { recursive: true });
  const kp = await loadOrCreateKeypair(keysDir(home));
  // v0.8.0 (fix-init-clobbers-existing-config): write the default config only on
  // first init. Re-running init used to reset provider/model to auto/null, which
  // silently discarded the user's only way to pin a synthesizer (config.json).
  const cfg = await ensureConfig(home);
  console.log("capforge initialized at " + home);
  console.log("  ed25519 pubkey: " + kp.pubkey.slice(0, 16) + "…");
  console.log("  skills store:   " + skillsDir(home));
  console.log("  config:         " + configPath(home));
  if (cfg.provider === "auto") {
    console.log(
      "  provider: auto — set ANTHROPIC_API_KEY or OPENAI_API_KEY to forge with an LLM",
    );
  } else {
    console.log(
      "  provider: " + cfg.provider + (cfg.model ? "  model: " + cfg.model : ""),
    );
  }
  return 0;
}

interface ForgeArgs {
  task?: string;
  mock?: boolean;
  provider?: "anthropic" | "openai";
  model?: string;
}

function parseForgeArgs(args: string[]): ForgeArgs {
  const o: ForgeArgs = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--task" || a === "-t") o.task = args[++i];
    else if (a === "--mock") o.mock = true;
    else if (a === "--provider") {
      // v0.6.0 (fix-provider-flag-silently-swallowed): an invalid provider
      // value used to be silently dropped (the old `if (p === "anthropic" ||
      // "openai") o.provider = p;` left o.provider undefined with no error),
      // so `--provider gemini` forged via mock/anthropic with exit 0 and no
      // diagnostic — the user's explicit choice was a silent no-op. Reject it
      // here with a descriptive throw; cmdForge maps this to exit 2, matching
      // the existing usage-error pattern (!o.task / validSkillId).
      const p = args[++i];
      if (p !== "anthropic" && p !== "openai") {
        throw new Error(
          "--provider must be 'anthropic' or 'openai', got: " + JSON.stringify(p),
        );
      }
      o.provider = p;
    } else if (a === "--model") o.model = args[++i];
    // v0.9.0 (fix-cli-unknown-flag-rejected): a "-"-prefixed token matching no
    // recognized option used to fall through unmatched, so a typo like
    // `--provder openai` was silently dropped and forge succeeded with the
    // mock/default provider. Reject it at the boundary; cmdForge maps this to
    // exit 2, matching the other usage errors.
    else if (a.startsWith("-")) throw new Error("unknown option: " + a);
    else if (!o.task) o.task = a;
  }
  return o;
}

async function cmdForge(args: string[]): Promise<number> {
  let o: ForgeArgs;
  try {
    o = parseForgeArgs(args);
  } catch (e) {
    console.error("forge: " + (e instanceof Error ? e.message : String(e)));
    return 2;
  }
  if (!o.task) {
    console.error("forge: --task <path|json|-> is required");
    return 2;
  }
  const home = capforgeHome();
  const task = await intakeTask(o.task);
  const cfg = await loadConfig(home);
  const r: ForgeResult = await forge(task, cfg, {
    home,
    mock: o.mock,
    provider: o.provider,
    model: o.model,
  });

  console.log("forged skill: " + r.id);
  console.log("  dir:        " + r.dir);
  console.log(
    "  model:      " + (r.record?.synthesis.model ?? "capforge-mock"),
  );
  console.log(
    "  test:       " +
      (r.test.pass ? "PASS" : "FAIL") +
      "  (" +
      r.test.traces.length +
      " example" +
      (r.test.traces.length === 1 ? "" : "s") +
      ")",
  );
  for (const t of r.test.traces.filter((x) => !x.assert_pass)) {
    console.log(
      "    ✗ input=" + JSON.stringify(t.input) + " exit=" + t.exit_code,
    );
  }
  if (r.signed && r.record) {
    console.log(
      "  signed:     ed25519 " + r.record.signature.pubkey.slice(0, 16) + "…",
    );
    console.log("  sig:        " + r.record.signature.sig.slice(0, 24) + "…");
    console.log("  provenance: embedded in SKILL.md");
    console.log("");
    console.log("  verify:     capforge verify " + r.id);
    return 0;
  }
  console.log("  signed:     NO — test failed, refusing to sign");
  console.log("  inspect:    " + r.dir);
  return 1;
}

async function cmdVerify(args: string[]): Promise<number> {
  const id = args[0];
  if (!id) {
    console.error("verify: <id> required");
    return 2;
  }
  // v0.5.0 (fix-cli-skill-id-traversal): v0.4.0 added validSkillId at the HTTP
  // handler boundary but the CLI commands passed args[0] straight to verifySkill
  // / reviewAndPromote, which read/write via skillDir=join(skillsDir(home),id);
  // path.join normalizes "..", so a traversal id read/wrote outside the store.
  // Reject a non-skill id at the CLI entry point too, completing the v0.4.0
  // guard across every entry point.
  if (!validSkillId(id)) {
    console.error("verify: invalid skill id: " + id);
    return 2;
  }
  const v = await verifySkill(id, capforgeHome());
  console.log("skill:       " + v.id);
  console.log("  signed:        " + (v.signed ? "yes" : "no"));
  console.log("  test:          " + (v.test_pass ? "PASS" : "FAIL"));
  console.log("  signature:     " + (v.sig_valid ? "VALID" : "INVALID"));
  if (v.pubkey) console.log("  pubkey:        " + v.pubkey.slice(0, 24) + "…");
  return v.signed && v.sig_valid && v.test_pass ? 0 : 1;
}

async function cmdList(): Promise<number> {
  const list = await listForgedSkills(capforgeHome());
  if (!list.length) {
    console.log("(no forged skills yet — run `capforge forge --task task.json`)");
    return 0;
  }
  for (const s of list) {
    const sig = s.signed ? (s.sig_valid ? "✓sig" : "✗sig") : "unsigned";
    const t = s.test_pass ? "✓test" : "✗test";
    console.log(s.id + "  [" + t + " " + sig + "]  " + s.name + "  (" + s.model + ")");
  }
  return 0;
}

async function cmdPromote(args: string[]): Promise<number> {
  const id = args[0];
  if (!id) {
    console.error("promote: <id> required");
    return 2;
  }
  // v0.5.0 (fix-cli-skill-id-traversal): mirror cmdVerify — reject a non-skill
  // id before it reaches reviewAndPromote's read/write path
  // (join(targetDir, id, "SKILL.md")), closing the CLI traversal the v0.4.0
  // server-side guard left open.
  if (!validSkillId(id)) {
    console.error("promote: invalid skill id: " + id);
    return 2;
  }
  // v0.9.0 (fix-cli-unknown-flag-rejected): walk the flags instead of
  // args.includes("--force"), so a typo (`--forc`) is a usage error rather
  // than a silently ignored flag that promotes without forcing.
  let force = false;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "--force") force = true;
    else if (a.startsWith("-")) {
      console.error("promote: unknown option: " + a);
      return 2;
    }
  }
  const r = await reviewAndPromote(id, { force });
  if (r.promoted) {
    console.log("promoted " + r.id + " → " + r.target);
    console.log("  Claude Code will load it on its next session.");
    return 0;
  }
  console.error("promote refused: " + (r.reason ?? "unknown"));
  return 1;
}

async function cmdUi(args: string[]): Promise<number> {
  let port = 7777;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--port" || a === "-p") {
      // v0.8.0 (fix-ui-port-handling): validate at the CLI boundary. parseInt
      // used to accept "7777abc" and NaN flowed into @hono/node-server, which
      // rejected it with its own internal message and exit 1.
      const raw = args[++i];
      const n = Number(raw);
      if (
        raw === undefined ||
        raw.trim() === "" ||
        !Number.isInteger(n) ||
        n < 0 ||
        n > 65535
      ) {
        console.error(
          "ui: --port must be an integer between 0 and 65535, got: " +
            JSON.stringify(raw ?? ""),
        );
        return 2;
      }
      port = n;
    } else if (a.startsWith("-")) {
      // v0.9.0 (fix-cli-unknown-flag-rejected): mirror parseForgeArgs — an
      // unrecognized flag (`ui --prot 8080`) must be a usage error, not a
      // silently ignored token that starts the server on the default port.
      console.error("ui: unknown option: " + a);
      return 2;
    }
  }
  // v0.4.0 (fix-ui-secret-leaked-in-opener-argv): startServer always
  // generates a startup secret required on every state-changing POST. v0.3.0
  // threaded it through the opened URL (?capforge_token=<secret>), but that put
  // the 128-bit secret in the open/xdg-open argv — world-readable via ps on
  // shared hosts, re-opening the shell-exec/file-write surface the v0.2.0
  // origin-guard closed. The opener now receives a TOKENLESS URL and the
  // browser gets the secret via an HttpOnly cookie set on GET / (read by
  // requireSecret). The token-bearing URL is still printed to the user's own
  // terminal for non-browser use, but never as an opener argv.
  let secret: string;
  let openerUrl: string;
  try {
    ({ secret, openerUrl } = await startServer({ port }));
  } catch (e) {
    // v0.8.0 (fix-ui-port-handling): a busy port used to surface as an
    // unhandled 'error' event with a node stack trace. Report it as the CLI
    // failure it is.
    const code = (e as NodeJS.ErrnoException)?.code;
    console.error(
      code === "EADDRINUSE"
        ? `ui: port ${port} is already in use — retry with --port <port>`
        : "ui: " + (e instanceof Error ? e.message : String(e)),
    );
    return 1;
  }
  console.log("capforge forge UI: " + openerUrl + "?capforge_token=" + secret);
  console.log("  promote target: " + claudeSkillsDir());
  console.log("  (Ctrl-C to stop; the browser gets the secret via an HttpOnly cookie)");
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  exec(opener + " " + openerUrl, () => {
    /* best-effort; ignore errors */
  });
  // run until killed
  return new Promise<number>(() => {});
}

main(process.argv)
  .then((code) => {
    process.exit(code);
  })
  .catch((e) => {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("capforge: error:", msg);
    process.exit(1);
  });
