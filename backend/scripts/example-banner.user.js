// ==UserScript==
// @id             hb-example-banner
// @name           HackyBonobo example banner
// @namespace      local.hackybonobo.examples
// @version        0.1.0
// @description    Adds a removable banner to example.com.
// @author         HackyBonobo
// @match          https://example.com/*
// @run-at         document-idle
// @grant          none
// @noframes
// @inject-into    content
// @enabled        true
// ==/UserScript==

(() => {
  if (document.getElementById("hackybonobo-example-banner")) return;

  const banner = document.createElement("div");
  banner.id = "hackybonobo-example-banner";
  banner.textContent = "HackyBonobo is running this userscript. 2";
  Object.assign(banner.style, {
    position: "fixed",
    inset: "0 0 auto 0",
    zIndex: "2147483647",
    padding: "12px 18px",
    color: "#1f2937",
    background: "#fbbf24",
    font: "600 14px system-ui, sans-serif",
    textAlign: "center",
    cursor: "pointer",
    boxShadow: "0 2px 8px #0004"
  });
  banner.title = "Click to dismiss";
  banner.addEventListener("click", () => banner.remove(), { once: true });
  document.documentElement.appendChild(banner);
})();
