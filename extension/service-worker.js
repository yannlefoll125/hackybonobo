import {
  DEFAULT_SETTINGS,
  desiredRegistrations,
  normalizeSettings,
  validateCatalog
} from "./lib/protocol.js";

let synchronization = null;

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
    return { available: true, count: scripts.length };
  } catch (error) {
    return {
      available: false,
      message: error?.message || "The User Scripts API is disabled."
    };
  }
}

async function status() {
  const stored = await storageGet(["settings", "lastSync"]);
  const scriptState = await userScriptsState();
  return {
    settings: { ...DEFAULT_SETTINGS, ...(stored.settings || {}) },
    lastSync: stored.lastSync || null,
    userScripts: scriptState,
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
    cache: "no-store"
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
  const result = await reconcile(desiredRegistrations(catalog));
  const skipped = catalog.scripts.filter((script) => script.enabled && !script.compatible).length;
  const lastSync = {
    ok: true,
    at: new Date().toISOString(),
    revision: catalog.revision,
    diagnostics: catalog.diagnostics,
    skipped,
    ...result
  };
  await storageSet({ settings, lastSync });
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
  await storageSet({ lastSync });
  return lastSync;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const run = async () => {
    switch (message?.type) {
      case "HB_STATUS":
        return status();
      case "HB_SYNC":
        return synchronizeOnce(message.settings);
      case "HB_CLEAR":
        return clearScripts();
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
