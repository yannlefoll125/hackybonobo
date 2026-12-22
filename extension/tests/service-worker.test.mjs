import assert from "node:assert/strict";
import test from "node:test";

const registrations = new Map();
const storage = {};
const actionState = new Map();
let listener;
let tabUpdatedListener;
let backendScripts = [makeScript("one")];

function makeScript(id, overrides = {}) {
  return {
    id,
    enabled: true,
    compatible: true,
    checksum: "sha256:" + "0".repeat(64),
    code: `globalThis[${JSON.stringify(id)}] = true;`,
    diagnostics: [],
    metadata: {
      name: id,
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
      extra: {}
    },
    ...overrides
  };
}

globalThis.chrome = {
  action: {
    async setIcon({ tabId, path }) {
      actionState.set(tabId, { ...(actionState.get(tabId) || {}), path });
    },
    async setTitle({ tabId, title }) {
      actionState.set(tabId, { ...(actionState.get(tabId) || {}), title });
    }
  },
  storage: {
    local: {
      async get(keys) {
        return Object.fromEntries(keys.filter((key) => key in storage).map((key) => [key, storage[key]]));
      },
      async set(value) {
        Object.assign(storage, value);
      }
    }
  },
  extension: {
    isAllowedIncognitoAccess(callback) {
      callback(true);
    }
  },
  userScripts: {
    async getScripts() {
      return [...registrations.values()];
    },
    async register(items) {
      for (const item of items) registrations.set(item.id, item);
    },
    async update(items) {
      for (const item of items) {
        if (!registrations.has(item.id)) throw new Error("cannot update missing script");
        registrations.set(item.id, item);
      }
    },
    async unregister(filter) {
      if (!filter) return registrations.clear();
      for (const id of filter.ids) registrations.delete(id);
    }
  },
  runtime: {
    onMessage: {
      addListener(value) {
        listener = value;
      }
    }
  },
  tabs: {
    onUpdated: {
      addListener(value) {
        tabUpdatedListener = value;
      }
    }
  }
};

globalThis.fetch = async (_url, options) => {
  assert.equal(options.headers.Authorization, "Bearer test-token");
  return new Response(JSON.stringify({
    apiVersion: "hackybonobo/v1alpha1",
    revision: "sha256:" + "1".repeat(64),
    generatedAt: new Date().toISOString(),
    scripts: backendScripts,
    diagnostics: []
  }), { status: 200, headers: { "content-type": "application/json" } });
};

await import("../service-worker.js");

function send(message, sender = {}) {
  return new Promise((resolve, reject) => {
    const asyncResponse = listener(message, sender, (response) => {
      if (response.ok) resolve(response.value);
      else reject(new Error(response.error));
    });
    assert.equal(asyncResponse, true);
  });
}

test("page activity controls the per-tab action icon", async () => {
  const sender = { tab: { id: 42 } };
  await send({ type: "HB_PAGE_READY" }, sender);
  assert.equal(actionState.get(42).path[16], "icons/action-16.png");
  assert.match(actionState.get(42).title, /no active scripts/);

  await send({ type: "HB_SCRIPT_ACTIVE", id: "one" }, sender);
  assert.equal(actionState.get(42).path[16], "icons/action-active-16.png");
  assert.match(actionState.get(42).title, /script active/);

  tabUpdatedListener(42, { status: "loading" });
  assert.equal(actionState.get(42).path[16], "icons/action-16.png");
});

test("explicit sync adds, updates, and removes desired registrations", async () => {
  const settings = { endpoint: "http://127.0.0.1:8787", token: "test-token" };
  const first = await send({ type: "HB_SYNC", settings });
  assert.deepEqual(
    { registered: first.registered, added: first.added, updated: first.updated, removed: first.removed },
    { registered: 1, added: 1, updated: 0, removed: 0 }
  );
  assert.deepEqual([...registrations.keys()], ["one"]);

  backendScripts = [makeScript("two")];
  const second = await send({ type: "HB_SYNC", settings });
  assert.deepEqual(
    { registered: second.registered, added: second.added, updated: second.updated, removed: second.removed },
    { registered: 1, added: 1, updated: 0, removed: 1 }
  );
  assert.deepEqual([...registrations.keys()], ["two"]);

  const status = await send({ type: "HB_STATUS" });
  assert.equal(status.incognitoAllowed, true);
  assert.equal(status.userScripts.count, 1);
  assert.equal(status.settings.token, "test-token");
  assert.deepEqual(status.scripts.map((script) => script.id), ["two"]);
  assert.equal(status.scripts[0].enabled, true);
  assert.equal(status.scripts[0].registered, true);
  assert.equal(status.scripts[0].controllable, true);
});

test("status falls back to browser registrations before catalog metadata is cached", async () => {
  const catalog = storage.catalog;
  delete storage.catalog;
  const current = await send({ type: "HB_STATUS" });
  assert.deepEqual(current.scripts.map((script) => script.id), ["two"]);
  assert.equal(current.scripts[0].registered, true);
  assert.equal(current.scripts[0].controllable, false);
  assert.equal("registrations" in current.userScripts, false);
  storage.catalog = catalog;
});

test("a per-script toggle reconciles registrations and survives catalog reloads", async () => {
  await send({ type: "HB_SET_SCRIPT_ENABLED", id: "two", enabled: false });
  assert.equal(registrations.size, 0);
  let current = await send({ type: "HB_STATUS" });
  assert.equal(current.scripts[0].enabled, false);
  assert.equal(current.scripts[0].registered, false);

  await send({
    type: "HB_SYNC",
    settings: { endpoint: "http://127.0.0.1:8787", token: "test-token" }
  });
  assert.equal(registrations.size, 0);

  await send({ type: "HB_SET_SCRIPT_ENABLED", id: "two", enabled: true });
  current = await send({ type: "HB_STATUS" });
  assert.equal(registrations.size, 1);
  assert.equal(current.scripts[0].registered, true);
});

test("clear removes every registration", async () => {
  const result = await send({ type: "HB_CLEAR" });
  assert.equal(result.cleared, 1);
  assert.equal(registrations.size, 0);
});
