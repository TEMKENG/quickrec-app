"""Resolve repository-root Markdown links to the exact source revision."""
import os
import re
import subprocess


def on_page_markdown(markdown, **kwargs):
    revision = os.environ.get("GITHUB_SHA")
    if not revision:
        revision = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    root = f"https://github.com/TEMKENG/quickrec-app/blob/{revision}/"
    return re.sub(r"\]\((?:\.\./)+(AGENTS\.md|agent\.md|CHANGELOG\.md)(#[^)]*)?\)",
                  lambda match: "](" + root + match.group(1) + (match.group(2) or "") + ")", markdown)
