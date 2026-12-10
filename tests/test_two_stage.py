import importlib
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from aiohttp import web

sys.path.insert(0, str(Path(__file__).parents[3]))
from server import PromptServer

if PromptServer.instance is None:
    PromptServer.instance = SimpleNamespace(routes=web.RouteTableDef())
sys.path.insert(0, str(Path(__file__).parents[2]))
two_stage = importlib.import_module("ComfyUI-FolderBatch.nodes.two_stage")


class AppendTextTests(unittest.TestCase):
    def test_preserves_title_bom_and_appends_utf8(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "image.txt")
            path.write_bytes(b"\xef\xbb\xbf" + "商品タイトル".encode("utf-8"))
            two_stage.FB_AppendText.execute(folder, str(path), "画像タガーのタグ: blue hair")
            self.assertEqual(path.read_bytes(), b"\xef\xbb\xbf" + "商品タイトル\n画像タガーのタグ: blue hair".encode("utf-8"))

    def test_does_not_add_an_extra_line_after_existing_newline(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "image.txt")
            path.write_bytes(b"title\r\n")
            two_stage.FB_AppendText.execute(folder, str(path), "tags")
            self.assertEqual(path.read_bytes(), b"title\r\ntags")

    def test_rejects_outside_paths_and_non_text_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder, "titles")
            root.mkdir()
            for path in [Path(folder, "outside.txt"), root / "image.png"]:
                path.write_bytes(b"untouched")
                with self.assertRaises(ValueError):
                    two_stage.FB_AppendText.execute(str(root), str(path), "tags")
                self.assertEqual(path.read_bytes(), b"untouched")

    def test_missing_or_invalid_utf8_title_is_not_overwritten(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder, "image.txt")
            with self.assertRaises(FileNotFoundError):
                two_stage.FB_AppendText.execute(folder, str(path), "tags")
            path.write_bytes(b"\xff")
            with self.assertRaises(UnicodeDecodeError):
                two_stage.FB_AppendText.execute(folder, str(path), "tags")
            self.assertEqual(path.read_bytes(), b"\xff")


class ControllerTests(unittest.TestCase):
    def test_counts_items_and_releases_models_only_on_explicit_execution(self):
        with tempfile.TemporaryDirectory() as folder:
            for name in ["a", "b"]:
                Path(folder, name + ".png").write_bytes(b"")
                Path(folder, name + ".txt").write_text("title", encoding="utf-8")
            hidden = SimpleNamespace(unique_id="control", extra_pnginfo={}, prompt={
                "queue": {"class_type": "FolderBatch Sync Queue", "inputs": {
                    "common_folder": folder, "use_image": True, "use_text": True, "auto_queue": False,
                }},
            })
            with mock.patch.object(two_stage.FB_TwoStageQueue, "hidden", hidden), \
                 mock.patch.object(two_stage.comfy.model_management, "unload_all_models") as unload, \
                 mock.patch.object(two_stage.comfy.model_management, "soft_empty_cache"):
                result = two_stage.FB_TwoStageQueue.execute("queue", "first", "second")
                self.assertEqual(result.ui["folderbatch_two_stage"][0]["item_count"], 2)
                unload.assert_called_once()
                hidden.prompt["queue"]["inputs"]["auto_queue"] = True
                with self.assertRaisesRegex(ValueError, "auto_queue"):
                    two_stage.FB_TwoStageQueue.execute("queue", "first", "second")
                unload.assert_called_once()

    def test_nodes_use_v3_without_replacing_existing_nodes(self):
        package = importlib.import_module("ComfyUI-FolderBatch")
        original = importlib.import_module("ComfyUI-FolderBatch.nodes.folder_batch_nodes")
        for name, implementation in original.NODE_CLASS_MAPPINGS.items():
            self.assertIs(package.NODE_CLASS_MAPPINGS[name], implementation)
        self.assertEqual(two_stage.FB_TwoStageQueue.GET_SCHEMA().node_id, "FolderBatch Two Stage Queue")
        self.assertEqual(two_stage.FB_AppendText.GET_SCHEMA().node_id, "FolderBatch Append Text")


if __name__ == "__main__":
    unittest.main()
