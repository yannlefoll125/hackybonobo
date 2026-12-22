# HackyBonobo POC

HackyBonobo is a Brave/Chromium Manifest V3 extension that explicitly synchronizes
Tampermonkey-style userscripts from a local, editor-independent HTTP API. The POC
contains:

- `extension/`: an unpacked Brave extension using `chrome.userScripts`;
- `backend/openapi.yaml`: the authoritative OpenAPI 3.1 contract;
- `backend/`: a FastAPI reference implementation packaged as a container;
- `backend/scripts/`: editable `.user.js` files served by the backend.

For the shortest installation path, see [QUICKSTART.md](QUICKSTART.md).

There is intentionally no hot reload yet. Saving a file changes the backend catalog,
but nothing happens in Brave until **Reload scripts** is pressed. Already-open pages
must then be reloaded.

## Architecture

```text
backend/scripts/*.user.js
          │
          ▼
HackyBonobo REST API on 127.0.0.1
          │ explicit synchronization
          ▼
Brave extension service worker
          │ chrome.userScripts
          ▼
matching normal and private pages
```

The browser retains registered scripts between navigations, so the backend is not in
the page-loading path. An unavailable backend prevents synchronization but does not
stop scripts that were already registered.

## Quick start with Brave

Requirements: a recent desktop Brave based on Chromium 120 or newer, Docker with
Compose, and access to `brave://extensions`.

1. Start the backend:

   ```bash
   docker compose up --build -d
   curl http://127.0.0.1:8787/healthz
   curl -H 'Authorization: Bearer hackybonobo-poc-token' \
     http://127.0.0.1:8787/v1/scripts
   ```

   On Windows with Docker Desktop, PowerShell users can run instead:

   ```powershell
   .\start.ps1
   ```

   Add `-OpenDocs` to open Swagger UI after the backend becomes healthy, or
   `-NoBuild` to reuse the existing image.

2. Open `brave://extensions`, enable **Developer mode**, click **Load unpacked**, and
   select this repository's `extension` directory.

3. Open the extension's **Details** page:

   - enable **Allow User Scripts** if Brave displays that switch;
   - enable **Allow in private**.

   Brave controls both permissions; an extension is not allowed to turn them on for
   the user. In Chromium versions before 138, Developer mode itself enables the User
   Scripts API, so the first switch may not exist.

4. Pin/open HackyBonobo, retain the POC URL and token, and press **Reload scripts**.

5. Visit `https://example.com/` and reload the page. A yellow banner demonstrates
   injection. Open the same URL in a Brave private window to verify private-mode
   injection.

If **Allow User Scripts** was changed while the popup was open, close and reopen the
popup before retrying. Brave may need to recreate the extension context before the API
appears.

## Editing and explicitly reloading scripts

Edit or add `backend/scripts/*.user.js`. The directory is mounted into the container,
and the backend rescans it on every API request. Then:

1. press **Reload scripts** in the extension;
2. reload matching web pages.

Deleting a file, setting `@enabled false`, or making a script incompatible causes its
previous registration to be removed during the next explicit synchronization.

The popup lists the catalog after synchronization. Each compatible script has an
extension-local enable/disable toggle; that choice is retained across later catalog
reloads. **Active on page** means the script started in the current document. Toggle
changes control future page loads, so a script that already ran remains marked active
until the page is reloaded. The pinned extension icon shows a green indicator in its
bottom-left corner while at least one script has started in the current tab.

The disabled `regex-example.user.js.disabled` file demonstrates regex matching. Rename
it to end in `.user.js`, press **Reload scripts**, and it becomes part of the catalog.

## Importing a Tampermonkey backup

The backend can import the ZIP produced by Tampermonkey's **Utilities → Export**
feature. It imports every `.user.js` entry and reads the matching `.options.json` to
preserve Tampermonkey's UUID and enabled state:

1. Open the HackyBonobo extension popup.
2. Select **Import Tampermonkey backup…**.
3. Choose the export ZIP and the desired conflict behavior.
4. Select **Import from Tampermonkey**.
5. Review the per-script results, then select **Reload scripts now**.

The importer opens as a full extension page in a regular Brave window, including when
it was launched from a private window. It uses the backend URL and token last saved by
the popup.

The same operation is available directly through the API:

```bash
curl --fail-with-body \
  -H 'Authorization: Bearer hackybonobo-poc-token' \
  -F 'archive=@/path/to/tampermonkey-backup.zip' \
  'http://127.0.0.1:8787/v1/imports/tampermonkey?conflict=skip'
```

On Windows PowerShell, call the Windows `curl.exe` executable explicitly:

