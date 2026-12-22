import assert from "node:assert/strict";
import test from "node:test";

import {
  buildRegistration,
  desiredRegistrations,
  normalizeSettings,
  validateCatalog
} from "../lib/protocol.js";

function script(overrides = {}) {
  const { metadata: metadataOverrides = {}, ...scriptOverrides } = overrides;
  return {
    id: "demo",
    enabled: true,
    compatible: true,
    checksum: "sha256:" + "0".repeat(64),
    code: "globalThis.hbTest = true;",
    diagnostics: [],
    metadata: {
      name: "Demo",
      namespace: "tests",
      version: "1",
      description: "",
      author: "",
      matches: ["https://example.com/*"],
      includes: [],
      excludes: [],
      excludeMatches: [],
      runAt: "document-idle",
      injectInto: "content",
      noFrames: true,
      grants: ["none"],
      extra: {},
      ...metadataOverrides
    },
    ...scriptOverrides
  };
}

function catalog(scripts = [script()]) {
  return {
    apiVersion: "hackybonobo/v1alpha1",
    revision: "sha256:" + "1".repeat(64),
    generatedAt: new Date().toISOString(),
    scripts,
    diagnostics: []
  };
}

test("validates and maps a native match script", () => {
  const value = validateCatalog(catalog());
  const registration = desiredRegistrations(value)[0];
  assert.deepEqual(registration.matches, ["https://example.com/*"]);
  assert.equal(registration.runAt, "document_idle");
  assert.equal(registration.world, "USER_SCRIPT");
  assert.equal(registration.allFrames, false);
  assert.match(registration.js[0].code, /hackybonobo:script-active/);
});

test("uses a coarse match and guard for regex includes", () => {
  const registration = buildRegistration(script({
    metadata: {
      matches: [],
      includes: ["/^https:\\/\\/example\\.org\\/items\\/[0-9]+$/"],
      excludes: ["*://example.org/items/13*"]
    }
  }));
  assert.deepEqual(registration.matches, ["<all_urls>"]);
  assert.match(registration.js[0].code, /hbIncludes/);
  assert.match(registration.js[0].code, /example/);
});

test("skips disabled and incompatible scripts", () => {
  const registrations = desiredRegistrations(catalog([
    script({ id: "enabled" }),
    script({ id: "disabled", enabled: false }),
    script({ id: "incompatible", compatible: false })
  ]));
  assert.deepEqual(registrations.map((item) => item.id), ["enabled"]);
});

test("extension overrides can enable or disable catalog scripts", () => {
  const scripts = catalog([
    script({ id: "default-on" }),
    script({ id: "default-off", enabled: false })
  ]);
  const registrations = desiredRegistrations(scripts, {
    "default-on": false,
    "default-off": true
  });
  assert.deepEqual(registrations.map((item) => item.id), ["default-off"]);
});

test("only accepts a loopback backend", () => {
  assert.deepEqual(
    normalizeSettings({ endpoint: "http://localhost:9999/", token: "secret" }),
    { endpoint: "http://localhost:9999", token: "secret" }
  );
  assert.throws(
    () => normalizeSettings({ endpoint: "https://example.com", token: "secret" }),
    /must use http/
  );
});

test("rejects duplicate ids", () => {
  assert.throws(() => validateCatalog(catalog([script(), script()])), /duplicate script id/);
});
