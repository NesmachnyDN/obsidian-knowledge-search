"""Contract tests for the exact-base engineering-quality ratchet."""

import importlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
checks = importlib.import_module("quality_checks")
gate = importlib.import_module("code_quality")


class QualityRatchetTest(unittest.TestCase):
    def test_format_new_lines_and_legacy_debt(self):
        before = "const x=1;\nconst y = 2;\n"
        after = "const x=1;\nconst y = 3;\n"
        formatted = "const x = 1;\nconst y = 3;\n"
        self.assertEqual(checks.changed_format_lines(before, after, formatted), [])
        self.assertEqual(checks.format_debt(after, formatted), 1)
        self.assertEqual(
            checks.changed_format_lines(before, "const x=1;\nconst y=3;\n", formatted),
            [2],
        )
        self.assertEqual(checks.format_debt("x", "x\n"), 1)

    def test_existing_unformatted_source_does_not_authorize_new_debt(self):
        path = "plugin/src/example.ts"
        before = {path: "const x=1;\n"}
        old_formatted = {path: "const x = 1;\n"}
        good = {path: "const x=1;\nconst y = 2;\n"}
        good_formatted = {path: "const x = 1;\nconst y = 2;\n"}
        self.assertEqual(checks.compare_sources(before, good, old_formatted, good_formatted), [])
        bad = {path: "const x=1;\nconst y=2;\n"}
        self.assertTrue(checks.compare_sources(before, bad, old_formatted, good_formatted))

    def test_new_file_must_be_formatted(self):
        path = "scripts/example.py"
        self.assertTrue(checks.compare_sources({}, {path: "x=1\n"}, {}, {path: "x = 1\n"}))

    def test_diagnostic_ratchet_is_per_finding_and_multiplicity(self):
        key = (
            "plugin/src/example.ts",
            "eslint(complexity)",
            "method X complexity N",
            "",
        )
        self.assertEqual(checks.new_diagnostics({key: [23]}, {key: [21]}), [])
        self.assertTrue(checks.new_diagnostics({key: [23]}, {key: [24]}))
        self.assertTrue(checks.new_diagnostics({key: [23]}, {key: [23, 16]}))
        different = ("plugin/src/other.ts", *key[1:])
        self.assertTrue(checks.new_diagnostics({key: [23]}, {different: [16]}))

    def test_diagnostic_metric_preserves_symbol(self):
        root = Path("/repo")
        item = {
            "filename": "plugin/src/example.ts",
            "code": "eslint(complexity)",
            "message": "method `search` has a complexity of 21. Maximum allowed is 15.",
        }
        key, severity = checks.diagnostic_key(item, root, {})
        item["message"] = item["message"].replace("21", "19")
        new_key, new_severity = checks.diagnostic_key(item, root, {})
        self.assertEqual(key, new_key)
        self.assertEqual((severity, new_severity), (21, 19))

    def test_file_size_uses_formatted_source_and_cannot_grow_above_budget(self):
        path = "engine/example.py"
        large = "\n".join(f"value_{i} = {i}" for i in range(510)) + "\n"
        grown = large + "extra = 1\n"
        self.assertTrue(
            checks.compare_sources({path: large}, {path: grown}, {path: large}, {path: grown})
        )
        self.assertEqual(
            checks.compare_sources({path: grown}, {path: large}, {path: grown}, {path: large}),
            [],
        )

    def test_suppressions_are_comments_and_new_directives_are_rejected(self):
        source = 'label = "noqa"\nvalue = 1  # ' + "noqa: F841\n"
        self.assertEqual(checks.suppression_lines("engine/example.py", source), {1})
        marker = "const value = 1; // " + "eslint-disable-next-line\n"
        self.assertEqual(checks.suppression_lines("plugin/src/example.ts", marker), {0})
        path = "engine/example.py"
        self.assertTrue(checks.compare_sources({}, {path: source}, {}, {path: source}))

    def test_javascript_suppression_uses_lexical_comment_inventory(self):
        source = (
            'const label = "// oxlint-disable-line";\n'
            "const template = `/* prettier-ignore */`;\n"
            "const value = 1;// oxlint-disable-line no-unused-vars\n"
            "/*\n * @ts-expect-error\n */\n"
            "const typed = 1;\n"
        )
        for suffix in sorted(checks.JS_SUFFIXES):
            with self.subTest(suffix=suffix):
                self.assertEqual(
                    checks.suppression_lines("plugin/src/probe" + suffix, source),
                    {2, 4},
                )

    def test_nested_python_and_triple_slash_typescript_directives(self):
        python = "print(undefined) # explanation # " + "noqa: F821\n"
        typescript = "/// " + "@ts-ignore\nconst value: number = 'wrong';\n"
        self.assertEqual(checks.suppression_lines("engine/probe.py", python), {0})
        self.assertEqual(checks.suppression_lines("plugin/src/probe.ts", typescript), {0})

    def test_suppression_detects_changed_lexical_context(self):
        path = "plugin/src/probe.ts"
        before = "const label = `\n@ts-ignore\n`;\n"
        after = "/*\n@ts-ignore\n*/\n"
        self.assertEqual(checks.new_suppression_lines(path, before, after), {1})
        self.assertEqual(checks.new_suppression_lines(path, after, "\n" + after), set())

    def test_python_additional_directives_and_parser_failure(self):
        source = "value = 1  # " + "type: ignore\n" + "# " + "isort: skip_file\n"
        self.assertEqual(checks.suppression_lines("engine/probe.py", source), {0, 1})
        with self.assertRaises(RuntimeError):
            checks.suppression_lines("plugin/src/broken.ts", "const = ; // " + "@ts-ignore\n")

    def test_clone_pair_count_distinguishes_new_members(self):
        def match(a, b):
            return {
                "kind": "exact",
                "firstFile": {"name": a},
                "secondFile": {"name": b},
            }

        old = checks.clone_pairs({"duplicates": [match("a.ts", "b.ts")]})
        new = checks.clone_pairs({"duplicates": [match("b.ts", "a.ts"), match("a.ts", "c.ts")]})
        self.assertEqual(dict(new - old), {("exact", "a.ts", "c.ts"): 1})

    def test_all_new_source_roots_must_be_admitted(self):
        self.assertEqual(gate.paths_from_git("engine/a.py\0README.md\0"), ["engine/a.py"])
        with self.assertRaises(ValueError):
            gate.paths_from_git("new-directory/a.ts\0")

    def test_all_supported_extensions_enter_inventory(self):
        names = [f"scripts/new{suffix}" for suffix in sorted(checks.SUFFIXES)]
        self.assertEqual(gate.paths_from_git("\0".join(names)), sorted(names))
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").mkdir()
            for name in names:
                (root / name).write_text("value = 1\n", encoding="utf-8")
            self.assertEqual(sorted(checks.source_files(root)), sorted(names))
        for extension in (".cjs", ".mts", ".cts", ".pyi"):
            with self.subTest(extension=extension), self.assertRaises(ValueError):
                gate.paths_from_git("outside/new" + extension)

    def test_over_limit_source_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").mkdir()
            with (root / "scripts/large.cjs").open("wb") as stream:
                stream.truncate(checks.MAX_SOURCE_BYTES + 1)
            with self.assertRaisesRegex(ValueError, "scanner size limit"):
                checks.source_files(root)


if __name__ == "__main__":
    unittest.main()
