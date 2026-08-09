# Conformance Suite

Black-box acceptance tests. Every case is HTTP in / HTTP out, so it applies to any
implementation over any storage.

**No case reaches behind the API.** Catalog state is only ever established by calling
`POST /v1/imports/tampermonkey` — the one operation the contract gives you for it.

Implement these in your own framework. Do not skip a case because it "obviously works";
most exist because the obvious implementation gets them wrong.

## Harness assumptions

- The server runs with a known bearer token. `AUTH` below means
  `Authorization: Bearer <that token>`.
- The harness can start the server with an **empty catalog**. How — a fresh temp
  directory, a truncated table, a new chain — is your business; the contract has no
  reset operation. Cases that say "from empty" need this.
- Where a case builds an archive, it is a ZIP whose entries are named and populated as
  described. Helper: `fixtures/archive/` is the unpacked form of `fixtures/seed.zip`,
  so you can see exactly what such an archive looks like.

## Fixtures

| Path | What it is |
| --- | --- |
| `fixtures/seed.zip` | A Tampermonkey-style archive exercising most of §5 and §8. |
| `fixtures/archive/` | The same entries, unpacked, for reading. |
| `fixtures/import-result.json` | Expected `POST /v1/imports/tampermonkey` body for `seed.zip` into an empty catalog. |
| `fixtures/catalog.json` | Expected `GET /v1/scripts` body immediately afterwards. |

Fields written as `<implementation-defined ...>` in the goldens are excluded from
comparison: `revision`, `generatedAt`, `diagnostics[].file`, `scripts[].targetFile`.
`scripts[]` in both goldens is sorted by id for readability — compare id-keyed, not
positionally (§4.4, §8.3.1).

---

## A. Transport

| # | Given | When | Then |
| --- | --- | --- | --- |
| A1 | any state | `GET /healthz`, no auth | `200`, body exactly `{"status": "ok"}` |
| A2 | any state | `GET /v1/scripts`, no `Authorization` | `401`, `detail` is a string |
| A3 | any state | `GET /v1/scripts`, `Authorization: Bearer wrong` | `401` |
| A4 | any state | `Authorization: bearer <token>` (lowercase scheme) | `401` — comparison is byte-exact |
| A5 | any state | `Authorization: Bearer  <token>` (two spaces) | `401` |
| A6 | any state | `GET /v1/scripts` AUTH | `200` |
| A7 | any state | `OPTIONS /v1/scripts`, `Origin: chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`, `Access-Control-Request-Headers: authorization` | 2xx; `Access-Control-Allow-Origin` echoes that origin; allow-headers includes `Authorization`; allow-methods includes `GET` and `POST` |
| A8 | any state | same as A7 but `Origin: https://evil.example` | that origin is **not** echoed in `Access-Control-Allow-Origin` |
| A9 | any state | `GET /openapi.yaml` | `200`, `Content-Type: application/yaml`, parses as YAML |
| A10 | any state | `POST /v1/imports/tampermonkey`, no auth, valid archive | `401`, and the catalog is unchanged |

## B. Empty catalog

| # | Given | When | Then |
| --- | --- | --- | --- |
| B1 | empty catalog | `GET /v1/scripts` AUTH | `200`; `scripts: []`; `diagnostics: []`; `revision` matches `^sha256:[a-f0-9]{64}$` |
| B2 | empty catalog | `GET /v1/scripts` AUTH twice | identical `revision` both times |
| B3 | empty catalog | `GET /v1/scripts/anything` AUTH | `404`, `detail` is a string |
| B4 | empty catalog, backing store deliberately absent or unreachable at startup | `GET /v1/scripts` AUTH | `200` with an empty catalog, **not** a 5xx (§4.8) |

## C. Golden import

From an empty catalog, `POST /v1/imports/tampermonkey` AUTH with `fixtures/seed.zip`
and no `conflict` parameter.

