# Changelog

All notable changes to capforge are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.0] - 2026-12-12

### Fixed
- **The forge UI shows a promote response's `error` field** — the browser promote handler only read `promoted`/`reason`, so any `{ "error": "..." }` body surfaced as `refused: unknown`. It now shows the `error` message and keeps `reason` for the domain-level unsigned/tampered refusals, so a rejected promote is not silent. A regression test drives the shipped inline script in a Node `vm` against error, success and refusal responses. (`src/ui/forge.html`, `test/forge-ui.test.ts`)
- **The forced-provider rejection is locked through `synthesize()`** — the v0.9.0 amendment requires `resolveProvider`'s existing rejection to stay intact; a regression test now asserts that an invalid forced provider throws before the mock branch instead of silently forging offline. (`test/synthesize.test.ts`)
- **The ed25519 keypair is preserved and validated** — `loadOrCreateKeypair` treated any read failure as "no keypair" and generated a fresh pair, so deleting only `keys/ed25519.pub` and re-running `init` destroyed the secret (the only copy of the identity), and an empty, truncated, or foreign pubkey produced artifacts that `verify` reported INVALID. `ed25519.sec` is now authoritative: a missing or mismatched pubkey is re-derived with `ed.getPublicKey`, a fresh pair is generated only when the secret is absent, and an unreadable or invalid secret throws a path-naming diagnostic instead of rotating. Pair creation writes the secret exclusively (`wx`) and the pubkey atomically. (`src/forge/sign.ts`, `test/sign.test.ts`)
- **Provenance delimiters are escaped in the embedded record** — `embedProvenance` interpolated the record JSON verbatim between the `<!-- capforge:provenance -->` markers, and JSON does not escape `<`, so a task field containing the literal close marker (a goal, example input, expected assert, or the synthesized body) truncated the block; a skill forge had just signed then re-read as unsigned/INVALID and was refused by promote. The serialized record now escapes `<` as `\u003c` (valid JSON, parses back losslessly), and `splitProvenance` anchors the record on the block's own open marker — the last open marker in the file — so a marker-shaped sequence in the signed body, including a lone open marker without its close, can neither start nor truncate the record. (`src/forge/provenance.ts`, `test/provenance.test.ts`)
- **A failing re-forge no longer truncates a signed skill** — an id is derived from the synthesized name/body/script, so the same goal with a different failing `expected_assert` could target an already-signed id and `persistUnsigned` overwrote the signed `SKILL.md` with the unsigned candidate. A failing forge now detects an existing signed artifact, keeps it byte-identical, writes the failed candidate as `attempt-<timestamp>.md` plus `test-result.json`, and unsigned persistence removes any stale `forge-record.json`. (`src/forge/provenance.ts`, `test/provenance.test.ts`)
- **A malformed `config.json` fails closed** — `loadConfig` returned `{provider:"auto",model:null}` for every read or parse failure, so a config with a JSON syntax error silently forged via the mock (or an unconfigured vendor) and exited 0. Only ENOENT now defaults; any other read or parse failure throws `config.json is invalid: <message>`, which the CLI prints and `POST /api/forge` returns as JSON. (`src/observe/intake.ts`, `src/index.ts`, `src/server.ts`, `test/intake.test.ts`, `test/cli-init.test.ts`, `test/server.test.ts`)
- **Unrecognized CLI flags are rejected** — `forge --provder openai` (a typo) was silently dropped and a mock skill was forged and signed with exit 0; `ui --prot 8080` and `promote <id> --forc` had the same hole. All three now exit 2 with `unknown option: <token>` before any forge, bind, or copy, while recognized flags and `promote --force` behave as before. (`src/index.ts`, `test/cli-args.test.ts`)
- **`POST /api/skills/:id/promote` rejects an invalid body** — an unparseable body, `{"targetDir": 42}`, and `{"targetDir": ""}` all returned 200 and installed into the live `~/.claude/skills` (or a cwd-relative path). The handler now returns 400 for invalid JSON or a present-but-invalid `targetDir`, and only an absent field selects the default directory. (`src/server.ts`, `test/server.test.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.9.0`.
- Package version `0.8.0` → `0.9.0`; `VERSION`, `src/index.ts`, `src/skill/schema.ts`, the `/api/health` fallback and `web/site.json` `meta.content_version` are in lockstep.
- `test/version-consistency.test.ts` now requires the *latest* `CHANGELOG` heading to equal the package version (not merely any matching heading), so an out-of-order or stale entry fails CI.

## [0.8.0] - 2026-11-05

### Fixed
- **`capforge init` no longer resets an existing `config.json`** — `cmdInit` (`src/index.ts`) wrote the default config unconditionally, so re-running the onboarding command silently replaced the user's `provider`/`model` with `auto`/`null`. The keypair and skill store were preserved, which made the command look idempotent while it destroyed the only configuration surface the product has (there is no `capforge config` command; a hand-edited `config.json` is a supported input). The default is now written only on first init, `init` reports the provider/model actually in effect, and a re-run leaves an existing config byte-identical. (`src/observe/intake.ts`, `src/index.ts`, `test/cli-init.test.ts`)
- **`capforge ui` port handling** — three defects in one place: `--port 0` bound an ephemeral port but printed and opened the unusable `http://127.0.0.1:0/` URL; a second instance on a busy port died with a raw `Unhandled 'error' event` / `listen EADDRINUSE` stack trace; and a non-numeric `--port` reached `@hono/node-server`, which rejected it with its own internal message and exit `1`. `--port` is now validated at the CLI boundary (integer `0`–`65535`, otherwise exit `2` with a usage diagnostic), `startServer` awaits the bind and rejects with the listen error, the opener URL is built from the port the OS actually bound, and `cmdUi` reports `EADDRINUSE` as a one-line diagnostic instead of an unhandled stack. (`src/index.ts`, `src/server.ts`, `test/cli-args.test.ts`, `test/server.test.ts`)
- **Every `/api/*` failure now answers JSON** — an invalid `provider` stored in a hand-edited `config.json` makes `resolveProvider` throw (the v0.7.0 guard), but `createApp` had no `onError` handler, so `POST /api/forge` returned Hono's default `500` with `content-type: text/plain` and the body `Internal Server Error`. The forge UI parses every response with `await r.json()`, so it showed a JSON `SyntaxError` instead of the provider diagnostic. An app-level error handler now answers `{ "error": "<message>" }` with a JSON content type. (`src/server.ts`, `test/server.test.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.8.0`.
- Package version `0.7.0` → `0.8.0`.
- **`package-lock.json` resynced** — its root entry was still frozen at `"version": "0.1.0"` and `"license": "MIT"` from the first release, contradicting `package.json` (`0.7.0`, `Apache-2.0`) and `LICENSE`. The lockfile is regenerated and `test/version-consistency.test.ts` now asserts the lockfile's root version and license agree with the manifest, so a future bump cannot leave them behind again.

## [0.7.0] - 2026-09-28

### Fixed
- **A skill script that cannot execute is never reported as passing (and never signed)** — with `reject:false`, execa resolves a *spawn failure* (a script that cannot execute: `ENOEXEC` from a shebang-less script on macOS/BSD, or a shebang pointing at a missing interpreter) with `failed:true` and `exitCode:undefined`. The v0.2.0 timeout fix handled the timeout path, but `r.exitCode ?? 0` in `runOne` (`src/forge/test.ts`) still coerced a script that never ran to `EXIT=0` with empty stdout, so an `expected_assert` tolerating empty output (e.g. `[ "$EXIT" = "0" ]`) passed and the unexecutable skill was ed25519-signed — a false-pass in the m2 "never sign a failing skill" gate. A spawn failure is now a failed run: exit `126`, forced `assert_pass=false`, and the spawn reason in the trace stderr. (`src/forge/test.ts`, `test/test-runner.test.ts`)
- **The v0.6.0 invalid-provider fix is completed at the remaining boundaries** — v0.6.0 rejects an invalid `--provider` at the CLI boundary, but `POST /api/forge` still accepted any provider string (`src/server.ts`), which `resolveProvider` treated as a forced provider: with no API keys that produced an opaque `500 "Internal Server Error"` from an undefined model id deep in the AI SDK, and with `OPENAI_API_KEY` set it silently forged via OpenAI — the exact silent-intent-drop v0.6.0 closed. The HTTP boundary now returns the CLI's diagnostic as a `400`, and `resolveProvider` (`src/forge/synthesize.ts`) throws a descriptive error on a forced provider outside `anthropic`/`openai` (covering a hand-edited `config.json`, which `loadConfig` spreads unvalidated). (`src/server.ts`, `src/forge/synthesize.ts`, `test/server.test.ts`, `test/synthesize.test.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.7.0`.
- Package version `0.6.0` → `0.7.0`.

## [0.6.0] - 2026-09-08

### Fixed
- **Version surfaces in lockstep — `web/site.json` now carries a `content_version`** — the live site (`capforge.lei6393.com`, built from `web/site.json` by the GitHub Pages `web-factory` workflow) had no `content_version` field at all, so the published site could not reflect the shipped tag and the site-refresh step had nothing to bump. Every other version surface was already at `0.5.0` (`VERSION`, `package.json`, `src/index.ts` `VERSION`, `src/skill/schema.ts` `FORGE_VERSION`, `src/server.ts` `/api/health` fallback, `CHANGELOG`), but the site was a version-drift blind spot — exactly the failure mode the sibling `cachepin` repo hit ("content_version had been frozen two minors behind the shipped tag"). All six surfaces are now bumped to `0.6.0` in lockstep, `web/site.json` carries `meta.content_version: "v0.6.0"`, and a new `test/version-consistency.test.ts` asserts they all agree (so a future bump that touches only one re-opens the drift under CI).
- **`capforge forge --provider <invalid>` is no longer silently swallowed** — `parseForgeArgs` (`src/index.ts`) validated the `--provider` value but dropped an invalid one silently (`if (p === "anthropic" || p === "openai") o.provider = p;`), so `--provider gemini` (or a typo like `--provider anthopic`) left `o.provider` undefined with no error and forged via mock/anthropic with exit `0` — the user's explicit provider choice was a silent no-op that returned success. An invalid `--provider` value is now rejected at the CLI boundary with `forge: --provider must be 'anthropic' or 'openai', got: "<value>"` and exit `2`, matching the existing usage-error pattern (`!o.task`, `validSkillId`). A new `test/cli-args.test.ts` locks the rejection.

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.6.0`.
- Package version `0.5.0` → `0.6.0`.

## [0.5.0] - 2026-08-31

### Fixed
- **A skill dir with no `SKILL.md` no longer crashes `capforge verify` / the detail API / `capforge promote`** — `verifySkill` (`src/forge/provenance.ts`) called `readForgedSkillText` outside the try/catch that v0.3.0 added to guard `splitProvenance`, so a skill dir whose `SKILL.md` write never completed (a forge process killed mid-write after `mkdir`, or an externally deleted file) threw `ENOENT` and propagated: it crashed `capforge verify <id>`, returned `500` from `GET /api/skills/:id` (`src/server.ts`), and crashed `capforge promote <id>` (`src/promote/review.ts` calls `verifySkill`). This is the same blast radius the v0.2.0 (list) and v0.3.0 (verify/detail/promote corrupt-provenance) fixes intended to close, but those guards wrapped only `splitProvenance`, not the upstream `readFile` that feeds it — so a missing file (rather than corrupt JSON) still escaped the guard. `listForgedSkills` already tolerated this (`readFile.catch` + skip); the read is now guarded in `verifySkill` (returns a non-throwing invalid result) and in the detail endpoint (returns a `404` missing-marker instead of `500`), so `promote` degrades gracefully because `verifySkill` no longer throws.
- **CLI skill-id traversal closed on `capforge verify` / `capforge promote`** — v0.4.0 added `validSkillId` checks at the HTTP handler boundary (`src/server.ts`) but the CLI commands `cmdVerify` and `cmdPromote` (`src/index.ts`) passed `args[0]` straight to `verifySkill` / `reviewAndPromote`, which read and write via `skillDir(id, home) = join(skillsDir(home), id)`. `path.join` normalizes `..`, so `capforge verify "../../<path>"` read a `SKILL.md` outside the capforge store and `capforge promote "../../<path>"` reached the write path `join(targetDir, id, "SKILL.md")`. The shared domain functions validate nothing themselves, so the v0.4.0 contract ("reject any id that is not a real skill id before lookup") was fulfilled only on the HTTP path. The id is now shape-checked at the CLI entry points too (exit `2` with an "invalid skill id" error), completing the v0.4.0 traversal guard across every entry point.

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.5.0`.
- Package version `0.4.0` → `0.5.0`.

## [0.4.0] - 2026-08-23

### Fixed
- **Path-traversal read of arbitrary `SKILL.md` via `GET /api/skills/:id`** — the `:id` path param flowed unvalidated into `skillDir(id, home) = join(home, "skills", id)`. Hono decodes `%2F`, so a `../`-encoded id (`GET /api/skills/..%2F..%2F.claude%2Fskills%2Fvictim`) escaped the capforge store via `path.join`'s normalization, and the tokenless detail endpoint returned a foreign `SKILL.md` with `200`. The same unvalidated `id` also drove the secret-gated `POST /api/skills/:id/promote` write path (`reviewAndPromote -> join(targetDir, id)`), so the read traversal was a write-traversal precondition. The id is now shape-checked (`/^[a-z0-9-]+-[0-9a-f]{8}$/`, the `deriveSkillId` contract) at the server boundary before lookup on `GET /api/skills/:id`, `POST /api/skills/:id/verify`, and `POST /api/skills/:id/promote`, closing both the read traversal and the promote write traversal for one version bump. (`src/observe/intake.ts`, `src/server.ts`)
- **Startup secret no longer leaked in the opener argv** — `cmdUi` built `http://127.0.0.1:<port>/?capforge_token=<secret>` and ran `exec(opener + " " + url)`, putting the 128-bit startup secret in the `open`/`xdg-open` process argv, which is world-readable via `ps` on shared/multi-user hosts. A second local user who read it could drive the secret-gated `POST /api/forge` (shell-exec of caller-supplied `task.expected_assert`) and `POST /api/skills/:id/promote` (writes a `SKILL.md` to a caller-supplied `targetDir`) as the victim — exactly the shell-exec/file-write surface the v0.2.0 origin-guard closed. The opener now receives a tokenless `http://127.0.0.1:<port>/`, and the browser receives the secret via an `HttpOnly` + `SameSite=Strict` `capforge_token` cookie set on `GET /` (read by `requireSecret`). The token-bearing URL is still printed to the user's own terminal for non-browser use, but never as an opener argv. (`src/server.ts`, `src/index.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.4.0`.
- Package version `0.3.0` → `0.4.0`.

## [0.3.0] - 2026-08-07

### Fixed
- **Forge UI browser flow no longer 403-ed against the startup secret** — v0.2.0's origin guard made `startServer` always generate a startup secret required on every state-changing POST (`/api/forge`, `/api/skills/:id/verify`, `/api/skills/:id/promote`), but `cmdUi` (`src/index.ts`) opened a tokenless URL and the frontend (`src/ui/forge.html`) sent no `x-capforge-secret` header and never read `?capforge_token=` — so from the browser every forge/verify/promote returned `403 forbidden: missing or invalid capforge secret` and the m3 "click Promote" demo was broken end-to-end. `cmdUi` now opens `http://127.0.0.1:<port>/?capforge_token=<secret>` and `forge.html` reads the token from `location.search` and sends it as `x-capforge-secret` on the forge + promote POSTs. (`src/index.ts`, `src/ui/forge.html`)
- **One corrupt provenance block no longer crashes `verify` / `promote` / the detail API** — v0.2.0's corrupt-provenance guard wrapped `splitProvenance` in try/catch only inside `listForgedSkills`, so a malformed `<!-- capforge:provenance -->` block (e.g. a half-written `SKILL.md` from a process killed mid-forge) still crashed `capforge verify`, `capforge promote`, the `GET /api/skills/:id` detail endpoint, and the promote API — the same blast radius the v0.2.0 fix meant to close. `splitProvenance` is now guarded in `verifySkill` (returns a non-throwing invalid result) and in the detail endpoint (returns a 422 corrupt marker); `reviewAndPromote` degrades gracefully because it calls `verifySkill`. (`src/forge/provenance.ts`, `src/server.ts`, `src/promote/review.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.3.0`.
- Package version `0.2.0` → `0.3.0`.

## [0.2.0] - 2026-08-03

### Fixed
- **Timeout no longer reports exit 0 (m2 gate)** — with `execa` `reject:false` a timed-out skill run resolved with `exitCode===undefined` and `r.exitCode ?? 0` coerced it to exit 0, so a hung skill passed its assert, was marked `test.pass=true`, and got ed25519-signed. A timeout now maps to exit 124 and forces `assert_pass=false`, so a skill that hangs past the timeout is never signed. (`src/forge/test.ts`)
- **One corrupt provenance block no longer breaks `capforge list`** — `splitProvenance` was called outside any try/catch in `listForgedSkills` while the sibling `parseSkillMarkdown` call was guarded; a malformed `<!-- capforge:provenance -->` block (e.g. a half-written `SKILL.md` from a process killed mid-forge) threw and broke the whole `list` command and the `GET /api/skills` endpoint. `splitProvenance` is now guarded and a corrupt skill surfaces as a `signed=false` summary entry instead of crashing the listing. (`src/forge/provenance.ts`)
- **Signature now commits to the full ForgeRecord, not only the skill text** — the ed25519 signature previously committed only to `skillMd`, so `record.test` / `record.synthesis` / `record.origin` / `record.provenance` were parsed from unsigned embedded JSON and were not tamper-evident: editing `record.test.pass`, `record.synthesis.model`, or `record.origin` left `sig_valid===true`, breaking the integrity guarantee for exactly the metadata a shared skill carries. The signature now commits to canonical (stable-JSON) bytes of the skill text plus the full record minus its `signature` sub-object, so any metadata tamper invalidates the signature. (`src/forge/provenance.ts`)
- **Forge UI server gated on request origin** — the local forge UI server bound `127.0.0.1` with no Host/Origin/CSRF guard while `POST /api/forge` shell-executes caller-supplied `task.expected_assert` and `POST /api/skills/:id/promote` writes to a caller-supplied `targetDir`; DNS rebinding (which defeats CORS and looks same-origin to the browser) yielded arbitrary shell execution as the user. The server now rejects non-loopback `Host` headers and requires a startup secret token (printed at startup, passed via `x-capforge-secret` header or `?capforge_token=`) on state-changing POSTs. (`src/server.ts`)

### Changed
- Bumped the forge protocol version (`FORGE_VERSION`) stamped into every `ForgeRecord.provenance` to `0.2.0`.
- Package version `0.1.0` → `0.2.0`.

## [0.1.0] - 2026-07-12

### Added
- `capforge init` — create `~/.capforge` (ed25519 keypair, skill store, config).
- `capforge forge --task <path|json|->` — the observe → synthesize → test → sign → provenance loop; writes a candidate `SKILL.md` to `~/.capforge/skills/<id>/`. The test gate refuses to sign a skill that fails its own test.
- `capforge verify <id>` — reports test-pass + signature-valid (ed25519) on a forged skill; detects body tampering.
- `capforge list` / `capforge promote <id>` / `capforge ui` — store listing, promote-to-`~/.claude/skills/`, and a local Hono forge UI with a capability graph + promote button.
- **ForgeRecord** primitive — a tested, signed, provenance-tagged unit of agent capability, embedded as a `<!-- capforge:provenance -->` block inside the SKILL.md so signed skills stay portable and self-contained.
- BYO-LLM-key synthesis via the Vercel AI SDK (Anthropic / OpenAI), plus a deterministic `--mock` synthesizer for offline, test, and demo runs.
- Animated dark/light hero + architecture SVGs, bilingual README (en + zh-CN), a vhs-rendered demo gif, and CI / release / demo GitHub Actions workflows.
