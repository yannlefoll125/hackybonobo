import {
  DEFAULT_SETTINGS,
  desiredRegistrations,
  normalizeSettings,
  validateCatalog
} from "./lib/protocol.js";

let synchronization = null;

const ACTION_ICONS = {
  inactive: {
    16: "icons/action-16.png",
    32: "icons/action-32.png"
  },
  active: {
    16: "icons/action-active-16.png",
    32: "icons/action-active-32.png"
  }
};

async function setActionActive(tabId, active) {
  if (typeof tabId !== "number") return;
  await Promise.all([
    chrome.action.setIcon({ tabId, path: active ? ACTION_ICONS.active : ACTION_ICONS.inactive }),
    chrome.action.setTitle({
      tabId,
      title: active ? "HackyBonobo — script active" : "HackyBonobo — no active scripts"
    })
  ]);
}

function storageGet(keys) {
  return chrome.storage.local.get(keys);
}

function storageSet(value) {
  return chrome.storage.local.set(value);
}

function incognitoAllowed() {
  return new Promise((resolve) => chrome.extension.isAllowedIncognitoAccess(resolve));
}

async function userScriptsState() {
  if (!chrome.userScripts) {
    return {
      available: false,
      message: "Enable 'Allow User Scripts' in the extension Details page, then reopen this popup."
    };
  }
  try {
    const scripts = await chrome.userScripts.getScripts();
    return {
      available: true,
      count: scripts.length,
      ids: scripts.map((script) => script.id),
      registrations: scripts
    };
  } catch (error) {
    return {
      available: false,
      message: error?.message || "The User Scripts API is disabled."
    };
  }
}

async function status() {
  const stored = await storageGet(["settings", "lastSync", "catalog", "scriptOverrides"]);
  const scriptState = await userScriptsState();
  const registeredIds = new Set(scriptState.ids || []);
  const overrides = stored.scriptOverrides || {};
  const scripts = stored.catalog
    ? stored.catalog.scripts.map((script) => ({
        id: script.id,
        name: script.metadata.name,
        version: script.metadata.version,
        description: script.metadata.description,
        enabled: Object.prototype.hasOwnProperty.call(overrides, script.id)
          ? overrides[script.id]
          : script.enabled,
        compatible: script.compatible,
        controllable: true,
        registered: registeredIds.has(script.id),
        diagnostics: script.diagnostics || []
      }))
    : (scriptState.registrations || []).map((script) => ({
        id: script.id,
        name: script.id,
        version: "",
        description: "",
        enabled: true,
        compatible: true,
        controllable: false,
        registered: true,
        diagnostics: []
      }));
  const { registrations: _registrations, ...publicScriptState } = scriptState;
  return {
    settings: { ...DEFAULT_SETTINGS, ...(stored.settings || {}) },
    lastSync: stored.lastSync || null,
    userScripts: publicScriptState,
    scripts,
    incognitoAllowed: await incognitoAllowed()
  };
}

