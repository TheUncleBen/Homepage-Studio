import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]


class IconIndexTests(unittest.TestCase):
    def test_generator_writes_the_search_index_and_light_versions_without_any_comment(self):
        with tempfile.TemporaryDirectory() as directory:
            studio = Path(directory) / "studio"
            icons = Path(directory) / "icons"
            for folder in [studio / "scripts/icons", studio / "homepage/src/components/studio", icons / "webp"]:
                folder.mkdir(parents=True)
            script = studio / "scripts/icons/build-icon-index.py"
            shutil.copy(ROOT / "scripts/icons/build-icon-index.py", script)
            (icons / "metadata.json").write_text(json.dumps({
                "plain-logo": {"aliases": ["Plain"], "categories": ["Home-Lab"]},
                "dark-logo": {"colors": {"light": "dark-logo-light"}},
                "no-file": {"colors": {"light": "no-file-light"}},
                "../escape": {},
            }))
            (icons / "webp/dark-logo-light.webp").write_bytes(b"")
            subprocess.run([sys.executable, "-I", str(script), str(icons)], check=True, capture_output=True)
            index = json.loads((studio / "homepage/public/studio-icons/index.json").read_text())
            self.assertRegex(index["commit"], r"^[a-f0-9]{40}$")
            self.assertEqual(index["icons"], [["dark-logo", "dark logo"], ["no-file", "no file"], ["plain-logo", "plain logo plain home lab"]])
            self.assertEqual(
                (studio / "homepage/src/components/studio/icon-variants.mjs").read_text(),
                'export const LIGHT_VARIANTS = Object.freeze({"dark-logo":"dark-logo-light"});\n',
            )


if __name__ == "__main__":
    unittest.main()
