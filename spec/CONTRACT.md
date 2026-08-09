# Normative Contract

Rules `openapi.yaml` cannot express. **MUST** / **SHOULD** / **MAY** per RFC 2119.

**This document constrains only what crosses the wire.** How you hold the userscripts —
files, SQLite, Postgres, object storage, a git repo, a smart contract, generated on the
fly — is entirely yours. Nothing here requires a filesystem, and no rule below is
stated in terms of one.

Every rule is observable through HTTP, so all of it is testable from outside.

---

## 1. The model

The API exposes one thing: a **catalog**, an unordered set of **userscripts**.

A userscript is a `code` string (Tampermonkey-format source) plus:

- a **stable id**, derived from the script itself (§6.1),
- an **enabled** flag,
- **normalized metadata**, which is a pure function of `code` (§5),
- a **compatible** flag, also a function of `code` (§5.6).

The catalog carries a **revision**, an opaque token that changes when the catalog's
observable content changes (§6.3), and **diagnostics** describing anything wrong (§7).

There are exactly two operations: read the catalog, and ingest scripts from a
Tampermonkey ZIP backup. That is the whole surface.

---

## 2. Deployment surface

2.1 The server MUST be reachable over plain `http://` at `127.0.0.1` or `localhost`.
The client rejects any other scheme or host outright. There is no transport security
and a static shared token, so the service MUST NOT be exposed beyond loopback.

2.2 The bearer token MUST be configurable. Its value is opaque.

2.3 The reference deployment listens on port `8787`, and the client defaults its
endpoint to `http://127.0.0.1:8787` and its token to `hackybonobo-poc-token`. Both are
user-editable, so neither is required — matching them just means the extension works
with no configuration.

2.4 No persistence guarantee is imposed. A server whose catalog is empty on every cold
start is conformant; so is one backed by durable storage.

---

## 3. Transport

### 3.1 Endpoints

| Endpoint | Auth | Notes |
| --- | --- | --- |
| `GET /healthz` | none | `{"status": "ok"}`. Liveness probe; the client calls it before import. |
| `GET /openapi.yaml` | none | SHOULD serve this contract as `application/yaml`. Not itself in the contract. |
| `GET /v1/scripts` | bearer | §4 |
| `GET /v1/scripts/{scriptId}` | bearer | §4.6 |
| `POST /v1/imports/tampermonkey` | bearer | §8 |

### 3.2 Authentication

3.2.1 Protected endpoints MUST require `Authorization: Bearer <token>`.

3.2.2 The comparison MUST be byte-exact against `"Bearer " + token` — no
case-insensitive scheme match, no whitespace tolerance.

3.2.3 The comparison SHOULD be constant-time.

3.2.4 A missing or non-matching header MUST yield `401`. A `WWW-Authenticate` header is
not required.

3.2.5 `/healthz` and `/openapi.yaml` MUST remain unauthenticated.

### 3.3 CORS — required, not optional

The client is a browser extension. Its `fetch` carries an `Authorization` header, which
triggers a CORS preflight. Get this wrong and **every** request fails before reaching
your handler.

3.3.1 The server MUST answer `OPTIONS` preflights on all `/v1/*` paths.

3.3.2 `Access-Control-Allow-Origin` MUST echo the request origin when it matches
`^chrome-extension://[a-p]{32}$`. (Chromium extension ids are 32 characters, `a`–`p`.)

3.3.3 `Access-Control-Allow-Methods` MUST include `GET` and `POST`.

3.3.4 `Access-Control-Allow-Headers` MUST include `Authorization`.

3.3.5 `Access-Control-Allow-Credentials` MUST be absent or `false`. The token is the
only credential; cookies are never used.

### 3.4 Error bodies

3.4.1 Every non-2xx response MUST carry a JSON body with a `detail` key. The client
reads `.detail` and shows it to the user; without it the UI degrades to a bare status
code.

3.4.2 For every error this contract specifies — `401`, `404`, and the `422` conditions
in §8.2 — `detail` MUST be a plain string. Errors your framework raises before reaching
a handler (unparseable body, bad query value) MAY carry a structured `detail`.

