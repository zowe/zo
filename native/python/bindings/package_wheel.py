#!/usr/bin/env python3
"""Build a z/OS ABI3 wheel or create an opt-in none-any copy."""

import argparse
from email.parser import BytesParser
import hashlib
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import sysconfig
import tempfile
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from package_metadata import PYTHON_MIN_VERSION, PYTHON_VERSION, PYTHON_TAG, validate_build_python

MODULES = ("zusf_py", "zds_py", "zjb_py", "zkr_py")


def prepare_build(abi):
    """Prepare an isolated build venv and invoke the normal Makefile wheel target."""
    bindings = Path(__file__).resolve().parent
    root = bindings.parents[2]
    print(f"Wheel build runtime: {sysconfig.get_python_version()} (ABI3 baseline: {PYTHON_VERSION})", flush=True)
    venv = root / "build-venv"
    subprocess.run([str(Path(sys.executable).resolve()), "-m", "venv", str(venv)], check=True)
    python = str(venv / "bin/python")
    requirements = root / "requirements-utf8.txt"
    with requirements.open("wb") as output:
        subprocess.run(["iconv", "-f", "IBM-1047", "-t", "UTF-8",
                        str(bindings / "requirements-build.txt")], stdout=output, check=True)
    subprocess.run(["chtag", "-t", "-c", "UTF-8", str(requirements)], check=True)
    subprocess.run([python, "-m", "pip", "install", "--quiet", "-r", str(requirements)],
                   stdin=subprocess.DEVNULL, check=True)
    command = ["make", "wheel", "PYTHON=" + python]
    if abi:
        command.append(f"WHEEL_ARGS=--abi={abi}")
    subprocess.run(command, cwd=bindings, stdin=subprocess.DEVNULL, check=True)


def wheel_platforms(override=None):
    if override is None:
        platform = sysconfig.get_platform().replace("-", "_").replace(".", "_")
        override = ".".join(sorted({platform, "zos"}))
    if not re.fullmatch(r"[a-z0-9_]+(?:\.[a-z0-9_]+)*", override):
        raise ValueError("Wheel platforms must be dot-separated normalized platform tags")
    return override


def assemble_wheel(base, release):
    from wheel.wheelfile import WheelFile

    platforms, outdir = wheel_platforms(release.platform), release.outdir
    if base.name.split("-")[-3:-1] != [PYTHON_TAG, "abi3"]:
        raise RuntimeError("The base wheel must match the configured ABI3 baseline")
    distribution, version = base.name.split("-")[:2]
    filename = f"{distribution}-{version}-{PYTHON_TAG}-abi3-{platforms}.whl"
    outdir.mkdir(parents=True, exist_ok=True)
    wheel = base.parent.parent / filename
    with zipfile.ZipFile(base) as source, WheelFile(wheel, "w") as target:
        info = f"{distribution}-{version}.dist-info"
        for name in source.namelist():
            if name in {f"{module}.py" for module in MODULES} or name == f"{info}/METADATA":
                target.writestr(name, source.read(name))
        loader = subprocess.check_output(["iconv", "-f", "IBM-1047", "-t", "UTF-8",
                                          "_zbind_loader.py"]).decode("utf-8")
        library = sysconfig.get_config_var("LDLIBRARY")
        if not library or library in (".", "..") or Path(library).name != library:
            raise RuntimeError("Cannot record the linking interpreter's Python DLL name")
        build_metadata = {"PYTHON_DLL": library, "PYTHON_MIN_VERSION": PYTHON_MIN_VERSION}
        for name, value in build_metadata.items():
            placeholder = f"{name} = None"
            if loader.count(placeholder) != 1:
                raise RuntimeError(f"Expected one {name} placeholder in the wheel loader")
            loader = loader.replace(placeholder, f"{name} = {value!r}", 1)
        target.writestr("_zbind_loader.py", loader.encode("utf-8"))
        for module in MODULES:
            target.writestr(f"_{module}.py",
                            b"from _zbind_loader import load_extension\nload_extension(__name__)\n")
            name = f"_{module}.abi3.so"
            entry = zipfile.ZipInfo(f"_zbind_native/{name}")
            entry.external_attr = (stat.S_IFREG | 0o755) << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            target.writestr(entry, source.read(name))
        license_text = subprocess.check_output(["iconv", "-f", "IBM-1047", "-t", "UTF-8",
                                                str(release.license_file)])
        target.writestr(f"{info}/LICENSE", license_text)
        metadata = "Wheel-Version: 1.0\nGenerator: zo ABI3 builder\nRoot-Is-Purelib: false\n"
        for platform in platforms.split("."):
            metadata += f"Tag: {PYTHON_TAG}-abi3-{platform}\n"
        target.writestr(f"{info}/WHEEL", metadata.encode("utf-8"))
    subprocess.run(["chtag", "-b", str(wheel)], check=True)
    destination = outdir / filename
    wheel.replace(destination)
    return destination


