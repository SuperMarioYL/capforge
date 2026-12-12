import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const FORGE_HTML = fileURLToPath(new URL("../src/ui/forge.html", import.meta.url));

interface MockResponse {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}

function jsonResponse(body: unknown, status = 200): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/**
 * Execute the inline script the server actually serves, inside a Node vm with a
 * minimal DOM shim. This is the browser-side code under test — not a copy — so
 * the promote/forge response handling is exercised without a real browser.
 */
async function loadForgeUi(
  fetchImpl: (url: string) => MockResponse | Promise<MockResponse>,
): Promise<{ sandbox: Record<string, any>; alerts: string[] }> {
  const html = await readFile(FORGE_HTML, "utf8");
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, "forge.html must contain one inline script");
  const script = match[1];

  const alerts: string[] = [];
  const elements = new Map<string, any>();
  const element = (id: string) => {
    let el = elements.get(id);
    if (!el) {
      el = {
        value: "",
        checked: false,
        disabled: false,
        textContent: "",
        innerHTML: "",
        className: "",
        classList: { add() {}, remove() {} },
        addEventListener() {},
        querySelectorAll() {
          return [];
        },
      };
      elements.set(id, el);
    }
    return el;
  };

  const sandbox: Record<string, any> = {
    document: { getElementById: element },
    location: { search: "" },
    URLSearchParams,
    fetch: async (url: string) => fetchImpl(url),
    alert: (message: string) => alerts.push(String(message)),
    console,
    JSON,
    String,
    encodeURIComponent,
  };
  createContext(sandbox);
  runInContext(script, sandbox);

  return { sandbox, alerts };
}

// v0.9.0 (fix-promote-api-rejects-invalid-body): the promote endpoint rejects
// an unparseable body or an invalid targetDir with 400 { error } before any
// write. The browser handler only read promoted/reason, so the diagnostic
// surfaced as "refused: unknown"; it must show the server's message.
test("forge UI (v0.9.0 promote contract): a 400 { error } response shows the diagnostic", async () => {
  const ui = await loadForgeUi((url) =>
    url.includes("/promote")
      ? jsonResponse({ error: "targetDir must be a non-empty string" }, 400)
      : jsonResponse({ skills: [] }),
  );

  await ui.sandbox.promoteSkill("slugify-a-string-a3c15efc");

  assert.deepEqual(ui.alerts, ["refused: targetDir must be a non-empty string"]);
});

test("forge UI: an unparseable promote response degrades to a clear refusal", async () => {
  const ui = await loadForgeUi((url) =>
    url.includes("/promote")
      ? {
          ok: false,
          status: 500,
          json: async () => {
            throw new SyntaxError("Unexpected token I in JSON");
          },
        }
      : jsonResponse({ skills: [] }),
  );

  await ui.sandbox.promoteSkill("slugify-a-string-a3c15efc");

  assert.deepEqual(ui.alerts, ["refused: unknown"]);
});

test("forge UI: a successful promote still reports the target", async () => {
  const ui = await loadForgeUi((url) =>
    url.includes("/promote")
      ? jsonResponse({ promoted: true, target: "/tmp/claude/skills/slugify-a-string-a3c15efc" })
      : jsonResponse({ skills: [] }),
  );

  await ui.sandbox.promoteSkill("slugify-a-string-a3c15efc");

  assert.deepEqual(ui.alerts, [
    "promoted slugify-a-string-a3c15efc → /tmp/claude/skills/slugify-a-string-a3c15efc",
  ]);
});

test("forge UI: a domain refusal still reports its reason", async () => {
  const ui = await loadForgeUi((url) =>
    url.includes("/promote")
      ? jsonResponse({ promoted: false, reason: "skill is unsigned" })
      : jsonResponse({ skills: [] }),
  );

  await ui.sandbox.promoteSkill("slugify-a-string-a3c15efc");

  assert.deepEqual(ui.alerts, ["refused: skill is unsigned"]);
});