3.4.3 An unknown `scriptId` MUST be `404`, including when the id is syntactically
invalid. Do **not** return `422` for a malformed path parameter.

---

## 4. Catalog semantics

4.1 `GET /v1/scripts` MUST return:

| Field | Value |
| --- | --- |
| `apiVersion` | the constant `hackybonobo/v1alpha1` |
| `revision` | §6.3 |
| `generatedAt` | RFC 3339 timestamp at request time, UTC. Both `Z` and `+00:00` are valid. Purely informational. |
| `scripts` | every userscript in the catalog |
| `diagnostics` | §7 |

4.2 **The response is complete desired state, not a delta.** The client registers what
is present and unregisters everything else. There is no pagination, no filtering, no
delta mode, no conditional-request shortcut. A partial response silently uninstalls
the user's scripts.

4.3 Disabled and incompatible scripts MUST be included. The client needs their metadata
to render the popup and to honour `enabled` as the default toggle state.

4.4 `scripts[]` order is **implementation-defined**. It MUST be stable across
successive requests that return the same revision. The client does not depend on any
particular order; do not infer one from the fixtures.

4.5 `scripts[]` MUST NOT contain two entries with the same `id`. The client treats a
duplicate as a fatal protocol error and aborts the entire synchronization. How you
guarantee uniqueness is yours; §7.4 covers reporting a rejected collision.

4.6 `GET /v1/scripts/{scriptId}` MUST return the single userscript object — the same
object `GET /v1/scripts` would nest, not wrapped and not extended.

4.7 The catalog MUST reflect the current state at request time. A response MUST NOT be
served from a cache that could lag a completed write. In particular, a script ingested
by §8 MUST be visible to the very next `GET /v1/scripts`.

4.8 An empty catalog is a valid, non-error state: `200` with `scripts: []`. Never a
5xx.

4.9 Objects MUST carry exactly the properties in `openapi.yaml`
(`additionalProperties: false`). Required fields with no value MUST still be present as
`""`, `[]`, `{}`, or `false` — never omitted, never `null`.

---

## 5. Userscript normalization

**The core invariant: `metadata` MUST be the normalization of `code`.** They cannot
disagree. If you store metadata separately from source, you are responsible for keeping
them consistent; the wire shows only the result.

This section defines a pure function from a source string to `metadata`, `compatible`,
and (absent an explicit `@id`) `id`. It says nothing about when you run it.

### 5.1 Locating the metadata block

5.1.1 Split the source into lines on `\n`, `\r\n`, or `\r`.

5.1.2 The start is the first line **exactly equal** to `// ==UserScript==`. The end is
the first line after it **exactly equal** to `// ==/UserScript==`. Exactly — no leading
whitespace, no trailing whitespace, no variations.

5.1.3 If either marker is absent the source is invalid:
`missing a complete ==UserScript== metadata block`.

### 5.2 Reading directives

5.2.1 For each line strictly between the markers, apply:

```
^\s*//\s*@([\w-]+)(?:\s+(.*?))?\s*$
```

where `\w` is `[A-Za-z0-9_]`. Non-matching lines MUST be ignored.

5.2.2 The key (group 1) MUST be lowercased. The value (group 2) MUST be trimmed; when
absent it is the empty string. The value is the whole remainder of the line, so it may
contain spaces.

5.2.3 Directives accumulate as key → list of values, **in source order**.

5.2.4 For single-valued fields the **last** occurrence wins. For list-valued fields
(`@match`, `@include`, `@exclude`, `@exclude-match`, `@grant`, and everything in
`extra`) all occurrences are kept in order.

### 5.3 Field derivation

