# HackyBonobo Backend Contract Pack

Everything needed to implement a HackyBonobo backend in **any** language, framework, or
storage, without reading the reference implementation.

## What you are building

A small local HTTP service that serves a **catalog of Tampermonkey-format userscripts**
to a browser extension, and can ingest scripts from a Tampermonkey ZIP backup.

**The contract says nothing about how you store the scripts.** Files, SQLite, Postgres,
object storage, a git repo, a smart contract, generated on the fly — all conformant.
The reference implementation happens to scan a directory; that is one choice among
many, and the pack marks every place where its choice is *not* a requirement.

What the contract does constrain: the shape of the wire, how a userscript's source
normalizes into metadata, how a script's identity is derived, and what must never
happen (partial catalogs, duplicate ids, one bad script taking down the rest).

## Read in this order

| File | What it gives you |
| --- | --- |
| `openapi.yaml` | The wire contract: paths, status codes, JSON schemas. **Authoritative for shape.** |
| `CONTRACT.md` | The rules OpenAPI cannot express: normalization, identity, revision semantics, diagnostics, import, CORS. **Authoritative for behaviour.** |
| `CONFORMANCE.md` | Black-box acceptance tests. You are done when they pass. |
| `fixtures/` | A seed archive and the exact responses it must produce. |

`openapi.yaml` alone is **not** sufficient. Roughly half the observable behaviour —
metadata normalization, id derivation, diagnostic policy, import semantics — lives only
in `CONTRACT.md`.

`spec/openapi.yaml` is a **copy** of `backend/openapi.yaml`, kept so this directory
stands alone. `make spec-check` fails if they drift; edit `backend/openapi.yaml`.

## Non-negotiables

These silently break the extension and are easy to miss.

1. **The catalog is complete desired state, not a delta.** Anything absent from
   `GET /v1/scripts` gets unregistered from the browser. A partial response uninstalls
   the user's scripts. (`CONTRACT.md` §4.2)
2. **`metadata` must be the normalization of `code`.** They can never disagree, however
   you store them. (§5)
3. **Ids are derived from the script, never from storage.** A storage-assigned id
   changes when the store is rebuilt and silently drops the user's per-script
   overrides. (§6.1.2)
4. **`revision` must move iff the catalog's content changes** — not on restart, not on
   a no-op write. The algorithm is yours; the semantics are not. (§6.3)
5. **CORS must allow the extension origin and the `Authorization` header**, or every
   request fails preflight before reaching your handler. (§3.3)
6. **One bad script must not hide the good ones.** (§7.4)
7. **Error bodies need a `detail` key.** The client renders it. (§3.4)

## Deliberately out of scope

Do not build these:

- Any push, websocket, SSE, or hot-reload channel. Synchronization is client-pull only,
  triggered by the user pressing **Reload scripts**.
- Write endpoints for scripts (create / edit / delete). `POST /v1/imports/tampermonkey`
  is the only operation in the contract that changes the catalog. How else scripts get
  in — an editor writing files, an admin UI, a migration — is outside the API.
- `GM_*` API support, `@require` or `@resource` fetching. These are parsed and
  preserved losslessly but never executed or resolved.
- Multi-user auth, sessions, refresh tokens. One static bearer token, one local user,
  loopback only.

## Definition of done

- Every case in `CONFORMANCE.md` passes.
- Importing `fixtures/seed.zip` into an empty catalog reproduces
  `fixtures/import-result.json`, and the subsequent `GET /v1/scripts` reproduces
  `fixtures/catalog.json` — excluding the fields marked implementation-defined.
- Your response bodies validate against `openapi.yaml` with `additionalProperties:
  false` enforced.
