# HackyBonobo quick start

This guide starts the reference backend, loads the unpacked extension in Brave, and
runs the included script on `example.com`.

## Prerequisites

- desktop Brave based on Chromium 120 or newer;
- Docker with the Compose plugin;
- this repository checked out locally.

## 1. Start the backend

From the repository root:

```bash
docker compose up --build -d
curl -fsS http://127.0.0.1:8787/healthz
```

On Windows, open PowerShell in the repository root and run:

```powershell
.\start.ps1
```

The script uses Docker Desktop, waits up to 30 seconds for the backend, and prints
container logs if startup fails. Use `.\start.ps1 -OpenDocs` to open Swagger UI when
the backend is ready. If PowerShell blocks local scripts, run this once in the current
terminal and retry:

```powershell
Set-ExecutionPolicy -Scope Process Bypass
```

The expected response is:

```json
{"status":"ok"}
```

Optionally inspect the script catalog:

```bash
curl -fsS \
  -H 'Authorization: Bearer hackybonobo-poc-token' \
  http://127.0.0.1:8787/v1/scripts
```

Swagger UI is available at `http://127.0.0.1:8787/docs`.

## 2. Load the extension in Brave

1. Open `brave://extensions`.
2. Enable **Developer mode**.
3. Select **Load unpacked**.
4. Select the repository's `extension` directory—not the repository root.
5. Open the HackyBonobo extension's **Details** page.
6. Enable **Allow User Scripts** if that switch is present.
7. Enable **Allow in private**.

Brave controls the final two permissions; the extension cannot enable them itself.
On Chromium versions before 138, Developer mode enables user scripts and the separate
**Allow User Scripts** switch may not be shown.

## 3. Register the scripts

Open the HackyBonobo extension popup. Keep the defaults:

```text
Backend URL: http://127.0.0.1:8787
API token:   hackybonobo-poc-token
```

Press **Reload scripts**. The popup should report one registered script.

The loaded-script list shows the example script, its enable/disable toggle, and whether
it has run in the current page. On browser-internal pages, where extensions cannot
inject, the page state is shown as unavailable.

If you enabled **Allow User Scripts** while the popup was open, close and reopen the
popup before pressing the button.

## 4. Verify normal and private browsing

1. Open `https://example.com/` in a normal window and reload it.
2. Confirm that a yellow HackyBonobo banner appears.
3. Open `https://example.com/` in a Brave private window and reload it.
4. Confirm that the same banner appears there.

The script is not expected to run on `brave://` pages or other browser-internal pages.

## 5. Edit a script

Edit `backend/scripts/example-banner.user.js`, then:

1. open the extension popup;
2. press **Reload scripts**;
3. reload `https://example.com/`.

This explicit workflow is intentional in the POC. Automatic change notification and
hot reload are deferred features.

## Import a Tampermonkey export

With the backend running:

1. open the HackyBonobo popup;
2. select **Import Tampermonkey backup…**;
3. choose a Tampermonkey export ZIP;
4. select **Import from Tampermonkey**;
5. review the result and select **Reload scripts now**.

The page uses the backend URL and API token saved by the popup. You can alternatively
upload through the API:

```bash
curl --fail-with-body \
  -H 'Authorization: Bearer hackybonobo-poc-token' \
  -F 'archive=@/path/to/tampermonkey-backup.zip' \
  'http://127.0.0.1:8787/v1/imports/tampermonkey?conflict=skip'
```

PowerShell users can import the example archive with:

```powershell
$Backup = (Get-ChildItem .\backend\example\*.zip | Select-Object -First 1).FullName
curl.exe --fail-with-body `
  -H "Authorization: Bearer hackybonobo-poc-token" `
  -F "archive=@$Backup" `
  "http://127.0.0.1:8787/v1/imports/tampermonkey?conflict=skip"
```

Then press **Reload scripts** in the extension and reload matching pages. Change the
query to `conflict=overwrite` when an imported script should replace an existing copy.

## Troubleshooting

### “User Scripts are disabled”

Open `brave://extensions`, select HackyBonobo's **Details**, enable **Allow User
Scripts** if present, and reopen the popup. Also ensure Developer mode remains enabled
for the unpacked extension.

### Scripts do not run in a private window

Enable **Allow in private** on the extension's Details page, then reload the private
tab.

### Backend connection fails

Check the container and health endpoint:

```bash
docker compose ps
docker compose logs backend
curl -fsS http://127.0.0.1:8787/healthz
```

The extension accepts only loopback URLs using `http://127.0.0.1` or
`http://localhost`. The URL and token in the popup must match `docker-compose.yml`.

### Stop the POC

```bash
docker compose down
```

Registered scripts remain in Brave until the next synchronization. To remove them
immediately, use **Remove registered scripts** in the extension popup.
