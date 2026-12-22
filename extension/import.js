import { DEFAULT_SETTINGS, normalizeSettings } from "./lib/protocol.js";

const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const form = document.querySelector("#import-form");
const archiveInput = document.querySelector("#archive");
const conflictInput = document.querySelector("#conflict");
const fileName = document.querySelector("#file-name");
const submitButton = document.querySelector("#import-submit");
const backendUrl = document.querySelector("#backend-url");
const backendState = document.querySelector("#backend-state");
const status = document.querySelector("#status");
const results = document.querySelector("#results");
const nextStep = document.querySelector("#next-step");
const reloadButton = document.querySelector("#reload-scripts");

let settings = { ...DEFAULT_SETTINGS };

function send(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) return reject(chrome.runtime.lastError);
      if (!response?.ok) return reject(new Error(response?.error || "Extension command failed"));
      resolve(response.value);
    });
  });
}

function showStatus(message, kind = "") {
  status.textContent = message;
  status.className = `status visible ${kind}`;
}

function setBusy(busy) {
  submitButton.disabled = busy;
  archiveInput.disabled = busy;
  conflictInput.disabled = busy;
  submitButton.textContent = busy ? "Importing…" : "Import from Tampermonkey";
}

function addResultRow(title, detail, action, className = "") {
  const row = document.createElement("div");
  row.className = `result-row ${className}`;
  const description = document.createElement("div");
  const heading = document.createElement("strong");
  const secondary = document.createElement("span");
  const actionLabel = document.createElement("div");
  heading.textContent = title;
  secondary.textContent = detail;
  actionLabel.className = "action";
  actionLabel.textContent = action;
  description.append(heading, secondary);
  row.append(description, actionLabel);
  results.append(row);
}

function renderImport(importResult) {
  results.replaceChildren();
  for (const script of importResult.scripts || []) {
    addResultRow(script.sourceFile, script.targetFile, script.action);
  }
  for (const diagnostic of importResult.diagnostics || []) {
    addResultRow(
      diagnostic.file || diagnostic.scriptId || "Import diagnostic",
      diagnostic.message,
      diagnostic.level,
      `diagnostic ${diagnostic.level}`
    );
  }
}

async function responseError(response) {
  try {
    const body = await response.json();
    return body.detail || `Backend returned HTTP ${response.status}`;
  } catch {
    return `Backend returned HTTP ${response.status}`;
  }
}

async function initialize() {
  const stored = await chrome.storage.local.get(["settings"]);
  settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...(stored.settings || {}) });
  backendUrl.textContent = settings.endpoint;
  try {
    const response = await fetch(`${settings.endpoint}/healthz`, { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    backendState.textContent = "Ready";
    backendState.className = "badge ok";
  } catch {
    backendState.textContent = "Unavailable";
    backendState.className = "badge error";
    showStatus("The backend is unavailable. Start it before importing.", "error");
  }
}

archiveInput.addEventListener("change", () => {
  const file = archiveInput.files?.[0];
  fileName.textContent = file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KiB` : "Choose a file…";
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const file = archiveInput.files?.[0];
  if (!file) return showStatus("Choose a Tampermonkey ZIP backup first.", "error");
  if (file.size > MAX_ARCHIVE_BYTES) {
    return showStatus("The archive exceeds the 10 MiB upload limit.", "error");
  }

  setBusy(true);
  nextStep.hidden = true;
  results.replaceChildren();
  showStatus("Uploading and validating the backup…");
  try {
    const body = new FormData();
    body.append("archive", file, file.name);
    const response = await fetch(
      `${settings.endpoint}/v1/imports/tampermonkey?conflict=${encodeURIComponent(conflictInput.value)}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${settings.token}` },
        body
      }
    );
    if (!response.ok) throw new Error(await responseError(response));
    const importResult = await response.json();
    renderImport(importResult);
    const changed = (importResult.scripts || []).filter((script) =>
      new Set(["created", "overwritten"]).has(script.action)
    ).length;
    const hasErrors = (importResult.diagnostics || []).some(
      (diagnostic) => diagnostic.level === "error"
    );
    showStatus(
      `${hasErrors ? "Import completed with errors" : "Import complete"}: ${importResult.scripts?.length || 0} script(s) processed, ${changed} changed.`,
      hasErrors ? "error" : "success"
    );
    nextStep.hidden = (importResult.scripts || []).length === 0;
  } catch (error) {
    showStatus(error?.message || String(error), "error");
  } finally {
    setBusy(false);
  }
});

reloadButton.addEventListener("click", async () => {
  reloadButton.disabled = true;
  reloadButton.textContent = "Reloading…";
  try {
    const sync = await send({ type: "HB_SYNC", settings });
    showStatus(`Scripts reloaded: ${sync.registered} registered, ${sync.skipped} skipped.`, "success");
    reloadButton.textContent = "Scripts reloaded";
  } catch (error) {
    showStatus(error?.message || String(error), "error");
    reloadButton.disabled = false;
    reloadButton.textContent = "Reload scripts now";
  }
});

initialize().catch((error) => showStatus(error?.message || String(error), "error"));