| # | Assert |
| --- | --- |
| C1 | `200`, and the body equals `fixtures/import-result.json` under the exclusions above |
| C2 | Three result rows, all `action: "created"`, for ids `hb-full-example`, `hb-32531b9318b2d810`, `tm-7c1f0e2a-3b4c-4d5e-8f90-a1b2c3d4e5f6` |
| C3 | Each row's `sourceFile` is the archive entry name **verbatim**, spaces included (`Needs GM APIs.user.js`) |
| C4 | `Broken.user.js` has **no** result row, and produces an error diagnostic `missing a complete ==UserScript== metadata block` — one bad entry did not abort the other three (§8.7) |
| C5 | A warning diagnostic for `Needs GM APIs.options.json` about metadata overrides |
| C6 | A warning diagnostic for `Needs GM APIs.storage.json` about GM storage |
| C7 | An error diagnostic for `Needs GM APIs.user.js` about unsupported grants, carrying **both** `file` and `scriptId` |
| C8 | `format` is exactly `tampermonkey-zip` |

What C1 pins down, so you can debug a mismatch:

- **Explicit `@id` wins.** `Full Example.user.js` declares `@id hb-full-example` and no
  sidecar exists, so that is the id.
- **Sidecar uuid is used when `@id` is absent.** `Needs GM APIs.user.js` has no `@id`
  and its options sidecar carries a uuid ⇒ `tm-<uuid>`.
- **Derivation is the fallback.** `Minimal Example.user.js` has neither ⇒
  `hb-32531b9318b2d810` from `sha256("local.hackybonobo\0Minimal Example")`.

## D. Golden catalog

Immediately after C, `GET /v1/scripts` AUTH.

| # | Assert |
| --- | --- |
| D1 | The body equals `fixtures/catalog.json` under the exclusions above, compared id-keyed |
| D2 | Exactly three scripts; `Broken.user.js` never entered the catalog |
| D3 | `apiVersion` is exactly `hackybonobo/v1alpha1` |
| D4 | `generatedAt` parses as RFC 3339 and is within a few seconds of now |
| D5 | The body validates against `openapi.yaml` with `additionalProperties: false` enforced |
| D6 | No two scripts share an `id` (§4.5) |

What D1 pins down:

- **Injection is visible in `code`.** `hb-32531b9318b2d810` gained
  `// @enabled        true` and `tm-7c1f...` gained both `// @id …` and
  `// @enabled        false`, each immediately above `// ==/UserScript==`, padded to
  width 14 (§8.5.2). `hb-full-example` gained nothing — it declared both already.
- **`enabled` reflects the source, then the sidecar.** `hb-full-example` is `false`
  from its own `@enabled false`; `tm-7c1f…` is `false` from `settings.enabled`;
  `hb-32531b…` is `true` by default.
- **Match normalization.** `http://sub.example.com` ⇒ `http://sub.example.com/`;
  `https://example.com/*` unchanged; `https://example.com` ⇒ `https://example.com/`.
- **`@exclude` is not normalized** while `@exclude-match` is (§5.4.3).
- **Sandbox mapping.** `@sandbox MAIN_WORLD` ⇒ `injectInto: "page"` even with no
  `@inject-into`.
- **`extra`.** `@license` and `@require` land in `extra` as arrays; `@sandbox` does not
  — it is a known key.
- **Incompatible but present.** `tm-7c1f…` has `compatible: false` and is still fully
  in the catalog (§5.6.5).
- **Diagnostic shape.** Its grant diagnostic appears twice: inside the script with only
  `level` and `message`, and at catalog level with `scriptId` added (§7.1).
- **`checksum` is derivable.** For every script, `checksum` equals
  `"sha256:" + sha256(utf8(code))` — recompute it from the response itself (§6.2).

## E. Single-script endpoint

| # | Given | When | Then |
| --- | --- | --- | --- |
| E1 | seeded per C | `GET /v1/scripts/hb-full-example` AUTH | `200`; body is byte-equal to that element of D1 |
| E2 | seeded | `GET /v1/scripts/does-not-exist` AUTH | `404`, `detail` a string |
| E3 | seeded | `GET /v1/scripts/not!valid` AUTH | `404` — **not** `422` (§3.4.3) |
| E4 | seeded | `GET /v1/scripts/hb-full-example`, no auth | `401`, taking precedence over the lookup |

## F. Normalization

Each case: from an empty catalog, import an archive with a single `.user.js` entry
containing the stated source, then inspect. Give each case a distinct `@name` (or reset
between cases) so derived ids do not collide.