| Output | Source | Default | Rule |
| --- | --- | --- | --- |
| `metadata.name` | `@name` | — | **Required.** Empty or absent ⇒ invalid: `@name is required`. |
| `metadata.namespace` | `@namespace` | `local.hackybonobo` | |
| `metadata.version` | `@version` | `0.0.0` | Never parsed or compared. |
| `metadata.description` | `@description` | `""` | |
| `metadata.author` | `@author` | `""` | |
| `metadata.matches` | `@match` | `[]` | Normalized per §5.4. |
| `metadata.includes` | `@include` | `[]` | Verbatim. |
| `metadata.excludes` | `@exclude` | `[]` | Verbatim. |
| `metadata.excludeMatches` | `@exclude-match` | `[]` | Normalized per §5.4. |
| `metadata.runAt` | `@run-at` | `document-idle` | One of `document-start`, `document-end`, `document-idle`; else invalid: `unsupported @run-at '<v>'; use document-start, document-end or document-idle`. |
| `metadata.injectInto` | `@inject-into`, `@sandbox` | `auto` | §5.5 |
| `metadata.noFrames` | `@noframes` | `false` | `true` iff the key is **present**, whatever its value. |
| `metadata.grants` | `@grant` | `["none"]` | §5.6 |
| `metadata.extra` | unknown keys | `{}` | §5.7 |
| `enabled` | `@enabled` | `true` | §5.8 |
| `code` | — | — | The **complete** source, unmodified, metadata block included. |

5.3.1 At least one `@match` or one `@include` MUST be present. Neither ⇒ invalid:
`at least one @match or @include is required`.

### 5.4 Bare-origin match normalization

Tampermonkey accepts a match pattern with no path; Chromium's match-pattern grammar
requires one.

5.4.1 If a `@match` or `@exclude-match` value fully matches

```
^(?:\*|https?|ftp)://[^/]+$
```

a single `/` MUST be appended. `https://example.com` → `https://example.com/`.

5.4.2 All other values pass through unchanged. `https://example.com/*` stays as-is.

5.4.3 `@include` and `@exclude` are **never** normalized — they are wildcard-or-regex
fields, not match patterns.

5.4.4 Values are not otherwise validated. An invalid pattern passes through and is
rejected later by the browser.

### 5.5 Injection world

5.5.1 Start from `@inject-into`, lowercased, defaulting to `auto`.

5.5.2 Then `@sandbox`, uppercased, overrides it:

| `@sandbox` | resulting `injectInto` |
| --- | --- |
| `MAIN_WORLD` | `page` |
| `DOM` | `content` |
| `JAVASCRIPT` | `content` |
| anything else / absent | unchanged from 5.5.1 |

5.5.3 The result MUST be one of `auto`, `content`, `page`; else invalid:
`unsupported @inject-into '<v>'`.

5.5.4 Informative: `auto` and `content` mean the isolated user-script world, `page`
means the page's main world.

### 5.6 Grants and compatibility

5.6.1 `metadata.grants` is the `@grant` values in order. If `@grant` is absent entirely
it MUST be `["none"]`.

5.6.2 Any value other than the exact string `none` is unsupported.

5.6.3 With at least one unsupported grant, `compatible` MUST be `false` and the script
MUST carry the diagnostic

```json
{"level": "error", "message": "POC supports only @grant none; unsupported: <v1>, <v2>"}
```

with the unsupported values joined by `", "` in source order.

5.6.4 Otherwise `compatible` is `true` with no grant diagnostic.

5.6.5 An incompatible script is **not** invalid. It appears in the catalog in full; the
client refuses to register it and greys it out.

5.6.6 Edge case, normative: a bare `// @grant` with no value yields `grants: [""]`,
which is not `none`, so the script is incompatible with an empty `unsupported:` tail.

### 5.7 `extra`

5.7.1 These keys are **known** and MUST NOT appear in `extra`:

```
id  name  namespace  version  description  author  match  include
exclude  exclude-match  run-at  grant  noframes  inject-into  sandbox  enabled
```

5.7.2 Every other key MUST be preserved as `key → [values...]` in source order.
`@license`, `@require`, `@resource`, `@connect`, `@icon` and anything else are carried
losslessly and never interpreted. This is forward-compatibility: a future version can
promote a key out of `extra` without data loss.

### 5.8 `enabled`

5.8.1 Take the last `@enabled` value. Empty or absent ⇒ `true`.