async function fetchCatalog(settings) {
  const response = await fetch(`${settings.endpoint}/v1/scripts`, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${settings.token}`
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail = body.detail ? `: ${body.detail}` : "";
    } catch {
      // The status is sufficient when the backend did not return JSON.
    }
    throw new Error(`Backend returned HTTP ${response.status}${detail}`);
  }
  return validateCatalog(await response.json());
}

async function reconcile(registrations) {
  const existing = await chrome.userScripts.getScripts();
  const existingIds = new Set(existing.map((script) => script.id));
  const desiredIds = new Set(registrations.map((script) => script.id));
  const updates = registrations.filter((script) => existingIds.has(script.id));
  const additions = registrations.filter((script) => !existingIds.has(script.id));
  const removals = [...existingIds].filter((id) => !desiredIds.has(id));

  // Update/register before removing stale scripts so a bad desired script cannot
  // accidentally empty the working set.
  if (updates.length) await chrome.userScripts.update(updates);
  if (additions.length) await chrome.userScripts.register(additions);
  if (removals.length) await chrome.userScripts.unregister({ ids: removals });

  return { registered: registrations.length, updated: updates.length, added: additions.length, removed: removals.length };
}

async function synchronizeNow(rawSettings) {
  if (!chrome.userScripts) {
    throw new Error("User Scripts are disabled. Enable 'Allow User Scripts' in Brave's extension Details page.");
  }
  const settings = normalizeSettings(rawSettings);
  await chrome.userScripts.getScripts(); // Produces the browser's useful disabled-API error.
  const catalog = await fetchCatalog(settings);
  const stored = await storageGet(["scriptOverrides"]);
  const catalogIds = new Set(catalog.scripts.map((script) => script.id));
  const scriptOverrides = Object.fromEntries(
    Object.entries(stored.scriptOverrides || {}).filter(([id]) => catalogIds.has(id))
  );
  const result = await reconcile(desiredRegistrations(catalog, scriptOverrides));
  const skipped = catalog.scripts.filter((script) => {
    const enabled = Object.prototype.hasOwnProperty.call(scriptOverrides, script.id)
      ? scriptOverrides[script.id]
      : script.enabled;
    return enabled && !script.compatible;
  }).length;
  const lastSync = {
    ok: true,
    at: new Date().toISOString(),
    revision: catalog.revision,
    diagnostics: catalog.diagnostics,
    skipped,
    ...result
  };
  await storageSet({ settings, lastSync, catalog, scriptOverrides });
  return lastSync;
}

async function synchronizeOnce(settings) {
  if (!synchronization) {
    synchronization = synchronizeNow(settings).finally(() => {
      synchronization = null;
    });
  }
  return synchronization;
}

async function clearScripts() {
  if (!chrome.userScripts) throw new Error("User Scripts are disabled.");
  const existing = await chrome.userScripts.getScripts();
  if (existing.length) await chrome.userScripts.unregister();
  const lastSync = { ok: true, at: new Date().toISOString(), cleared: existing.length };
  await storageSet({ lastSync, catalog: null, scriptOverrides: {} });
  return lastSync;
}

async function setScriptEnabled(id, enabled) {
  if (!chrome.userScripts) throw new Error("User Scripts are disabled.");
  if (typeof id !== "string" || typeof enabled !== "boolean") {
    throw new Error("Invalid script toggle request");
  }
  const stored = await storageGet(["catalog", "scriptOverrides"]);
  const catalog = stored.catalog;
  if (!catalog) throw new Error("Reload scripts before changing their state.");
  const script = catalog.scripts.find((item) => item.id === id);
  if (!script) throw new Error("The script is no longer in the loaded catalog.");
  if (!script.compatible && enabled) throw new Error("This script uses unsupported features.");

  const scriptOverrides = { ...(stored.scriptOverrides || {}), [id]: enabled };
  await reconcile(desiredRegistrations(catalog, scriptOverrides));
  await storageSet({ scriptOverrides });
  return { id, enabled };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const run = async () => {
    switch (message?.type) {
      case "HB_PAGE_READY":
        await setActionActive(sender.tab?.id, false);
        return null;
      case "HB_SCRIPT_ACTIVE":
        await setActionActive(sender.tab?.id, true);
        return null;
      case "HB_STATUS":
        return status();
      case "HB_SYNC":
        return synchronizeOnce(message.settings);
      case "HB_CLEAR":
        return clearScripts();
      case "HB_SET_SCRIPT_ENABLED":
        return setScriptEnabled(message.id, message.enabled);
      default:
        throw new Error("Unknown HackyBonobo command");
    }
  };
  run().then(
    (value) => sendResponse({ ok: true, value }),
    (error) => sendResponse({ ok: false, error: error?.message || String(error) })
  );
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") setActionActive(tabId, false).catch(() => {});
});
