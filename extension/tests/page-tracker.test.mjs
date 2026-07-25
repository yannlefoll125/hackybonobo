import assert from "node:assert/strict";
import test from "node:test";

let messageListener;
globalThis.document = new EventTarget();
globalThis.chrome = {
  runtime: {
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      }
    }
  }
};

await import("../page-tracker.js");

test("reports scripts that announced activity in the current document", () => {
  const event = new Event("hackybonobo:script-active");
  Object.defineProperty(event, "detail", { value: "demo" });
  document.dispatchEvent(event);

  let response;
  const async = messageListener({ type: "HB_PAGE_STATUS" }, {}, (value) => {
    response = value;
  });
  assert.equal(async, false);
  assert.deepEqual(response, { activeScriptIds: ["demo"] });
});