5.8.2 Otherwise trim and lowercase: `true` / `yes` / `1` ⇒ `true`;
`false` / `no` / `0` ⇒ `false`.

5.8.3 Any other value is **invalid**: `expected a boolean, got '<raw>'`. The message
quotes the raw, untrimmed value.

5.8.4 `enabled` is the script's own declared default. The client keeps its own
per-script override and does not write back, so this field is advisory after first
sync.

---

## 6. Identity and integrity

### 6.1 Script id

6.1.1 If `@id` is present and non-empty it is the id. It MUST fully match
`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` and MUST NOT start with `_`; else invalid:

```
@id must be 1-64 letters, digits, '_' or '-', start with a letter/digit, and not start with '_'
```

6.1.2 Otherwise the id MUST be derived from the script's own metadata — never from
storage. A storage-assigned id (row number, insertion counter, content address of a
record) is non-conformant, because it changes when the store is rebuilt, which silently
drops the user's per-script overrides in the browser.

6.1.3 The derivation MUST be:

```
id = "hb-" + lowercase_hex(sha256(utf8(namespace + "\0" + name)))[0:16]
```

using the **resolved** values, so the default namespace `local.hackybonobo` takes part
when `@namespace` is absent. Take the first 16 hex characters (8 bytes).

6.1.4 Worked example, verifiable against `fixtures/`: name `Minimal Example` with no
`@namespace` ⇒ `hb-32531b9318b2d810`.

6.1.5 Consequence: editing `@name` or `@namespace` changes the id. That is expected —
it is why `@id` exists.

### 6.2 `checksum`

6.2.1 A pure function of the `code` field in the same response:

```
checksum = "sha256:" + lowercase_hex(sha256(utf8(code)))
```

6.2.2 Lowercase hex, matching `^sha256:[a-f0-9]{64}$`.

6.2.3 The current client does not read it. It is defined so that any two conformant
servers holding the same script agree, and so a client can cheaply detect a changed
script in a future version.

### 6.3 `revision`

6.3.1 `revision` is an **opaque token**. The client only ever compares it for equality
and never parses it. No implementation may attach meaning to its internals.

6.3.2 It MUST match `^sha256:[a-f0-9]{64}$` — the schema requires that shape even
though the value is opaque.

6.3.3 It MUST change whenever the catalog's observable content changes: any addition,
removal, or change to any script or to `diagnostics`.

6.3.4 It MUST NOT change when that content is unchanged. Request time, a restart, a
different instance behind a load balancer, or a rewrite that preserves content MUST all
yield the same value. `generatedAt` is excluded by definition.

6.3.5 The algorithm is **implementation-defined**. One storage-free recipe that
satisfies 6.3.3 and 6.3.4: canonically serialize `scripts` (sorted by `id`) and
`diagnostics` (sorted deterministically), concatenate, and take the SHA-256. The
reference implementation uses a different, storage-specific method; do not copy it and
do not expect its values to match yours.

---

## 7. Diagnostics

Diagnostics report anything the user should know that is not a request failure.

7.1 Two flavours:

- **Script-level** (`UserScript.diagnostics`): conditions intrinsic to a valid stored
  script. Currently only the unsupported-grant error (§5.6.3). These entries carry
  `level` and `message` **only**.
- **Catalog-level** (`ScriptCatalog.diagnostics`): the aggregate. For each script, a
  copy of its script-level diagnostics **with `scriptId` added**; plus anything wrong
  at catalog scope.

7.2 `level` is `error` or `warning`. `error` means the script will not run; `warning`
means it runs with something ignored.

7.3 The `file` field is an **optional, implementation-defined locator** for where the
problem lives — a filename, a row key, a transaction hash, an archive entry name. It is
free text for humans. Clients MUST NOT parse it and servers MAY omit it.

7.4 **One bad script MUST NOT hide the good ones.** If a stored script cannot be served
— it fails §5, or its id collides with another (§4.5), or it cannot be read — the
request MUST still succeed. Omit that script from `scripts[]` and report it as a
catalog-level diagnostic. Never fail the whole catalog over one bad entry.

