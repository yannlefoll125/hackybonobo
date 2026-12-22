const form = document.querySelector("#settings-form");
const endpoint = document.querySelector("#endpoint");
const token = document.querySelector("#token");
const reloadButton = document.querySelector("#reload");
const importButton = document.querySelector("#import");
const clearButton = document.querySelector("#clear");
const requirements = document.querySelector("#requirements");
const result = document.querySelector("#result");
const scriptList = document.querySelector("#script-list");
const scriptCount = document.querySelector("#script-count");

let isBusy = false;
let statusGeneration = 0;

const COMMAND_TIMEOUT_MS = 15_000;
const PAGE_STATUS_TIMEOUT_MS = 750;

function send(message) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("Extension command timed out. Check the backend and try again."));
    }, COMMAND_TIMEOUT_MS);
    chrome.runtime.sendMessage(message, (response) => {
      clearTimeout(timeout);
      if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
      if (!response?.ok) return reject(new Error(response?.error || "Extension command failed"));
      resolve(response.value);
    });
  });
}

function showResult(text, kind = "") {
  result.textContent = text;
  result.className = `result visible ${kind}`;
}

function setBusy(busy) {
  isBusy = busy;
  reloadButton.disabled = busy;
  clearButton.disabled = busy;
  importButton.disabled = busy;
  for (const toggle of scriptList.querySelectorAll("input[type=checkbox]")) {
    toggle.disabled = busy || toggle.dataset.controllable !== "true";
  }
  reloadButton.textContent = busy ? "Reloading…" : "Reload scripts";
}

function queryActiveTab() {
  if (!chrome.tabs?.query) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), PAGE_STATUS_TIMEOUT_MS);
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        clearTimeout(timeout);
        if (chrome.runtime.lastError) return resolve(null);
        resolve(tabs[0] || null);
      });
    } catch {
      clearTimeout(timeout);
      resolve(null);
    }
  });
}

async function loadPageState() {
  try {
    const tab = await queryActiveTab();
    if (!tab?.id || !chrome.tabs?.sendMessage) {
      return { available: false, activeScriptIds: [] };
    }
    return await new Promise((resolve) => {
      const timeout = setTimeout(
        () => resolve({ available: false, activeScriptIds: [] }),
        PAGE_STATUS_TIMEOUT_MS
      );
      chrome.tabs.sendMessage(tab.id, { type: "HB_PAGE_STATUS" }, (response) => {
        clearTimeout(timeout);
        if (chrome.runtime.lastError || !response) {
          resolve({ available: false, activeScriptIds: [] });
        } else {
          resolve({ available: true, activeScriptIds: response.activeScriptIds || [] });
        }
      });
    });
  } catch {
    return { available: false, activeScriptIds: [] };
  }
}

function renderScripts(scripts, pageState) {
  scriptList.replaceChildren();
  scriptCount.textContent = String(scripts.length);
  if (!scripts.length) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "No scripts loaded. Reload from the backend to populate this list.";
    scriptList.append(empty);
    return;
  }

  const activeIds = new Set(pageState.activeScriptIds);
  for (const script of scripts) {
    const row = document.createElement("article");
    row.className = "script-row";

    const copy = document.createElement("div");
    copy.className = "script-copy";
    const name = document.createElement("h3");
    name.textContent = script.name;
    const details = document.createElement("p");
    const detailParts = [];
    if (script.version) detailParts.push(`v${script.version}`);
    if (!script.compatible) detailParts.push("Unsupported features");
    else if (!script.controllable) detailParts.push("Reload catalog for controls");
    else if (!script.registered && script.enabled) detailParts.push("Not registered");
    details.textContent = detailParts.join(" · ") || script.id;
    details.title = script.id;
    copy.append(name, details);

    const controls = document.createElement("div");
    controls.className = "script-controls";
    const active = activeIds.has(script.id);
    const state = document.createElement("span");
    state.className = `page-state ${active ? "active" : ""}`;
    state.textContent = active
      ? "Active on page"
      : pageState.available ? "Inactive on page" : "Page unavailable";

    const toggleLabel = document.createElement("label");
    toggleLabel.className = "switch";
    toggleLabel.title = !script.compatible
      ? "This script is incompatible"
      : script.controllable ? "Enable or disable this script" : "Reload scripts to enable controls";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = script.enabled;
    toggle.disabled = isBusy || !script.compatible || !script.controllable;
    toggle.dataset.scriptId = script.id;
    toggle.dataset.controllable = String(script.compatible && script.controllable);
    toggle.setAttribute("aria-label", `${script.enabled ? "Disable" : "Enable"} ${script.name}`);
    const slider = document.createElement("span");
    slider.className = "slider";
    toggleLabel.append(toggle, slider);
    controls.append(state, toggleLabel);
    row.append(copy, controls);
    scriptList.append(row);
  }
}

