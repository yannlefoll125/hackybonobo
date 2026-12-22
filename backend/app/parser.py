from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any


HEADER_START = "// ==UserScript=="
HEADER_END = "// ==/UserScript=="
DIRECTIVE_RE = re.compile(r"^\s*//\s*@([\w-]+)(?:\s+(.*?))?\s*$")
VALID_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
RUN_AT_VALUES = {"document-start", "document-end", "document-idle"}
INJECT_VALUES = {"auto", "content", "page"}
BARE_MATCH_RE = re.compile(r"^(?:\*|https?|ftp)://[^/]+$")


class ScriptParseError(ValueError):
    pass


@dataclass(frozen=True)
class ParsedScript:
    value: dict[str, Any]
    diagnostics: list[dict[str, Any]]


def _one(headers: dict[str, list[str]], key: str, default: str = "") -> str:
    values = headers.get(key, [])
    return values[-1] if values else default


def _boolean(value: str, default: bool) -> bool:
    if not value:
        return default
    normalized = value.strip().lower()
    if normalized in {"true", "yes", "1"}:
        return True
    if normalized in {"false", "no", "0"}:
        return False
    raise ScriptParseError(f"expected a boolean, got {value!r}")


def _match_pattern(value: str) -> str:
    # Tampermonkey accepts a bare origin, while Chromium's match-pattern grammar
    # requires a path component. `/` preserves the exact-origin intent.
    return value + "/" if BARE_MATCH_RE.fullmatch(value) else value


def _script_id(headers: dict[str, list[str]], name: str, namespace: str) -> str:
    explicit = _one(headers, "id")
    if explicit:
        if not VALID_ID_RE.fullmatch(explicit) or explicit.startswith("_"):
            raise ScriptParseError(
                "@id must be 1-64 letters, digits, '_' or '-', start with a letter/digit, "
                "and not start with '_'"
            )
        return explicit
    digest = hashlib.sha256(f"{namespace}\0{name}".encode()).hexdigest()[:16]
    return f"hb-{digest}"


def parse_script_source(source: str) -> ParsedScript:
    lines = source.splitlines()
    try:
        start = lines.index(HEADER_START)
        end = lines.index(HEADER_END, start + 1)
    except ValueError as error:
        raise ScriptParseError("missing a complete ==UserScript== metadata block") from error

    headers: dict[str, list[str]] = {}
    for line in lines[start + 1 : end]:
        match = DIRECTIVE_RE.match(line)
        if match:
            key = match.group(1).lower()
            headers.setdefault(key, []).append((match.group(2) or "").strip())

    name = _one(headers, "name")
    if not name:
        raise ScriptParseError("@name is required")
    namespace = _one(headers, "namespace", "local.hackybonobo")
    version = _one(headers, "version", "0.0.0")
    matches = [_match_pattern(value) for value in headers.get("match", [])]
    includes = headers.get("include", [])
    if not matches and not includes:
        raise ScriptParseError("at least one @match or @include is required")

    run_at = _one(headers, "run-at", "document-idle")
    if run_at not in RUN_AT_VALUES:
        raise ScriptParseError(
            f"unsupported @run-at {run_at!r}; use document-start, document-end or document-idle"
        )

    inject_into = _one(headers, "inject-into", "auto").lower()
    sandbox = _one(headers, "sandbox").upper()
    if sandbox == "MAIN_WORLD":
        inject_into = "page"
    elif sandbox in {"DOM", "JAVASCRIPT"}:
        inject_into = "content"
    if inject_into not in INJECT_VALUES:
        raise ScriptParseError(f"unsupported @inject-into {inject_into!r}")

    grants = headers.get("grant", ["none"])
    unsupported_grants = [grant for grant in grants if grant != "none"]
    diagnostics: list[dict[str, Any]] = []
    if unsupported_grants:
        diagnostics.append(
            {
                "level": "error",
                "message": "POC supports only @grant none; unsupported: "
                + ", ".join(unsupported_grants),
            }
        )

    known = {
        "id", "name", "namespace", "version", "description", "author", "match",
        "include", "exclude", "exclude-match", "run-at", "grant", "noframes",
        "inject-into", "sandbox", "enabled",
    }
    extra = {key: values for key, values in headers.items() if key not in known}
    checksum = "sha256:" + hashlib.sha256(source.encode()).hexdigest()
    script_id = _script_id(headers, name, namespace)

    value: dict[str, Any] = {
        "id": script_id,
        "enabled": _boolean(_one(headers, "enabled"), True),
        "compatible": not unsupported_grants,
        "checksum": checksum,
        "metadata": {
            "name": name,
            "namespace": namespace,
            "version": version,
            "description": _one(headers, "description"),
            "author": _one(headers, "author"),
            "matches": matches,
            "includes": includes,
            "excludes": headers.get("exclude", []),
            "excludeMatches": [
                _match_pattern(value) for value in headers.get("exclude-match", [])
            ],
            "runAt": run_at,
            "injectInto": inject_into,
            "noFrames": "noframes" in headers,
            "grants": grants,
            "extra": extra,
        },
        "code": source,
        "diagnostics": diagnostics,
    }
    return ParsedScript(value=value, diagnostics=diagnostics)


def parse_script(path: Path) -> ParsedScript:
    return parse_script_source(path.read_text(encoding="utf-8"))


def load_catalog(directory: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]], str]:
    scripts: list[dict[str, Any]] = []
    diagnostics: list[dict[str, Any]] = []
    revision_material = hashlib.sha256()
    seen_ids: dict[str, str] = {}

    for path in sorted(directory.glob("*.user.js")):
        try:
            raw = path.read_bytes()
            revision_material.update(path.name.encode())
            revision_material.update(b"\0")
            revision_material.update(raw)
            parsed = parse_script(path)
            script = parsed.value
            script_id = script["id"]
            if script_id in seen_ids:
                raise ScriptParseError(
                    f"duplicate script id {script_id!r}; already used by {seen_ids[script_id]}"
                )
            seen_ids[script_id] = path.name
            for diagnostic in script["diagnostics"]:
                diagnostics.append({**diagnostic, "scriptId": script_id, "file": path.name})
            scripts.append(script)
        except (OSError, UnicodeError, ScriptParseError) as error:
            diagnostics.append({"level": "error", "file": path.name, "message": str(error)})

    return scripts, diagnostics, "sha256:" + revision_material.hexdigest()
