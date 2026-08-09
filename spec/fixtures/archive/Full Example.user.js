// ==UserScript==
// @id            hb-full-example
// @name          Full Example
// @namespace     https://example.test/ns
// @version       2.3.1
// @description   Exercises every supported directive.
// @author        Someone
// @match         https://example.com/*
// @match         http://sub.example.com
// @include       /^https?://regex\.example\.com/.*$/
// @exclude       https://example.com/private/*
// @exclude-match https://example.com/admin/*
// @run-at        document-start
// @noframes
// @sandbox       MAIN_WORLD
// @grant         none
// @enabled       false
// @license       MIT
// @require       https://example.test/lib.js
// ==/UserScript==
console.log("full");
