import assert from "node:assert/strict";
import test from "node:test";

let messageListener;
const sentMessages = [];
globalThis.document = new EventTarget();
globalThis.chrome = {
  runtime: {
    lastError: undefined,
    sendMessage(message, callback) {
      sentMessages.push(message);
      callback();
    },
    onMessage: {
      addListener(listener) {
        messageListener = listener;
      }
    }
  }
};

await import("../page-tracker.js");

test("reports scripts that announced activity in the current document", () => {
  assert.deepEqual(sentMessages, [{ type: "HB_PAGE_READY" }]);
  const event = new Event("hackybonobo:script-active");
  Object.defineProperty(event, "detail", { value: "demo" });
  document.dispatchEvent(event);
  assert.deepEqual(sentMessages, [
    { type: "HB_PAGE_READY" },
    { type: "HB_SCRIPT_ACTIVE", id: "demo" }
  ]);

  let response;
  const async = messageListener({ type: "HB_PAGE_STATUS" }, {}, (value) => {
    response = value;
  });
  assert.equal(async, false);
  assert.deepEqual(response, { activeScriptIds: ["demo"] });
});