```powershell
$Backup = (Get-ChildItem .\backend\example\*.zip | Select-Object -First 1).FullName
curl.exe --fail-with-body `
  -H "Authorization: Bearer hackybonobo-poc-token" `
  -F "archive=@$Backup" `
  "http://127.0.0.1:8787/v1/imports/tampermonkey?conflict=skip"
```

The conflict modes are:

- `skip` (default): retain an existing script with different content;
- `overwrite`: replace an existing script that has the same imported ID.

Each response reports `created`, `overwritten`, `unchanged`, or `skipped` per script.
Imported files are written to `backend/scripts/`. Tampermonkey metadata overrides and
non-empty GM storage are reported as diagnostics but are not imported; `GM_*` APIs are
outside the POC's current scope.

After importing, press **Reload scripts** in the extension and reload matching pages.

## Supported userscript metadata

The parser uses a normal userscript metadata block:

```javascript
// ==UserScript==
// @id          my-script
// @name        My script
// @namespace   local.example
// @version     1.0.0
// @description An example
// @match       https://example.com/*
// @include     /^https:\/\/example\.org\/items\/[0-9]+$/
// @exclude     *://example.com/private/*
// @run-at      document-idle
// @grant       none
// @noframes
// @inject-into content
// @enabled     true
// ==/UserScript==
```

POC behavior:

| Directive | Support |
| --- | --- |
| `@name`, `@namespace`, `@version`, `@description`, `@author` | Parsed |
| `@match`, `@exclude-match` | Chromium match patterns |
| `@include`, `@exclude` | Wildcards or JavaScript `/regex/flags` |
| `@run-at` | `document-start`, `document-end`, `document-idle` |
| `@noframes` | Supported |
| `@sandbox MAIN_WORLD` | Runs in the page's `MAIN` world |
| `@sandbox DOM` / `JavaScript` | Runs in the isolated `USER_SCRIPT` world |
| `@inject-into` | POC alias: `auto`, `content`, or `page` |
| `@id`, `@enabled` | HackyBonobo extensions |
| `@grant` | Only `none`; `GM_*` grants are reported as incompatible |
| Unknown directives | Preserved under `metadata.extra` |

When `@id` is omitted, the backend derives a stable ID from `@namespace` and `@name`.
At least one `@match` or `@include` is required.

Scripts default to Chromium's isolated `USER_SCRIPT` world. Use page/`MAIN` injection
only when the code must interact with page-owned JavaScript globals; the page can see
and interfere with code in that world.

## API

The source-of-truth contract is [`backend/openapi.yaml`](backend/openapi.yaml). With the
backend running:

- Swagger UI: `http://127.0.0.1:8787/docs`
- OpenAPI JSON: `http://127.0.0.1:8787/openapi.json`
- OpenAPI YAML: `http://127.0.0.1:8787/openapi.yaml`
- catalog: `GET http://127.0.0.1:8787/v1/scripts`
- Tampermonkey import: `POST http://127.0.0.1:8787/v1/imports/tampermonkey`

The extension treats each catalog response as desired state. It registers enabled,
compatible scripts and removes registrations absent from the response.

Any application can replace the reference backend by implementing the OpenAPI contract.
The extension currently accepts only `http://127.0.0.1` and `http://localhost` endpoints.

## Private browsing and security

The manifest declares `"incognito": "spanning"`. Once **Allow in private** is enabled,
the same background context and registered script set serve normal and private tabs.
The extension does not send visited URLs or page contents to the backend. Individual
userscripts still execute with access to their matching pages, so they must be treated
as trusted code.

The POC backend:

- publishes only on `127.0.0.1` through Compose;
- requires an API bearer token;
- accepts only extension-shaped CORS origins;
- exposes only the host scripts directory as a writable mount, which is required for
  imports.

The checked-in token is intentionally a development default, not a secret. Before
using this beyond the POC, change `HB_API_TOKEN` in `docker-compose.yml` and enter the
same value in the extension. Do not expose port 8787 on a LAN interface.

## Tests

Run parser and extension protocol tests without starting the backend:

```bash
make test
```

Container smoke test:

```bash
docker compose up --build -d
curl -fsS http://127.0.0.1:8787/healthz
curl -fsS -H 'Authorization: Bearer hackybonobo-poc-token' \
  http://127.0.0.1:8787/v1/scripts
docker compose down
```

## Deliberately deferred

- WebSocket/SSE change notification and hot reload;
- disposal hooks for safely replacing a running script;
- `GM_*` APIs, `@require`, resources, imported GM storage, menus, and update URLs;
- optional per-site permission requests instead of the POC's `<all_urls>` permission;
- HTTPS/non-loopback backends and production token provisioning;
- Firefox support and automated Brave UI tests.
