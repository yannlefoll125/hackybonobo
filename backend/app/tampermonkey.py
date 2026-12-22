from __future__ import annotations

import io
import json
import os
import tempfile
from pathlib import Path, PurePosixPath
from typing import Any, Literal
from zipfile import BadZipFile, ZipFile

from .parser import (
    DIRECTIVE_RE,
    HEADER_END,
    HEADER_START,
    ScriptParseError,
    parse_script_source,
)


MAX_ARCHIVE_BYTES = 10 * 1024 * 1024
MAX_ENTRIES = 500
MAX_ENTRY_BYTES = 5 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024
ConflictMode = Literal["skip", "overwrite"]


class TampermonkeyImportError(ValueError):
    pass


def _decode_json(raw: bytes, filename: str) -> dict[str, Any]:
    try:
        value = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise TampermonkeyImportError(f"{filename}: invalid UTF-8 JSON") from error
    if not isinstance(value, dict):
        raise TampermonkeyImportError(f"{filename}: expected a JSON object")
    return value


def _metadata_keys(source: str) -> set[str]:
    lines = source.splitlines()
    try:
        start = lines.index(HEADER_START)
        end = lines.index(HEADER_END, start + 1)
    except ValueError as error:
        raise ScriptParseError("missing a complete ==UserScript== metadata block") from error
    keys: set[str] = set()
    for line in lines[start + 1 : end]:
        match = DIRECTIVE_RE.match(line)
        if match:
            keys.add(match.group(1).lower())
    return keys


def _insert_directives(source: str, directives: list[tuple[str, str]]) -> str:
    if not directives:
        return source
    newline = "\r\n" if "\r\n" in source else "\n"
    lines = source.splitlines(keepends=True)
    end_index = next(
        (index for index, line in enumerate(lines) if line.rstrip("\r\n") == HEADER_END),
        None,
    )
    if end_index is None:
        raise ScriptParseError("missing a complete ==UserScript== metadata block")
    inserted = [f"// @{key:<14} {value}{newline}" for key, value in directives]
    lines[end_index:end_index] = inserted
    return "".join(lines)


def _tampermonkey_options(
    archive: ZipFile, entries: dict[str, Any], script_name: str
) -> tuple[str | None, bool, list[dict[str, str]]]:
    stem = script_name[: -len(".user.js")]
    options_name = f"{stem}.options.json"
    storage_name = f"{stem}.storage.json"
    diagnostics: list[dict[str, str]] = []
    uuid: str | None = None
    enabled = True

    if options_name in entries:
        options = _decode_json(archive.read(entries[options_name]), options_name)
        meta = options.get("meta", {})
        settings = options.get("settings", {})
        if isinstance(meta, dict) and isinstance(meta.get("uuid"), str):
            candidate = meta["uuid"].strip()
            if candidate:
                uuid = candidate
        if isinstance(settings, dict) and isinstance(settings.get("enabled"), bool):
            enabled = settings["enabled"]

        overrides = (
            options.get("options", {}).get("override", {})
            if isinstance(options.get("options"), dict)
            else {}
        )
        if isinstance(overrides, dict) and any(
            overrides.get(key)
            for key in (
                "use_matches",
                "use_includes",
                "use_excludes",
                "use_connects",
                "use_blockers",
            )
        ):
            diagnostics.append(
                {
                    "level": "warning",
                    "file": options_name,
                    "message": "Tampermonkey per-script metadata overrides are not imported; source metadata is used.",
                }
            )

    if storage_name in entries:
        storage = _decode_json(archive.read(entries[storage_name]), storage_name)
        if storage.get("data"):
            diagnostics.append(
                {
                    "level": "warning",
                    "file": storage_name,
                    "message": "Tampermonkey GM storage is not imported because GM_* APIs are not supported yet.",
                }
            )

    return uuid, enabled, diagnostics


def _atomic_write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as temporary:
            temporary.write(content)
            temporary_name = temporary.name
        os.chmod(temporary_name, 0o644)
        os.replace(temporary_name, path)
    finally:
        if temporary_name and os.path.exists(temporary_name):
            os.unlink(temporary_name)


