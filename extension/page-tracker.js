(() => {
  const activeScriptIds = new Set();

  function notifyExtension(message) {
    try {
      chrome.runtime.sendMessage(message, () => void chrome.runtime.lastError);
    } catch {
      // The extension may have been reloaded while this document stayed open.
    }
  }

  notifyExtension({ type: "HB_PAGE_READY" });

  document.addEventListener("hackybonobo:script-active", (event) => {
    if (typeof event.detail !== "string" || activeScriptIds.has(event.detail)) return;
    activeScriptIds.add(event.detail);
    notifyExtension({ type: "HB_SCRIPT_ACTIVE", id: event.detail });
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "HB_PAGE_STATUS") return undefined;
    sendResponse({ activeScriptIds: [...activeScriptIds] });
    return false;
  });
})();