**Invalid** means: no result row, an error diagnostic with the stated message, and the
script absent from `GET /v1/scripts`. The import itself still returns `200`.

| # | Source contains | Expect |
| --- | --- | --- |
| F1 | no `// ==UserScript==` line | invalid: `missing a complete ==UserScript== metadata block` |
| F2 | opening marker, no closing marker | invalid, same message |
| F3 | `  // ==UserScript==` (leading spaces) | invalid, same message — marker match is exact |
| F4 | valid block, no `@name` | invalid: `@name is required` |
| F5 | `@name` but neither `@match` nor `@include` | invalid: `at least one @match or @include is required` |
| F6 | only `@include` | valid; `matches: []` |
| F7 | `@run-at document-body` | invalid: `unsupported @run-at 'document-body'; use document-start, document-end or document-idle` |
| F8 | `@enabled maybe` | invalid: `expected a boolean, got 'maybe'` |
| F9 | `@enabled NO` | valid; `enabled: false` |
| F10 | `@enabled` with empty value | valid; `enabled: true` |
| F11 | `@name First` then `@name Second` | `name` is `Second` — last wins |
| F12 | three `@match` lines | all three, in source order |
| F13 | `@noframes` valueless | `noFrames: true` |
| F14 | `@noframes false` | `noFrames: true` — presence alone decides |
| F15 | `@NAME Thing` | valid — keys are case-insensitive |
| F16 | `@Match https://e.com/*` | counts as a match |
| F17 | a plain `// comment` inside the block | ignored, no diagnostic |
| F18 | `@id _leading` | invalid: `@id must be 1-64 letters...` |
| F19 | `@id has space` | invalid — the value is the whole rest of the line, `has space`, which fails the id pattern |
| F20 | `@id` of 65 characters | invalid, same message |
| F21 | `@grant none` | `compatible: true`, no diagnostic |
| F22 | no `@grant` at all | `grants: ["none"]`, `compatible: true` |
| F23 | `@grant GM_xmlhttpRequest` | `compatible: false`; **present** in the catalog; error diagnostic naming it |
| F24 | bare `@grant`, no value | `grants: [""]`, `compatible: false` |
| F25 | `@inject-into page`, no `@sandbox` | `injectInto: "page"` |
| F26 | `@inject-into page` and `@sandbox DOM` | `injectInto: "content"` — sandbox wins |
| F27 | `@inject-into sideways` | invalid: `unsupported @inject-into 'sideways'` |
| F28 | `@match ftp://host` | `ftp://host/` |
| F29 | `@match *://*/*` | unchanged — it has a path |
| F30 | `@exclude-match https://e.com` | `https://e.com/` |
| F31 | `@exclude https://e.com` | **unchanged** (§5.4.3) |
| F32 | `@custom-thing a` and `@custom-thing b` | `extra: {"custom-thing": ["a", "b"]}` |
| F33 | `@sandbox MAIN_WORLD` | `sandbox` does **not** appear in `extra` |
| F34 | CRLF throughout | parses as the LF version does; `code` retains CRLF; any injected line uses CRLF (§8.5.4) |
| F35 | a leading UTF-8 BOM | valid — import strips the BOM (§8.3.1); the stored `code` has no BOM |
| F36 | invalid UTF-8 bytes | invalid: a decode-error diagnostic naming the entry |

## G. Identity

| # | Given | Then |
| --- | --- | --- |
| G1 | a script with `@name Same` and no `@namespace` | id is exactly `sha256("local.hackybonobo\0Same")` truncated per §6.1.3, prefixed `hb-` |
| G2 | two scripts, same `@name`, different `@namespace`, in one archive | both ingested, different ids |
| G3 | two archive entries with different entry names but the same `@name` and `@namespace` | exactly one row; the other gets an error diagnostic `another archive script resolves to <locator>` and no row (§8.6.2) |
| G4 | the same script imported into a freshly emptied catalog | the same id as before — ids never come from storage (§6.1.2) |
| G5 | two conformant servers of different implementations import `seed.zip` | they agree on all three ids and all three `checksum` values |

## H. Import rejections

All expect `422`, a `detail`, and **an unchanged catalog**.

