import tempfile
import unittest
from pathlib import Path

from app.parser import ScriptParseError, load_catalog, parse_script


class ParserTests(unittest.TestCase):
    def write_script(self, directory: str, name: str, metadata: str, body: str = "void 0;") -> Path:
        path = Path(directory) / name
        path.write_text(
            "// ==UserScript==\n" + metadata.strip() + "\n// ==/UserScript==\n" + body,
            encoding="utf-8",
        )
        return path

    def test_parses_supported_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_script(
                directory,
                "demo.user.js",
                """
// @id demo-script
// @name Demo
// @namespace tests
// @version 1.2.3
// @match https://example.com/*
// @exclude https://example.com/private/*
// @run-at document-start
// @grant none
// @noframes
""",
            )
            parsed = parse_script(path).value
            self.assertEqual(parsed["id"], "demo-script")
            self.assertEqual(parsed["metadata"]["matches"], ["https://example.com/*"])
            self.assertEqual(parsed["metadata"]["runAt"], "document-start")
            self.assertTrue(parsed["metadata"]["noFrames"])
            self.assertTrue(parsed["compatible"])

    def test_non_none_grant_marks_script_incompatible(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_script(
                directory,
                "grant.user.js",
                """
// @name Grant test
// @include /^https:\\/\\/example\\.com\\//
// @grant GM_getValue
""",
            )
            parsed = parse_script(path).value
            self.assertFalse(parsed["compatible"])
            self.assertIn("GM_getValue", parsed["diagnostics"][0]["message"])

    def test_requires_a_positive_match(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self.write_script(directory, "bad.user.js", "// @name Missing match")
            with self.assertRaisesRegex(ScriptParseError, "@match or @include"):
                parse_script(path)

    def test_catalog_reports_bad_file_without_hiding_valid_file(self):
        with tempfile.TemporaryDirectory() as directory:
            self.write_script(
                directory,
                "good.user.js",
                "// @id good\n// @name Good\n// @match https://example.com/*",
            )
            Path(directory, "bad.user.js").write_text("not a userscript", encoding="utf-8")
            scripts, diagnostics, revision = load_catalog(Path(directory))
            self.assertEqual([script["id"] for script in scripts], ["good"])
            self.assertEqual(diagnostics[0]["file"], "bad.user.js")
            self.assertTrue(revision.startswith("sha256:"))


if __name__ == "__main__":
    unittest.main()
