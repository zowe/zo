"""Test ABI3 build validation and wheel packaging without z/OS."""

from contextlib import ExitStack, redirect_stderr
from email.parser import BytesParser
import hashlib
import importlib.util
import io
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import zipfile

spec = importlib.util.spec_from_file_location(
    "package_wheel", Path(__file__).resolve().parents[1] / "package_wheel.py"
)
package_wheel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package_wheel)
from package_metadata import PYTHON_MIN_VERSION, PYTHON_VERSION, PYTHON_TAG


class BuildPythonTests(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(sys, "argv", ["package_wheel.py", "--prepare-build"]))
        stack.enter_context(patch.object(sys, "platform", "zos"))
        stack.enter_context(patch.object(package_wheel.sysconfig, "get_config_var", return_value=None))
        self.build = stack.enter_context(patch.object(package_wheel, "prepare_build"))

    def test_accepts_baseline_and_newer_build_python(self):
        major, minor = PYTHON_MIN_VERSION
        for version in (PYTHON_VERSION, f"{major}.{minor + 1}"):
            with self.subTest(version=version), \
                    patch.object(package_wheel.sysconfig, "get_python_version", return_value=version):
                self.build.reset_mock()
                package_wheel.main()
                self.build.assert_called_once_with(None)

    def test_passes_the_selected_abi_to_prepare_build(self):
        with patch.object(package_wheel.sysconfig, "get_python_version", return_value=PYTHON_VERSION):
            for abi in ("abi3", "none"):
                self.build.reset_mock()
                with patch.object(sys, "argv", ["package_wheel.py", "--prepare-build", "--abi", abi]):
                    package_wheel.main()
                self.build.assert_called_once_with(abi)

    def test_rejects_build_python_outside_the_abi3_range(self):
        major, minor = PYTHON_MIN_VERSION
        for version in (f"{major}.{minor - 1}", f"{major + 1}.0"):
            with self.subTest(version=version), \
                    patch.object(package_wheel.sysconfig, "get_python_version", return_value=version), \
                    redirect_stderr(io.StringIO()) as stderr:
                with self.assertRaises(SystemExit) as error:
                    package_wheel.main()
                self.assertEqual(error.exception.code, 2)
                self.assertIn("Expected build Python", stderr.getvalue())
                self.build.assert_not_called()


class WheelAssemblyTests(unittest.TestCase):
    def test_single_native_copy_and_expanded_platform_metadata(self):
        major, minor = PYTHON_MIN_VERSION
        for version in (f"{major}.{minor}", f"{major}.{minor + 2}", f"{major}.{minor + 3}"):
            with self.subTest(version=version), tempfile.TemporaryDirectory() as directory:
                self.check_wheel_assembly(Path(directory), version)

    def check_wheel_assembly(self, root, version):
        (root / "dist").mkdir()
        base = root / f"dist/zo-1.0.2-{PYTHON_TAG}-abi3-os390_29_00_3932.whl"
        with zipfile.ZipFile(base, "w") as archive:
            for module in package_wheel.MODULES:
                archive.writestr(f"{module}.py", "# proxy\n")
                archive.writestr(f"_{module}.abi3.so", module.encode())
            archive.writestr("zo-1.0.2.dist-info/METADATA",
                             f"Name: zo\nVersion: 1.0.2\nRequires-Python: >={PYTHON_VERSION}\n")
        options = SimpleNamespace(platform=None, outdir=root / "out", license_file=root / "LICENSE")
        loader = Path(package_wheel.__file__).with_name("_zbind_loader.py").read_bytes()
        with patch.object(package_wheel.sysconfig, "get_platform", return_value="os390-29.00-3932"), \
                patch.object(package_wheel.sysconfig, "get_config_var", return_value=f"libpython{version}.so"), \
                patch.object(package_wheel.subprocess, "check_output", side_effect=[loader, b"EPL-2.0"]), \
                patch.object(package_wheel.subprocess, "run"):
            wheel = package_wheel.assemble_wheel(base, options)
        self.assertEqual(wheel.name, f"zo-1.0.2-{PYTHON_TAG}-abi3-os390_29_00_3932.zos.whl")
        with zipfile.ZipFile(wheel) as archive:
            native = [name for name in archive.namelist() if name.endswith(".so")]
            self.assertEqual(len(native), 4)
            for module in package_wheel.MODULES:
                name = f"_zbind_native/_{module}.abi3.so"
                self.assertEqual(archive.read(name), module.encode())
                self.assertTrue(archive.getinfo(name).external_attr >> 16 & 0o111)
            metadata = archive.read("zo-1.0.2.dist-info/WHEEL").decode()
            self.assertIn(f"Tag: {PYTHON_TAG}-abi3-os390_29_00_3932\n", metadata)
            self.assertIn(f"Tag: {PYTHON_TAG}-abi3-zos\n", metadata)
            loader = archive.read("_zbind_loader.py").decode()
            self.assertIn(f"PYTHON_DLL = 'libpython{version}.so'", loader)
            self.assertIn(f"PYTHON_MIN_VERSION = {PYTHON_MIN_VERSION!r}", loader)
            self.assertIn(f"Requires-Python: >={PYTHON_VERSION}\n", archive.read("zo-1.0.2.dist-info/METADATA").decode())

    def test_cannot_relabel_a_wheel_with_a_different_abi3_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            major, minor = PYTHON_MIN_VERSION
            base = root / f"zo-1.0.2-cp{major}{minor + 1}-abi3-zos.whl"
            options = SimpleNamespace(platform="zos", outdir=root / "out")
            with self.assertRaisesRegex(RuntimeError, "must match the configured ABI3 baseline"):
                package_wheel.assemble_wheel(base, options)
            self.assertFalse(options.outdir.exists())

    def test_invalid_platform_override_is_rejected(self):
        for platform in ("zos/../any", "zos-whatever", "zos..any"):
            with self.subTest(platform=platform), self.assertRaises(ValueError):
                package_wheel.wheel_platforms(platform)