7.5 A server whose only ingestion path is §8, and which therefore validates everything
at write time, MAY always return `diagnostics: []` at catalog level. The array MUST
still be present. §7.4 binds only when invalid content can reach the store — which
happens whenever there is any write path outside this API.

7.6 Catalog-level diagnostic order is implementation-defined but MUST be stable for a
given revision.

---

## 8. Tampermonkey import

`POST /v1/imports/tampermonkey` is the only operation that changes the catalog. It
ingests a Tampermonkey ZIP backup. The rules below are about the **archive format** —
what you do with the result is your storage's business.

### 8.1 Request

- Body: `multipart/form-data`, one binary part named `archive`.
- Query: `conflict` ∈ {`skip`, `overwrite`}, default `skip`.

### 8.2 Archive-level rejections — all `422`

These abort the whole request; the catalog MUST be left untouched.

| Condition | Limit |
| --- | --- |
| Request body too large | > 10 MiB |
| Not a valid ZIP | — |
| Too many entries | > 500 |
| One entry too large uncompressed | > 5 MiB |
| Total uncompressed size too large | > 25 MiB (zip-bomb guard) |
| Any encrypted entry | ZIP general-purpose bit 0 set |
| Unsafe entry path | §8.2.1 |
| Duplicate normalized entry name | — |
| No `.user.js` entry at all | — |

8.2.1 Normalize each entry name by replacing `\` with `/` and applying POSIX path
normalization. Reject if any component is `..` or the path starts with `/`. Directory
entries are skipped, not counted. This matters even with no filesystem: the names are
attacker-controlled and are echoed back in the response.

8.2.2 The size checks MUST use the ZIP header's declared uncompressed size, checked
**before** decompressing, and MUST accumulate across entries so a bomb cannot arrive as
many small entries.

8.2.3 The limits are a defence-in-depth minimum. A stricter implementation MAY reject
earlier.

### 8.3 Per-entry processing

For each `.user.js` entry:

1. Decode UTF-8; a leading BOM MUST be stripped.
2. Note which metadata keys the source already declares (§5.2 rules).
3. Read sidecars (§8.4).
4. Inject directives (§8.5).
5. Normalize per §5 to obtain the id.
6. Resolve the conflict and ingest (§8.6).

8.3.1 The order in which entries are processed is implementation-defined, but MUST be
deterministic for a given archive, since it decides which of two colliding entries wins
(§8.6.2).

### 8.4 Sidecar entries

For an entry named `<stem>.user.js`, look for archive entries by exact name:

| Entry | Read | Effect |
| --- | --- | --- |
| `<stem>.options.json` | `meta.uuid` (string) | Trimmed; if non-empty, used for the injected id. |
| | `settings.enabled` (boolean) | Imported enabled state. Default `true`. |
| | `options.override.{use_matches,use_includes,use_excludes,use_connects,use_blockers}` | If **any** is truthy, warn: `Tampermonkey per-script metadata overrides are not imported; source metadata is used.` |
| `<stem>.storage.json` | `data` | If truthy, warn: `Tampermonkey GM storage is not imported because GM_* APIs are not supported yet.` |

8.4.1 Sidecar JSON MUST be decoded as UTF-8 with an optional BOM. Malformed JSON or a
non-object top level is a per-entry failure (§8.7):
`<name>: invalid UTF-8 JSON` / `<name>: expected a JSON object`.

8.4.2 Wrong-typed values MUST be ignored, not rejected — a non-string `uuid` or
non-boolean `enabled` falls back to the default.

8.4.3 Missing sidecars are normal, not a diagnostic.

### 8.5 Directive injection

8.5.1 Inject `@id tm-<uuid>` **only if** the source declares no `@id` **and** a uuid was
found. Inject `@enabled <true|false>` **only if** the source declares no `@enabled`. An
explicit directive in the source always wins over a sidecar.

8.5.2 Each injected line MUST be `//`, a space, `@`, the key padded with spaces to
width 14, a space, then the value:

```
// @id             tm-7c1f0e2a-3b4c-4d5e-8f90-a1b2c3d4e5f6
// @enabled        false
```

