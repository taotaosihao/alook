import tempfile
import unittest
from pathlib import Path

from android_overlay import clear_overlay, copy_overlay


class AndroidOverlayTest(unittest.TestCase):
    def test_mapping_and_test_separation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, app = root / "overlay", root / "app"
            files = {
                "PersonalSettings.kt": "src/main/java/ai/alook/android/PersonalSettings.kt",
                "screen/ScreenBall.kt": "src/main/java/ai/alook/android/screen/ScreenBall.kt",
                "control/ScreenModel.kt": "src/main/java/ai/alook/android/control/ScreenModel.kt",
                "shizuku/Display.kt": "src/main/java/ai/alook/android/shizuku/Display.kt",
                "rules/Rules.kt": "src/main/java/ai/alook/android/rules/Rules.kt",
                "linux/Linux.kt": "src/main/java/ai/alook/android/linux/Linux.kt",
                "tests/ScreenModelTest.kt": "src/test/java/ai/alook/android/ScreenModelTest.kt",
                "aidl/ai/alook/android/Display.aidl": "src/main/aidl/ai/alook/android/Display.aidl",
                "assets/app-guides/NOTICE.txt": "src/main/assets/app-guides/NOTICE.txt",
                "jniLibs/arm64-v8a/libtawcroot.so": "src/main/jniLibs/arm64-v8a/libtawcroot.so",
            }
            for name in [*files, "README.md", "unknown/Danger.kt", "tests/ignored.txt", "jniLibs/x86/lib.so"]:
                path = source / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(name)
            actual = copy_overlay(source, app)
            self.assertEqual(set(actual), set(files.values()))
            for name, target in files.items():
                self.assertEqual((app / target).read_text(), name)

    def test_removes_previous_overlay_only(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, app = root / "overlay", root / "app"
            source.mkdir()
            (source / "Old.kt").write_text("old")
            copy_overlay(source, app)
            upstream = app / "src/main/java/ai/alook/android/MainActivity.kt"
            upstream.write_text("upstream")
            clear_overlay(app)
            self.assertFalse((app / "src/main/java/ai/alook/android/Old.kt").exists())
            self.assertEqual(upstream.read_text(), "upstream")
            clear_overlay(app)

    def test_invalid_receipt_cannot_remove_outside_files(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            app = root / "app"
            app.mkdir()
            outside = root / "outside"
            outside.write_text("keep")
            (app / ".alook-private-overlay.json").write_text('["../outside"]')
            with self.assertRaises(ValueError):
                clear_overlay(app)
            self.assertEqual(outside.read_text(), "keep")

    def test_rejects_source_symlink_before_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "overlay"
            source.mkdir()
            (root / "outside.kt").write_text("outside")
            (source / "Bad.kt").symlink_to(root / "outside.kt")
            with self.assertRaises(ValueError):
                copy_overlay(source, root / "app")
            self.assertFalse((root / "app").exists())

    def test_rejects_destination_symlink(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source, app = root / "overlay", root / "app"
            source.mkdir()
            app.mkdir()
            outside = root / "outside"
            outside.mkdir()
            (source / "Good.kt").write_text("inside")
            (app / "src").symlink_to(outside, target_is_directory=True)
            with self.assertRaises(ValueError):
                copy_overlay(source, app)
            self.assertEqual(list(outside.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
