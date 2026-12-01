#!/usr/bin/env bash
#
# SPDX-License-Identifier: EPL-2.0
# Copyright Contributors to the Zowe Project.

set -euo pipefail

wheel_unit_venv="$RUNNER_TEMP/zo-wheel-unit"
python3 -m venv "$wheel_unit_venv"
"$wheel_unit_venv/bin/python" -m pip install -r native/python/bindings/requirements-build.txt
"$wheel_unit_venv/bin/python" -m unittest discover -s native/python/bindings/test -p test_package_wheel.py
"$wheel_unit_venv/bin/python" -m unittest discover -s native/python/bindings/test -p test_zbind_loader.py

if ! npm run -s z:has:swig; then
    npm run z:python:swig:install
fi

npm run z:python:build
echo "python-tests-started=true" >> "$GITHUB_OUTPUT"
npm run z:python:test
npm run z:python:wheel
echo "wheel-built=true" >> "$GITHUB_OUTPUT"