def import_tampermonkey_archive(
    archive_bytes: bytes, scripts_dir: Path, conflict: ConflictMode = "skip"
) -> dict[str, Any]:
    if len(archive_bytes) > MAX_ARCHIVE_BYTES:
        raise TampermonkeyImportError(
            f"archive exceeds the {MAX_ARCHIVE_BYTES // (1024 * 1024)} MiB limit"
        )
    if conflict not in {"skip", "overwrite"}:
        raise TampermonkeyImportError(f"unsupported conflict mode {conflict!r}")

    try:
        archive = ZipFile(io.BytesIO(archive_bytes))
    except BadZipFile as error:
        raise TampermonkeyImportError("file is not a valid ZIP archive") from error

    results: list[dict[str, str]] = []
    diagnostics: list[dict[str, str]] = []
    seen_targets: set[str] = set()

    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ENTRIES:
            raise TampermonkeyImportError(f"archive contains more than {MAX_ENTRIES} entries")
        total_size = 0
        entries: dict[str, Any] = {}
        for info in infos:
            if info.is_dir():
                continue
            if info.flag_bits & 0x1:
                raise TampermonkeyImportError("encrypted ZIP entries are not supported")
            if info.file_size > MAX_ENTRY_BYTES:
                raise TampermonkeyImportError(f"{info.filename}: entry exceeds the 5 MiB limit")
            total_size += info.file_size
            if total_size > MAX_UNCOMPRESSED_BYTES:
                raise TampermonkeyImportError("archive exceeds the 25 MiB uncompressed limit")
            normalized = str(PurePosixPath(info.filename.replace("\\", "/")))
            if ".." in PurePosixPath(normalized).parts or normalized.startswith("/"):
                raise TampermonkeyImportError(f"{info.filename}: unsafe archive path")
            if normalized in entries:
                raise TampermonkeyImportError(f"{normalized}: duplicate archive entry")
            entries[normalized] = info

        script_names = sorted(name for name in entries if name.endswith(".user.js"))
        if not script_names:
            raise TampermonkeyImportError("archive does not contain any .user.js files")

        for script_name in script_names:
            try:
                raw_source = archive.read(entries[script_name])
                source = raw_source.decode("utf-8-sig")
                existing_keys = _metadata_keys(source)
                uuid, enabled, option_diagnostics = _tampermonkey_options(
                    archive, entries, script_name
                )
                diagnostics.extend(option_diagnostics)

                directives: list[tuple[str, str]] = []
                if "id" not in existing_keys and uuid:
                    directives.append(("id", f"tm-{uuid}"))
                if "enabled" not in existing_keys:
                    directives.append(("enabled", str(enabled).lower()))
                source = _insert_directives(source, directives)
                parsed = parse_script_source(source).value
                script_id = parsed["id"]
                target_name = f"{script_id}.user.js"

                if target_name in seen_targets:
                    diagnostics.append(
                        {
                            "level": "error",
                            "file": script_name,
                            "message": f"another archive script resolves to {target_name}",
                        }
                    )
                    continue
                seen_targets.add(target_name)

                target = scripts_dir / target_name
                if target.exists():
                    current = target.read_text(encoding="utf-8")
                    if current == source:
                        action = "unchanged"
                    elif conflict == "skip":
                        action = "skipped"
                    else:
                        _atomic_write(target, source)
                        action = "overwritten"
                else:
                    _atomic_write(target, source)
                    action = "created"

                results.append(
                    {
                        "sourceFile": script_name,
                        "targetFile": target_name,
                        "scriptId": script_id,
                        "action": action,
                    }
                )
                for diagnostic in parsed["diagnostics"]:
                    diagnostics.append(
                        {**diagnostic, "file": script_name, "scriptId": script_id}
                    )
            except (
                BadZipFile,
                UnicodeDecodeError,
                OSError,
                ScriptParseError,
                TampermonkeyImportError,
            ) as error:
                diagnostics.append(
                    {"level": "error", "file": script_name, "message": str(error)}
                )

    return {
        "format": "tampermonkey-zip",
        "scripts": results,
        "diagnostics": diagnostics,
    }
