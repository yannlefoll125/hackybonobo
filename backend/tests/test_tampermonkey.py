import io
import json
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from app.parser import load_catalog
from app.tampermonkey import TampermonkeyImportError, import_tampermonkey_archive


SCRIPT = """// ==UserScript==
// @name         Imported script
// @namespace    http://tampermonkey.net/
// @version      1.0.0
// @match        https://www.google.com
// @grant        none
// ==/UserScript==

document.documentElement.dataset.imported = "yes";
"""


def archive_bytes(
    script: str = SCRIPT,
    *,
    enabled: bool = True,
    storage: dict | None = None,
    script_name: str = "Imported script.user.js",
) -> bytes:
    stem = script_name[: -len(".user.js")]
    options = {
        "options": {"override": {"use_matches": []}},
        "settings": {"enabled": enabled},
        "meta": {
            "name": "Imported script",
            "uuid": "2deea449-2068-427c-8dc2-6c67fcd82b34",
        },
    }
    output = io.BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        archive.writestr(script_name, script)
        archive.writestr(f"{stem}.options.json", json.dumps(options))
        archive.writestr(
            f"{stem}.storage.json",
            json.dumps({"ts": 1, "data": storage or {}}),
        )
    return output.getvalue()


class TampermonkeyImportTests(unittest.TestCase):
    def test_imports_uuid_enabled_state_and_normalizes_bare_match(self):
        with tempfile.TemporaryDirectory() as directory:
            result = import_tampermonkey_archive(
                archive_bytes(enabled=False, storage={"answer": 42}), Path(directory)
            )

            self.assertEqual(result["scripts"][0]["action"], "created")
            self.assertEqual(
                result["scripts"][0]["scriptId"],
                "tm-2deea449-2068-427c-8dc2-6c67fcd82b34",
            )
            target = Path(directory) / result["scripts"][0]["targetFile"]
            source = target.read_text(encoding="utf-8")
            self.assertIn("@id", source)
            self.assertIn("tm-2deea449-2068-427c-8dc2-6c67fcd82b34", source)
            self.assertIn("false", source)
            self.assertTrue(any("GM storage" in item["message"] for item in result["diagnostics"]))

            scripts, diagnostics, _ = load_catalog(Path(directory))
            self.assertEqual(diagnostics, [])
            self.assertFalse(scripts[0]["enabled"])
            self.assertEqual(scripts[0]["metadata"]["matches"], ["https://www.google.com/"])

    def test_skip_unchanged_and_overwrite_conflicts(self):
        with tempfile.TemporaryDirectory() as directory:
            scripts_dir = Path(directory)
            first = import_tampermonkey_archive(archive_bytes(), scripts_dir)
            self.assertEqual(first["scripts"][0]["action"], "created")
            second = import_tampermonkey_archive(archive_bytes(), scripts_dir)
            self.assertEqual(second["scripts"][0]["action"], "unchanged")

            changed = archive_bytes(script=SCRIPT.replace('"yes"', '"changed"'))
            skipped = import_tampermonkey_archive(changed, scripts_dir, "skip")
            self.assertEqual(skipped["scripts"][0]["action"], "skipped")
            self.assertNotIn("changed", next(scripts_dir.glob("*.user.js")).read_text())

            overwritten = import_tampermonkey_archive(changed, scripts_dir, "overwrite")
            self.assertEqual(overwritten["scripts"][0]["action"], "overwritten")
            self.assertIn("changed", next(scripts_dir.glob("*.user.js")).read_text())

    def test_rejects_invalid_empty_and_unsafe_archives(self):
        with tempfile.TemporaryDirectory() as directory:
            scripts_dir = Path(directory)
            with self.assertRaisesRegex(TampermonkeyImportError, "valid ZIP"):
                import_tampermonkey_archive(b"not a zip", scripts_dir)

            empty = io.BytesIO()
            with ZipFile(empty, "w"):
                pass
            with self.assertRaisesRegex(TampermonkeyImportError, "does not contain"):
                import_tampermonkey_archive(empty.getvalue(), scripts_dir)

            unsafe = io.BytesIO()
            with ZipFile(unsafe, "w") as archive:
                archive.writestr("../escape.user.js", SCRIPT)
            with self.assertRaisesRegex(TampermonkeyImportError, "unsafe archive path"):
                import_tampermonkey_archive(unsafe.getvalue(), scripts_dir)


if __name__ == "__main__":
    unittest.main()
