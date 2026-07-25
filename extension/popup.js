const form = document.querySelector("#settings-form");
const endpoint = document.querySelector("#endpoint");
const token = document.querySelector("#token");
const reloadButton = document.querySelector("#reload");
const importButton = document.querySelector("#import");
const clearButton = document.querySelector("#clear");
const requirements = document.querySelector("#requirements");
const result = document.querySelector("#result");

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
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
  reloadButton.disabled = busy;
  clearButton.disabled = busy;
  reloadButton.textContent = busy ? "Reloading…" : "Reload scripts";
}

function describeLastSync(lastSync) {
  if (!lastSync) return "No scripts have been loaded yet.";
  const when = new Date(lastSync.at).toLocaleString();
  if (typeof lastSync.cleared === "number") return `Removed ${lastSync.cleared} script(s) at ${when}.`;
  return `${lastSync.registered} registered · ${lastSync.added} added · ${lastSync.updated} updated · ${lastSync.removed} removed · ${lastSync.skipped} skipped · ${when}`;
}

async function loadStatus() {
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
  } catch (error) {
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
    showResult(describeLastSync(cleared), "success");
  } catch (error) {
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