function describeLastSync(lastSync) {
  if (!lastSync) return "No scripts have been loaded yet.";
  const when = new Date(lastSync.at).toLocaleString();
  if (typeof lastSync.cleared === "number") return `Removed ${lastSync.cleared} script(s) at ${when}.`;
  return `${lastSync.registered} registered · ${lastSync.added} added · ${lastSync.updated} updated · ${lastSync.removed} removed · ${lastSync.skipped} skipped · ${when}`;
}

async function loadStatus() {
  const generation = ++statusGeneration;
  try {
    const status = await send({ type: "HB_STATUS" });
    endpoint.value = status.settings.endpoint;
    token.value = status.settings.token;
    const notices = [];
    if (!status.userScripts.available) notices.push(status.userScripts.message);
    if (!status.incognitoAllowed) {
      notices.push("Private windows are disabled. Open brave://extensions, choose Details, and enable 'Allow in private'.");
    }
    requirements.textContent = notices.join(" ");
    requirements.classList.toggle("visible", notices.length > 0);
    showResult(describeLastSync(status.lastSync), status.lastSync?.ok ? "success" : "");
    renderScripts(status.scripts || [], { available: false, activeScriptIds: [] });

    // Page activity is supplemental. Never keep synchronization controls busy
    // while waiting for a tab that may not accept extension messages.
    loadPageState().then((pageState) => {
      if (generation === statusGeneration) renderScripts(status.scripts || [], pageState);
    });
  } catch (error) {
    scriptList.replaceChildren();
    const failure = document.createElement("p");
    failure.className = "empty error-text";
    failure.textContent = "Unable to load script status.";
    scriptList.append(failure);
    showResult(error.message, "error");
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setBusy(true);
  try {
    const sync = await send({
      type: "HB_SYNC",
      settings: { endpoint: endpoint.value, token: token.value }
    });
    await loadStatus();
    showResult(describeLastSync(sync), "success");
  } catch (error) {
    showResult(error.message, "error");
  } finally {
    setBusy(false);
  }
});

clearButton.addEventListener("click", async () => {
  setBusy(true);
  try {
    const cleared = await send({ type: "HB_CLEAR" });
    await loadStatus();
    showResult(describeLastSync(cleared), "success");
  } catch (error) {
    showResult(error.message, "error");
  } finally {
    setBusy(false);
  }
});

scriptList.addEventListener("change", async (event) => {
  const toggle = event.target.closest("input[data-script-id]");
  if (!toggle) return;
  const desired = toggle.checked;
  setBusy(true);
  try {
    await send({
      type: "HB_SET_SCRIPT_ENABLED",
      id: toggle.dataset.scriptId,
      enabled: desired
    });
    await loadStatus();
  } catch (error) {
    toggle.checked = !desired;
    showResult(error.message, "error");
  } finally {
    setBusy(false);
  }
});

importButton.addEventListener("click", () => {
  const url = chrome.runtime.getURL("import.html");
  // Spanning-mode extension pages cannot be main-frame pages in a private window.
  // Always open the importer in an existing regular window, or create one.
  chrome.windows.getAll({ windowTypes: ["normal"] }, (windows) => {
    const regularWindow = windows.find((window) => !window.incognito);
    if (regularWindow) {
      chrome.tabs.create({ windowId: regularWindow.id, url });
    } else {
      chrome.windows.create({ url, incognito: false });
    }
  });
});

loadStatus();
