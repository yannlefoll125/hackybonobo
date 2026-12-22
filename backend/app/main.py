from __future__ import annotations

import hmac
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, File, Header, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
import yaml

from .parser import load_catalog
from .tampermonkey import (
    MAX_ARCHIVE_BYTES,
    TampermonkeyImportError,
    import_tampermonkey_archive,
)


APP_ROOT = Path(__file__).resolve().parents[1]
SCRIPTS_DIR = Path(os.environ.get("HB_SCRIPTS_DIR", APP_ROOT / "scripts"))
API_TOKEN = os.environ.get("HB_API_TOKEN", "hackybonobo-poc-token")

app = FastAPI(
    title="HackyBonobo Backend API",
    version="0.1.0",
    description="Reference backend for the HackyBonobo browser extension POC.",
)
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^chrome-extension://[a-p]{32}$",
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization"],
)


def contract_openapi() -> dict[str, object]:
    if app.openapi_schema:
        return app.openapi_schema
    with (APP_ROOT / "openapi.yaml").open(encoding="utf-8") as contract:
        app.openapi_schema = yaml.safe_load(contract)
    return app.openapi_schema


app.openapi = contract_openapi


def require_token(authorization: str | None = Header(default=None)) -> None:
    expected = f"Bearer {API_TOKEN}"
    if not authorization or not hmac.compare_digest(authorization, expected):
        raise HTTPException(status_code=401, detail="missing or invalid bearer token")


@app.get("/healthz", tags=["system"])
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/openapi.yaml", include_in_schema=False)
def openapi_yaml() -> FileResponse:
    return FileResponse(APP_ROOT / "openapi.yaml", media_type="application/yaml")


@app.get("/v1/scripts", tags=["scripts"], dependencies=[Depends(require_token)])
def list_scripts() -> dict[str, object]:
    scripts, diagnostics, revision = load_catalog(SCRIPTS_DIR)
    return {
        "apiVersion": "hackybonobo/v1alpha1",
        "revision": revision,
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "scripts": scripts,
        "diagnostics": diagnostics,
    }


@app.get("/v1/scripts/{script_id}", tags=["scripts"], dependencies=[Depends(require_token)])
def get_script(script_id: str) -> dict[str, object]:
    scripts, _, _ = load_catalog(SCRIPTS_DIR)
    for script in scripts:
        if script["id"] == script_id:
            return script
    raise HTTPException(status_code=404, detail="script not found")


@app.post(
    "/v1/imports/tampermonkey",
    tags=["imports"],
    dependencies=[Depends(require_token)],
)
async def import_tampermonkey(
    archive: UploadFile = File(..., description="Tampermonkey ZIP backup"),
    conflict: Literal["skip", "overwrite"] = Query(default="skip"),
) -> dict[str, object]:
    content = await archive.read(MAX_ARCHIVE_BYTES + 1)
    await archive.close()
    try:
        return import_tampermonkey_archive(content, SCRIPTS_DIR, conflict)
    except TampermonkeyImportError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