class NoneAnyWheelTests(unittest.TestCase):
    def create_wheel(self, root, tag, requires_python=True):
        from wheel.wheelfile import WheelFile

        source = root / f"zo-1.0.2-{tag}.whl"
        python, abi, platforms = tag.split("-")
        info = "zo-1.0.2.dist-info"
        with WheelFile(source, "w") as archive:
            native = zipfile.ZipInfo("_zbind_native/_zds_py.abi3.so")
            native.external_attr = 0o100755 << 16
            archive.writestr(native, b"\x00native payload\xff")
            archive.writestr("zds_py.py", b"# proxy\n")
            metadata = "Name: zo\nVersion: 1.0.2\n"
            if requires_python:
                metadata += f"Requires-Python: >={PYTHON_VERSION}\n"
            archive.writestr(f"{info}/METADATA", metadata.encode())
            tags = "".join(f"Tag: {python}-{abi}-{platform}\n" for platform in platforms.split("."))
            archive.writestr(f"{info}/WHEEL", ("Wheel-Version: 1.0\nRoot-Is-Purelib: false\n" + tags).encode())
        return source

    def test_copy_preserves_original_payload_permissions_and_python_requirement(self):
        from wheel.wheelfile import WheelFile

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            source = self.create_wheel(root, f"{PYTHON_TAG}-abi3-os390_29_00_3932.zos")
            original = source.read_bytes()
            result = package_wheel.create_none_any_wheel(source, root)
            self.assertEqual(result, root / "zo-1.0.2-py3-none-any.whl")
            self.assertEqual(source.read_bytes(), original)
            with zipfile.ZipFile(source) as before, WheelFile(result) as after:
                for entry in before.infolist():
                    if entry.filename.endswith(("/WHEEL", "/RECORD")):
                        continue
                    self.assertEqual(after.read(entry.filename), before.read(entry.filename))
                    self.assertEqual(after.getinfo(entry.filename).external_attr, entry.external_attr)
                metadata = BytesParser().parsebytes(after.read("zo-1.0.2.dist-info/WHEEL"))
                self.assertEqual(metadata.get_all("Tag"), ["py3-none-any"])
                self.assertEqual(metadata["Root-Is-Purelib"], "false")
            digest = hashlib.sha256(result.read_bytes()).hexdigest()
            self.assertEqual(result.with_name(result.name + ".sha256").read_text(), f"{digest}  {result.name}\n")

    def test_non_zos_or_non_abi3_wheels_are_rejected(self):
        for tag in (f"{PYTHON_TAG}-abi3-linux_s390x", f"{PYTHON_TAG}-{PYTHON_TAG}-zos"):
            with self.subTest(tag=tag), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = self.create_wheel(root, tag)
                with self.assertRaisesRegex(ValueError, "z/OS ABI3 wheel"):
                    package_wheel.create_none_any_wheel(source, root / "compat")
                self.assertFalse((root / "compat").exists())

    def test_missing_minimum_python_requirement_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = self.create_wheel(root, f"{PYTHON_TAG}-abi3-zos", requires_python=False)
            with self.assertRaisesRegex(ValueError, "Requires-Python"):
                package_wheel.create_none_any_wheel(source, root / "compat")
            self.assertFalse((root / "compat").exists())


if __name__ == "__main__":
    unittest.main()
