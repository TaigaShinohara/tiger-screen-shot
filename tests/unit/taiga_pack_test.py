import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("taiga_pack", Path(__file__).resolve().parents[2] / "taiga/render_to_pack.py")
pack = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pack)


def png(width=1206, height=2622):
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", width, height) + bytes([8, 2, 0, 0, 0]) + bytes(4)


class PackTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / "repo"
        self.shots = self.root / "shots"
        self.shots.mkdir()
        self.catalog = self.repo / "public/data/projects"
        self.catalog.mkdir(parents=True)
        (self.catalog / "taiga-md3.json").write_text("{}")
        (self.catalog / "taiga-glass.json").write_text("{}")
        cli = self.repo / "cli/dist/cli.js"
        cli.parent.mkdir(parents=True)
        cli.write_text("local CLI")
        self.defaults = self.root / "defaults.json"
        self.validator = self.root / "validate.py"
        self.validator.write_text("")
        self.defaults.write_text(json.dumps({"baseLocale": "ja", "additionalLocales": ["en-US"],
                                             "defaultTemplate": "taiga-md3.json",
                                             "storePack": {"root": str(self.root / "packs"), "validator": str(self.validator)}}))
        self.addCleanup(patch.stopall)
        patch.object(pack, "REPO", self.repo).start()
        patch.object(pack, "DEFAULTS", self.defaults).start()
        self.commands = []
        self.workdirs = []
        self.failure = None
        self.render_mode = None
        self.project = None

    def fake_run(self, cmd, cwd=None, env=None, as_json=False):
        self.commands.append(cmd)
        if len(cmd) < 3 or cmd[2] not in ("fill", "render", "verify"):
            if self.failure == "validator" and cmd[0] != "node":
                raise RuntimeError("validator rejected staged pack")
            return None
        command = cmd[2]
        config = json.loads(Path(cmd[cmd.index("--config") + 1]).read_text())
        if command == self.failure:
            raise RuntimeError(f"{command} rejected")
        if command == "fill":
            self.workdirs.append(cwd)
            snapshot = Path(config["templatesDir"]) / f"{config['template']}.json"
            self.assertEqual(snapshot.read_bytes(), (self.catalog / snapshot.name).read_bytes())
            self.assertNotEqual(snapshot.parent, self.catalog)
            project = self.project or {"projectData": [{"localization": {"baseLocale": "ja", "locales": [{"code": "en-US"}]}}] * 2}
            Path(config["project"]).write_text(json.dumps(project))
            old = Path(cwd) / "z-old"
            old.mkdir()
            (old / "ja_01_Hero.png").write_bytes(b"old")
            return {"command": "fill"}
        if command == "render":
            output = Path(config["out"])
            output.mkdir()
            (output / "unlisted-old.png").write_bytes(b"old")
            dimensions = next(target[1:] for target in pack.TARGETS["apple" if config["store"] == "appstore" else "google-play"].values() if target[0] == config["formats"][0])
            files = []
            for language in config["locales"]:
                for index in range(1, 3):
                    name = f"{language}_{index:02}_Hero.png"
                    image = output / name
                    image.write_bytes(png(*dimensions))
                    files.append({"filename": name, "path": str(image), "bytes": image.stat().st_size})
            if self.render_mode == "duplicate":
                files[-1] = files[0]
            if self.render_mode == "wrong-language":
                wrong = output / "fr-FR_01_Hero.png"
                Path(files[-1]["path"]).rename(wrong)
                files[-1] = {"filename": wrong.name, "path": str(wrong)}
            return {"command": "render", "outDir": str(output), "locales": config["locales"], "files": files}
        self.assertEqual(cmd[cmd.index("--formats") + 1], config["formats"][0])
        self.assertEqual(cmd[cmd.index("--store") + 1], config["store"])
        self.assertEqual(len(list(Path(cmd[3]).glob("*.png"))), 4)
        return {"ok": True, "summary": {"files": 4}}

    def invoke(self, *extra):
        args = ["--app-slug", "example", "--version", "1.0", "--shots", str(self.shots),
                "--editor-url", "http://127.0.0.1:9002", *extra]
        with patch.object(pack, "run", self.fake_run):
            return pack.main(args)

    def output(self, version="1.0", store="apple", device="iphone"):
        return self.root / "packs/example" / version / "02_images/screenshots" / store / device

    def test_default_and_glass_use_only_manifest_files_and_allow_repeat_and_next_version(self):
        self.assertEqual(self.invoke(), 0)
        output = self.output()
        self.assertEqual(len(list(output.glob("*.png"))), 4)
        self.assertFalse((output / "unlisted-old.png").exists())
        (output / "stale.png").write_bytes(b"old")
        self.assertEqual(self.invoke("--template", "taiga-glass.json"), 0)
        self.assertFalse((output / "stale.png").exists())
        self.assertEqual(self.invoke("--version", "2.0"), 0)
        self.assertEqual(len(set(self.workdirs)), 3)
        self.assertTrue(self.output(version="2.0").is_dir())
        self.assertTrue(all(cmd[0] != "npx" for cmd in self.commands))
        receipt = json.loads((output / "osg.manifest.json").read_text())
        self.assertEqual(receipt["template"], "taiga-glass")
        self.assertEqual(receipt["locales"], ["ja", "en-US"])

    def test_store_and_device_select_generation_and_verification(self):
        self.assertEqual(self.invoke("--store", "google-play", "--device", "tablet-10"), 0)
        receipt = json.loads((self.output(store="google-play", device="tablet-10") / "osg.manifest.json").read_text())
        self.assertEqual((receipt["width"], receipt["height"]), (1440, 2560))
        self.assertEqual(receipt["format"], "tablet-10")
        with self.assertRaises(SystemExit):
            self.invoke("--device", "mystery")
        with self.assertRaises(SystemExit):
            self.invoke("--store", "google-play", "--device", "iphone")

    def test_render_verify_and_validator_failures_preserve_existing_output(self):
        self.invoke()
        original = {file.name: file.read_bytes() for file in self.output().iterdir()}
        for failure in ("render", "verify", "validator"):
            self.failure = failure
            with self.assertRaises(RuntimeError):
                self.invoke(*(["--validate"] if failure == "validator" else []))
            self.assertEqual({file.name: file.read_bytes() for file in self.output().iterdir()}, original)

    def test_duplicate_names_and_wrong_languages_never_replace_existing_output(self):
        self.invoke()
        original = (self.output() / "osg.manifest.json").read_bytes()
        for mode in ("duplicate", "wrong-language"):
            self.render_mode = mode
            with self.assertRaises(RuntimeError):
                self.invoke()
            self.assertEqual((self.output() / "osg.manifest.json").read_bytes(), original)

    def test_missing_validator_fails_before_render(self):
        self.validator.unlink()
        with self.assertRaises(SystemExit):
            self.invoke("--validate")
        self.assertEqual(self.commands, [])

    def test_lock_rejects_another_run_and_releases_after_failure(self):
        destination = self.root / "packs/example/1.0"
        with pack.pack_lock(destination):
            with self.assertRaises(RuntimeError):
                with pack.pack_lock(destination):
                    pass
        with self.assertRaises(RuntimeError):
            with pack.pack_lock(destination):
                raise RuntimeError("interrupted run")
        with pack.pack_lock(destination):
            pass

    def test_failed_directory_exchange_restores_previous_output(self):
        staged = self.root / "staged"
        output = self.root / "existing"
        staged.mkdir()
        output.mkdir()
        (output / "old.png").write_bytes(b"old")
        original_rename = Path.rename

        def failing_rename(source, destination):
            if source == staged:
                raise OSError("rename rejected")
            return original_rename(source, destination)

        with patch.object(Path, "rename", failing_rename), self.assertRaises(OSError):
            pack.replace_directory(staged, output)
        self.assertEqual((output / "old.png").read_bytes(), b"old")

    def pack_dir(self, version="1.0"):
        return self.root / "packs/example" / version

    def manifest(self, version="1.0"):
        return json.loads((self.pack_dir(version) / "07_submission/image-manifest.json").read_text())

    def test_apple_iphone_is_listed_in_the_medium_folder_and_the_device_folder_is_kept(self):
        self.assertEqual(self.invoke(), 0)
        pack_dir = self.pack_dir()
        self.assertEqual(len(list(self.output().glob("*.png"))), 4)
        self.assertTrue((self.output() / "osg.manifest.json").is_file())
        images = self.manifest()["images"]
        self.assertEqual([(image["locale"], image["order"]) for image in images],
                         [("ja", 1), ("ja", 2), ("en-US", 1), ("en-US", 2)])
        for image in images:
            self.assertEqual(Path(image["file"]).parts[:5], ("02_images", "screenshots", "apple", "iphone-medium", image["locale"]))
            data = (pack_dir / image["file"]).read_bytes()
            self.assertEqual((image["width"], image["height"], image["bytes"]), (1206, 2622, len(data)))
            self.assertEqual(image["sha256"], __import__("hashlib").sha256(data).hexdigest())
        self.assertFalse((pack_dir / "02_images/screenshots/apple/iphone-medium/osg.manifest.json").exists())

    def test_manifest_keeps_other_entries_and_replaces_only_this_slot_and_these_languages(self):
        manifest = self.pack_dir() / "07_submission/image-manifest.json"
        manifest.parent.mkdir(parents=True)
        other = {"file": "02_images/screenshots/apple/ipad/ja/shot-01.png", "locale": "ja", "order": 1}
        stale = {"file": "02_images/screenshots/apple/iphone-medium/ja/ja_09_Old.png", "locale": "ja", "order": 9}
        manifest.write_text(json.dumps({"images": [other, stale], "count": 2, "note": "kept"}))
        imported = self.pack_dir() / "02_images/screenshots/apple/iphone-medium/fr-FR"
        imported.mkdir(parents=True)
        (imported / "shot-01.png").write_bytes(b"imported")
        self.assertEqual(self.invoke(), 0)
        written = self.manifest()
        self.assertEqual(written["note"], "kept")
        self.assertEqual(written["count"], 5)
        self.assertIn(other, written["images"])
        self.assertNotIn(stale, written["images"])
        self.assertEqual((imported / "shot-01.png").read_bytes(), b"imported")
        self.assertEqual(len(list(manifest.parent.glob("image-manifest.json.*.bak"))), 1)
        self.assertEqual(self.invoke(), 0)
        self.assertEqual(self.manifest()["count"], 5)

    def test_google_play_uses_its_language_codes_and_keeps_other_languages_in_the_same_folder(self):
        folder = self.pack_dir() / "02_images/screenshots/google-play/tablet-10/fr-FR"
        folder.mkdir(parents=True)
        (folder / "shot-01.png").write_bytes(b"imported")
        self.assertEqual(self.invoke("--store", "google-play", "--device", "tablet-10"), 0)
        images = self.manifest()["images"]
        self.assertEqual({image["locale"] for image in images}, {"ja-JP", "en-US"})
        self.assertTrue(all(image["file"].startswith("02_images/screenshots/google-play/tablet-10/") for image in images))
        self.assertTrue((self.pack_dir() / images[0]["file"]).is_file())
        self.assertEqual((folder / "shot-01.png").read_bytes(), b"imported")
        device = self.output(store="google-play", device="tablet-10")
        self.assertTrue((device / "osg.manifest.json").is_file())
        self.assertEqual(len(list(device.glob("*.png"))), 4)

    def test_a_language_without_a_google_play_code_stops_before_rendering(self):
        with self.assertRaises(SystemExit):
            self.invoke("--store", "google-play", "--locales", "ja,fr-FR")
        self.assertEqual(self.commands, [])

    def test_an_unreadable_manifest_stops_the_run_with_the_pack_untouched(self):
        manifest = self.pack_dir() / "07_submission/image-manifest.json"
        manifest.parent.mkdir(parents=True)
        for text in ("{", json.dumps({"images": "x"}), json.dumps([])):
            manifest.write_text(text)
            with self.assertRaises(RuntimeError):
                self.invoke()
            self.assertEqual(manifest.read_text(), text)
            self.assertFalse(self.output().exists())
            self.assertFalse((self.pack_dir() / "02_images/screenshots/apple/iphone-medium").exists())

    def test_screenshot_numbers_come_from_the_file_name_and_must_be_one_to_ten_and_unique(self):
        self.assertEqual(pack.image_order("ja_03_Hero_iPhone_1206x2622.png", "ja"), 3)
        for name in ("ja_Hero.png", "ja_00_Hero.png", "ja_11_Hero.png", "en-US_01_Hero.png", "ja_01.png"):
            with self.assertRaises(RuntimeError):
                pack.image_order(name, "ja")
        entry = {"file": "ja_01_Hero.png", "locale": "ja", "bytes": 1, "sha256": "a" * 64}
        twin = {**entry, "file": "ja_01_Other.png"}
        with self.assertRaises(RuntimeError):
            pack.slot_copies([(Path("a"), entry), (Path("b"), twin)], Path("02_images/x"), {"ja": "ja"}, 1, 2)


    def project_with_text(self):
        localization = {"baseLocale": "ja", "locales": [{"code": "en-US"}]}
        first = {"localization": localization, "elements": [
            {"id": "h1", "type": "text", "content": "こんにちは", "fontFamily": "Noto Sans JP"},
            {"id": "h2", "type": "text", "content": "ふたつ目", "fontFamily": "Noto Sans JP"},
            {"id": "badge", "type": "text", "content": "新", "fontFamily": "Noto Sans JP"},
            {"id": "shape", "type": "shape"}],
            "localized": {"en-US": {"h1": {"content": "Hello", "fontFamily": "Inter"}, "badge": {"hidden": True}}}}
        second = {"localization": localization, "elements": [
            {"id": "t", "type": "text", "content": "最後", "fontFamily": "Noto Sans JP"}]}
        return {"projectData": [first, second]}

    def test_each_manifest_entry_carries_the_text_and_font_of_its_board_in_its_language(self):
        self.project = self.project_with_text()
        self.assertEqual(self.invoke(), 0)
        entries = {(image["locale"], image["order"]): image["osg"] for image in self.manifest()["images"]}
        self.assertEqual(entries["ja", 1], {"board": 1, "baseLocale": "ja", "language": "ja", "texts": [
            {"id": "h1", "text": "こんにちは", "fontFamily": "Noto Sans JP"},
            {"id": "h2", "text": "ふたつ目", "fontFamily": "Noto Sans JP"},
            {"id": "badge", "text": "新", "fontFamily": "Noto Sans JP"}]})
        self.assertEqual(entries["en-US", 1]["texts"], [
            {"id": "h1", "text": "Hello", "fontFamily": "Inter", "inherited": False},
            {"id": "h2", "text": "ふたつ目", "fontFamily": "Noto Sans JP", "inherited": True}])
        self.assertEqual(entries["en-US", 2]["texts"], [
            {"id": "t", "text": "最後", "fontFamily": "Noto Sans JP", "inherited": True}])
        self.assertEqual(entries["ja", 2]["board"], 2)

    def test_a_board_without_text_has_an_empty_list_and_google_play_keeps_the_editor_language(self):
        self.assertEqual(self.invoke("--store", "google-play", "--device", "phone"), 0)
        for image in self.manifest()["images"]:
            self.assertEqual(image["osg"]["texts"], [])
            self.assertEqual(image["osg"]["language"], {"ja-JP": "ja", "en-US": "en-US"}[image["locale"]])

    def test_a_screenshot_number_beyond_the_boards_stops_the_run(self):
        entry = {"file": "ja_03_Hero.png", "locale": "ja", "bytes": 1, "sha256": "a" * 64}
        with self.assertRaises(RuntimeError):
            pack.slot_copies([(Path("a"), entry)], Path("02_images/x"), {"ja": "ja"}, 1, 2, [{}, {}], "ja")
        self.assertEqual(pack.board_texts({"elements": ["x", {"type": "text", "id": "a", "content": "b"}]}, "ja", "ja"),
                         [{"id": "a", "text": "b", "fontFamily": ""}])


if __name__ == "__main__":
    unittest.main()
