# /// script
# requires-python = ">=3.10"
# dependencies = ["markdown-it-py==4.3.0"]
# ///

import pathlib
import tempfile
import unittest

from markdown_it import MarkdownIt

from check_readmes import REQUIRED_HEADINGS, readme_errors


class ReadmeTests(unittest.TestCase):
    def check(self, text: str | None) -> list[str]:
        with tempfile.TemporaryDirectory() as directory:
            readme = pathlib.Path(directory) / "README.md"
            if text is not None:
                readme.write_text(text, encoding="utf-8")
            return readme_errors(readme, MarkdownIt("commonmark"))

    def test_ordered_sections_can_have_optional_sections_between_them(self):
        self.assertEqual(self.check("\n\n## Additional notes\n\n".join(
            f"## {heading}" for heading in REQUIRED_HEADINGS
        )), [])

    def test_rejects_missing_readme(self):
        self.assertEqual(self.check(None), ["Missing README.md file"])

    def test_ignores_code_examples_and_nested_headings(self):
        expected = REQUIRED_HEADINGS[0]
        source = f"```md\n## {expected}\n```\n\n> ## {expected}\n\n### {expected}\n"
        source += "\n".join(f"## {heading}" for heading in REQUIRED_HEADINGS[1:])
        self.assertEqual(self.check(source), [f"Missing required heading: ## {expected}"])

    def test_rejects_duplicates(self):
        source = "\n".join(f"## {heading}" for heading in (*REQUIRED_HEADINGS, REQUIRED_HEADINGS[0]))
        self.assertEqual(self.check(source), [f"Repeated required heading: ## {REQUIRED_HEADINGS[0]}"])

    def test_rejects_reordered_sections(self):
        source = "\n".join(f"## {heading}" for heading in reversed(REQUIRED_HEADINGS))
        self.assertRegex(self.check(source)[0], r"^Required headings must be in this order:")


if __name__ == "__main__":
    unittest.main()