8.5.3 Injected lines go immediately **before** the `// ==/UserScript==` line, id first.

8.5.4 Line ending: `\r\n` if the source contains `\r\n` anywhere, else `\n`.

8.5.5 The ingested source is the one **with** injections. It is therefore what later
appears as `code`, and what `checksum` is taken over.

### 8.6 Conflicts

8.6.1 A conflict is: the catalog already holds a script with this id. Compare by id and
by `code`, nothing else.

8.6.2 If an earlier entry **in the same request** already claimed that id, emit an
error diagnostic `another archive script resolves to <locator>` and produce **no**
result row for this entry.

8.6.3 Otherwise:

| Situation | `action` | Catalog changes? |
| --- | --- | --- |
| No script with that id | `created` | yes |
| Exists, `code` byte-identical | `unchanged` | no |
| Exists, `code` differs, `conflict=skip` | `skipped` | no — the stored script MUST be left exactly as it was |
| Exists, `code` differs, `conflict=overwrite` | `overwritten` | yes |

8.6.4 Ingestion of a single script MUST be atomic: it becomes fully visible in the
catalog or not at all. A failure mid-import MUST NOT leave a script observable in a
partial or unparseable state. The import as a whole is **not** required to be atomic —
a per-entry failure leaves earlier entries ingested (§8.7).

### 8.7 Per-entry failures

8.7.1 A failure on one entry — bad UTF-8, missing metadata block, §5 invalidity, bad
sidecar, storage error — MUST NOT fail the request and MUST NOT abort remaining
entries. Emit an error diagnostic with `file` set to the archive entry name and
continue.

8.7.2 Only §8.2 produces `422`.

### 8.8 Response

```json
{"format": "tampermonkey-zip", "scripts": [...], "diagnostics": [...]}
```

8.8.1 One `scripts[]` row per successfully ingested entry: `sourceFile` (the archive
entry name, verbatim), `targetFile`, `scriptId`, `action`.

8.8.2 `targetFile` is an **implementation-defined locator** for where the script landed
— it is shown to the user and MUST be non-empty, but nothing parses it. The reference
uses `<scriptId>.user.js`; a database-backed server may use a row key or repeat the id.

8.8.3 `diagnostics[]` entries carry `file` = the relevant **archive entry** name, and
`scriptId` when known. Grant diagnostics from §5.6.3 are forwarded here.

8.8.4 A response with an empty `scripts` array and only diagnostics is still `200`, as
long as the archive itself was valid.

8.8.5 The server MUST NOT push or notify. Ingested scripts are visible on the next
`GET /v1/scripts` (§4.7), but the user still has to press **Reload scripts** in the
extension for anything to reach the browser.

---

## Appendix — the reference implementation (non-normative)

None of this binds you. It is here so you can read `backend/` without mistaking its
choices for requirements.

The reference stores scripts as `.user.js` files in a directory given by
`HB_SCRIPTS_DIR`, and rebuilds the catalog by scanning that directory on every request.
Consequences, all of them implementation detail:

- It discovers `*.user.js` non-recursively and ignores every other name — which is why
  renaming a file to `*.user.js.disabled` removes it from the catalog entirely (as
  distinct from `@enabled false`, which keeps it listed and user-toggleable).
- It orders `scripts[]` and diagnostics by filename. §4.4 does not require this.
- It computes `revision` by hashing filename + `NUL` + raw bytes for each file in
  filename order, so an unparseable file still moves the revision. §6.3.5 does not
  require this, and your values will differ.
- Its `diagnostic.file` and `targetFile` are filenames (§7.3, §8.8.2).
- It writes via a temporary file in the same directory renamed over the target, at mode
  `0644` — one way to satisfy §8.6.4.
- Because a directory is an out-of-band write path, §7.4 binds it in full: hand-dropped
  invalid files become catalog diagnostics rather than a failed request.
- It decodes stored files as strict UTF-8 without stripping a BOM, so a hand-dropped
  BOM'd file fails §5.1.2 — while the same bytes imported through §8.3 succeed, since
  import strips the BOM. A server with no out-of-band write path never sees this.