| # | Archive |
| --- | --- |
| H1 | not a ZIP at all |
| H2 | a valid ZIP with no `.user.js` entry |
| H3 | request body over 10 MiB |
| H4 | more than 500 entries |
| H5 | an entry declaring over 5 MiB uncompressed |
| H6 | entries totalling over 25 MiB uncompressed |
| H7 | an entry named `../escape.user.js` |
| H8 | an entry named `/abs/escape.user.js` |
| H9 | an entry named `..\escape.user.js` (backslash separators) |
| H10 | an encrypted entry |
| H11 | two entries normalizing to the same name |

| # | Also assert |
| --- | --- |
| H12 | H5 and H6 are caught from ZIP headers **before** decompression — a bomb is never expanded (§8.2.2) |
| H13 | after every H case, `GET /v1/scripts` is byte-identical to before it, `revision` included |

## I. Conflicts and partial failure

| # | Given | When | Then |
| --- | --- | --- | --- |
| I1 | seeded per C | import `seed.zip` again, `conflict` omitted | all three rows `action: "unchanged"`; catalog unchanged |
| I2 | seeded per C | import an archive whose `Full Example.user.js` body differs, `conflict=skip` | `action: "skipped"`; the stored `code` is **still the original** |
| I3 | seeded per C | same archive, `conflict=overwrite` | `action: "overwritten"`; stored `code` is the new one; `checksum` changed accordingly |
| I4 | empty catalog | archive with one good and one metadata-block-less entry | `200`; the good one `created`; an error diagnostic names the bad entry; the good one is in the catalog (§8.7) |
| I5 | empty catalog | archive with a `@grant GM_setValue` script | `200`; ingested; a forwarded grant error diagnostic with both `file` and `scriptId` |
| I6 | empty catalog | `Foo.options.json` is malformed JSON | `200`; per-entry error diagnostic `Foo.options.json: invalid UTF-8 JSON`; other entries unaffected |
| I7 | empty catalog | `Foo.options.json` has `meta.uuid` as a number | ignored, not an error; the id falls back to derivation (§8.4.2) |
| I8 | empty catalog | `Foo.storage.json` with empty `data` | no warning |
| I9 | empty catalog | source declares `@enabled true`, sidecar says `false` | source wins; nothing injected |
| I10 | empty catalog | source declares `@id my-own`, sidecar has a uuid | id is `my-own`; no `@id` injected |
| I11 | empty catalog | `conflict=banana` | `422`; `detail` may be structured here (§3.4.2) |

## J. Revision semantics

| # | Given | When | Then |
| --- | --- | --- | --- |
| J1 | seeded per C | two `GET /v1/scripts` in a row | identical `revision` |
| J2 | seeded per C | restart the server, `GET /v1/scripts` | `revision` unchanged (§6.3.4) |
| J3 | seeded per C | re-import `seed.zip` (all `unchanged`), then `GET` | `revision` unchanged — a no-op write must not move it |
| J4 | seeded per C | import a **new** script, then `GET` | `revision` changed |
| J5 | seeded per C | import a changed `Full Example` with `conflict=overwrite`, then `GET` | `revision` changed |
| J6 | seeded per C | import a changed `Full Example` with `conflict=skip`, then `GET` | `revision` **unchanged** — nothing was stored |
| J7 | any state | any `GET /v1/scripts` | `revision` matches `^sha256:[a-f0-9]{64}$` (§6.3.2) |
| J8 | two instances of your server over the same store | `GET` from each | identical `revision` (§6.3.4) |

## K. Schema strictness

| # | Assert |
| --- | --- |
| K1 | Every `UserScript` has all 7 required keys, even when empty: `id`, `enabled`, `compatible`, `checksum`, `metadata`, `code`, `diagnostics` |
| K2 | Every `UserScriptMetadata` has all 14 required keys; absent values are `""`, `[]`, `{}` or `false` — **never** `null`, never omitted |
| K3 | No object carries a key outside its schema |
| K4 | Every `id` matches `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` |
| K5 | Every `checksum` and `revision` matches `^sha256:[a-f0-9]{64}$` — lowercase hex |
| K6 | Every `diagnostic.level` is `warning` or `error` |
| K7 | Both the catalog body and the import body validate against `openapi.yaml` |
