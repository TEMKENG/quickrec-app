import importlib.util
import os
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("mkdocs_hooks", Path(__file__).resolve().parents[1] / "scripts" / "mkdocs_hooks.py")
hooks = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hooks)


class PagesLinksTest(unittest.TestCase):
    @patch.dict(os.environ, {"GITHUB_SHA": "abc123"})
    def test_root_links_point_to_source_revision_and_keep_anchors(self):
        markdown = "[guide](../agent.md#tasks) [log](../../CHANGELOG.md) [manual](USER_GUIDE.md)"
        result = hooks.on_page_markdown(markdown)
        self.assertIn("/blob/abc123/agent.md#tasks", result)
        self.assertIn("/blob/abc123/CHANGELOG.md", result)
        self.assertIn("[manual](USER_GUIDE.md)", result)


if __name__ == "__main__":
    unittest.main()
