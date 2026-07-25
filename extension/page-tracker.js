(() => {
  const activeScriptIds = new Set();

  document.addEventListener("hackybonobo:script-active", (event) => {
    if (typeof event.detail === "string") activeScriptIds.add(event.detail);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "HB_PAGE_STATUS") return undefined;
    sendResponse({ activeScriptIds: [...activeScriptIds] });
    return false;
  });
})();