def create_none_any_wheel(source, outdir):
    """Retag an ABI3 wheel for package indexes restricted to z/OS consumers."""
    from wheel.cli.tags import tags
    from wheel.wheelfile import WheelFile

    source = source.resolve(strict=True)
    with WheelFile(source) as archive:
        platforms = archive.parsed_filename.group("plat").split(".")
        if (archive.parsed_filename.group("abi") != "abi3"
                or not archive.parsed_filename.group("pyver").startswith("cp3")
                or not all(platform == "zos" or platform.startswith("os390_") for platform in platforms)):
            raise ValueError("Expected a CPython z/OS ABI3 wheel")
        metadata = BytesParser().parsebytes(archive.read(f"{archive.dist_info_path}/METADATA"))
        if not metadata.get("Requires-Python"):
            raise ValueError("The input wheel must declare Requires-Python to preserve its minimum version")

    outdir = outdir.resolve()
    outdir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".retag-", dir=outdir) as work:
        staged = Path(work) / source.name
        shutil.copyfile(source, staged)
        filename = tags(str(staged), python_tags="py3", abi_tags="none", platform_tags="any")
        retagged = Path(work) / filename
        if sys.platform in ("zos", "os390"):
            subprocess.run(["chtag", "-b", str(retagged)], check=True)
        digest = hashlib.sha256(retagged.read_bytes()).hexdigest()
        checksum = retagged.with_name(filename + ".sha256")
        checksum.write_text(f"{digest}  {filename}\n", encoding="utf-8")
        destination = outdir / filename
        retagged.replace(destination)
        checksum.replace(outdir / checksum.name)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--prepare-build", action="store_true",
                       help="Set up an isolated build environment and run make wheel")
    modes.add_argument("--none-any", type=Path,
                       help="Retag an existing z/OS ABI3 wheel")
    parser.add_argument("--abi", choices=("abi3", "none"), help="Build only the selected ABI (default: both)")
    parser.add_argument("--outdir", type=Path,
                        help="Output directory (default: dist)")
    parser.add_argument("--license-file", type=Path, default=Path(__file__).resolve().parents[3] / "LICENSE")
    parser.add_argument("--platform",
                        help="Override the build-platform and zos tags; separate multiple tags with dots")
    args = parser.parse_args()
    if (sys.platform not in ("zos", "os390") or sys.implementation.name != "cpython"
            or sys.version_info.major != 3 or sysconfig.get_config_var("Py_GIL_DISABLED")):
        parser.error("Use GIL-enabled IBM z/OS Python 3")
    if args.none_any:
        try:
            wheel = create_none_any_wheel(args.none_any, args.outdir or Path("dist"))
        except (OSError, ValueError) as error:
            parser.error(str(error))
        print(f"Created z/OS-only none-any wheel: {wheel}")
        print(f"Checksum: {wheel}.sha256")
        return
    try:
        validate_build_python(sysconfig.get_python_version())
    except RuntimeError as error:
        parser.error(str(error))
    if args.prepare_build:
        prepare_build(args.abi)
        return
    if not args.license_file.is_file():
        parser.error("License file is missing; use --license-file for a deployment without the repo root")
    bindings = Path(__file__).resolve().parent
    os.chdir(bindings)
    outdir = (args.outdir or Path("dist")).resolve()
    args.license_file = args.license_file.resolve()
    env = os.environ.copy()
    env["ZBIND_ABI3"] = "1"
    env.pop("ZBIND_MODULES", None)
    with tempfile.TemporaryDirectory(prefix="wheel-", dir=bindings) as work:
        work = Path(work)
        env["ZBIND_BUILD_BASE"] = str(work / "build")
        subprocess.run([sys.executable, "-m", "build", "--wheel", "--no-isolation",
                        "--outdir", str(work / "dist")], cwd=bindings, env=env, check=True)
        base = next((work / "dist").glob("*.whl"))
        args.outdir = work / "abi3" if args.abi == "none" else outdir
        wheel = assemble_wheel(base, args)
        if args.abi != "none":
            print(f"Created {wheel}")
        if args.abi != "abi3":
            print(f"Created {create_none_any_wheel(wheel, outdir)}")


if __name__ == "__main__":
    main()
