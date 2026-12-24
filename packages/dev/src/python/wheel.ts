/**
 * This program and the accompanying materials are made available under the terms of the
 * Eclipse Public License v2.0 which accompanies this distribution, and is available at
 * https://www.eclipse.org/legal/epl-v20.html
 *
 * SPDX-License-Identifier: EPL-2.0
 *
 * Copyright Contributors to the Zowe Project.
 *
 */

import * as childProcess from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DIST_DIR, REPO_ROOT } from "../paths";
import type { Remote } from "../remote/Remote";
import { uploadFile } from "../remote/transfer";
import { quote } from "../shell";

const pythonWheelDownloadSource = `import base64, hashlib, json, pathlib, sys
wheels = []
for wheel in sorted(pathlib.Path(sys.argv[1]).glob('zo-*.whl')):
    data = wheel.read_bytes()
    wheels.append({'name':wheel.name, 'sha256':hashlib.sha256(data).hexdigest(), 'data':base64.b64encode(data).decode()})
print(json.dumps(wheels))
`;

export function wheelPython(pythonRoot: string): string {
    const pythonPath = `${pythonRoot.replace(/\/$/, "")}/bin/python`;
    if (!pythonPath.startsWith("/") && !pythonPath.startsWith("~/")) {
        throw new Error("The Python installation root must be an absolute USS path or start with ~/");
    }
    return pythonPath.startsWith("~/") ? `"$HOME"${quote(pythonPath.slice(1))}` : quote(pythonPath);
}

async function downloadPythonWheels(
    run: (command: string) => Promise<string>,
    python: string,
    { remoteDir, count }: { remoteDir: string; count: number },
) {
    const output = await run(`${python} -c ${quote(pythonWheelDownloadSource)} ${quote(remoteDir)}`);
    const wheels = JSON.parse(output.trimEnd().split("\n").at(-1)?.trim() ?? "") as Array<{
        name: string;
        sha256: string;
        data: string;
    }>;
    if (wheels.length !== count) {
        throw new Error(`Expected ${count} built Python wheel(s), found ${wheels.length}`);
    }
    fs.mkdirSync(DIST_DIR, { recursive: true });
    for (const wheel of wheels) {
        if (path.basename(wheel.name) !== wheel.name || !wheel.name.endsWith(".whl")) {
            throw new Error("Invalid wheel filename");
        }
        const bytes = Buffer.from(wheel.data, "base64");
        if (crypto.createHash("sha256").update(bytes).digest("hex") !== wheel.sha256) {
            throw new Error("Wheel checksum mismatch");
        }
        const file = path.join(DIST_DIR, wheel.name);
        const temporary = `${file}.${crypto.randomUUID()}.tmp`;
        try {
            fs.writeFileSync(temporary, bytes);
            fs.renameSync(temporary, file);
        } finally {
            fs.rmSync(temporary, { force: true });
        }
        fs.writeFileSync(`${file}.sha256`, `${wheel.sha256}  ${wheel.name}\n`);
        console.log(`Downloaded dist/${wheel.name}\nSHA-256: ${wheel.sha256}`);
    }
}

function wheelDeployDir(deployDir: string) {
    return (deployDir || ".").replace(/^-/, "./-").replace(/\/+$/, "");
}

export function retainedWheelStage(deployDir: string) {
    return `${wheelDeployDir(deployDir)}/.python-wheel-test`;
}

/** Builds wheels from the current sources in a temporary remote directory and downloads them to `dist/`. */
export async function buildPythonWheel(remote: Remote, abiLevel?: string) {
    const abi = abiLevel == null ? undefined : `--abi=${abiLevel}`;
    const { config } = remote;
    const root = REPO_ROOT;
    const run = (command: string) => remote.run(command, { stepName: "Python wheel command", streamOutput: false });
    const python = wheelPython(
        process.env.ZPY_PYTHON_ROOT || (config.pythonEnv?.ZPY_PYTHON_ROOT ?? "/usr/lpp/IBM/cyp/v3r11/pyz"),
    );
    const tracked = childProcess
        .execFileSync("git", ["ls-files", "-z", "--", "native/c", "native/asmmac"], { cwd: root, encoding: "utf8" })
        .split("\0")
        .filter(Boolean);
    const bindings = "native/python/bindings";
    // Python packaging tools read these files as UTF-8.
    const utf8Files = new Set(["setup.py", "setup.cfg", "pyproject.toml"].map((file) => `${bindings}/${file}`));
    const buildFiles = [
        "Makefile",
        "requirements-build.txt",
        "package_metadata.py",
        "package_wheel.py",
        "_zbind_loader.py",
    ];
    const interfaces = fs.readdirSync(path.join(root, bindings)).filter((name) => /\.(cpp|hpp|i)$/.test(name));
    const files = [
        ...tracked,
        ...utf8Files,
        ...[...buildFiles, ...interfaces].map((name) => `${bindings}/${name}`),
        "LICENSE",
        "package.json",
    ];
    console.log("Staging current sources for the Python wheel...");
    const deployDir = wheelDeployDir(config.deployDir);
    const stage = `${deployDir}/.python-wheel-${crypto.randomUUID()}`;
    const stagedBindings = `${stage}/${bindings}`;
    const wheelDir = `${stagedBindings}/dist`;
    await run(`mkdir ${quote(stage)}`);
    try {
        const directories = [...new Set(files.map((file) => path.posix.dirname(`${stage}/${file}`)))];
        await run(`mkdir -p ${directories.map(quote).join(" ")}`);
        await remote.sftp(async (sftp) => {
            for (const file of files) {
                await uploadFile(sftp, {
                    from: path.join(root, file),
                    to: `${stage}/${file}`,
                    binary: utf8Files.has(file),
                });
            }
        });
        await run(`chtag -R -t -c IBM-1047 ${quote(stage)}`);
        await run(`chtag -t -c UTF-8 ${[...utf8Files].map((file) => quote(`${stage}/${file}`)).join(" ")}`);
        const headers = `${deployDir}/c/chdsect`;
        await run(`cp -R ${quote(headers)} ${quote(`${stage}/native/c/chdsect`)}`);
        console.log("Building the ABI3 wheel with the selected IBM Python installation...");
        const buildOutput = await run(
            `${python} ${quote(`${stagedBindings}/package_wheel.py`)} --prepare-build${abi ? ` ${quote(abi)}` : ""}`,
        );
        for (const line of buildOutput.split(/\r?\n/)) {
            if (line.startsWith("Wheel build runtime: ")) {
                console.log(line);
            }
        }
        await downloadPythonWheels(run, python, { remoteDir: wheelDir, count: abi ? 1 : 2 });
        const testStage = retainedWheelStage(config.deployDir);
        const retainedDist = quote(`${testStage}/dist`);
        const previousDist = quote(`${stage}/previous-dist`);
        await run(
            [
                `mkdir -p ${quote(testStage)} || exit 1`,
                `if [ -d ${retainedDist} ]; then mv ${retainedDist} ${previousDist} || exit 1; fi`,
                `mv ${quote(wheelDir)} ${retainedDist} || {`,
                `    if [ -d ${previousDist} ]; then mv ${previousDist} ${retainedDist}; fi`,
                "    exit 1",
                "}",
            ].join("\n"),
        );
    } finally {
        await run(`rm -rf ${quote(stage)}`);
    }
}

export async function testPythonWheel(remote: Remote) {
    const { config, dirs } = remote;
    const pythonRoot = process.env.ZPY_TEST_PYTHON_ROOT || config.pythonEnv?.ZPY_TEST_PYTHON_ROOT;
    const python = pythonRoot ? wheelPython(pythonRoot) : "python";
    const stage = retainedWheelStage(config.deployDir);
    const runner = quote(`${dirs.pythonTest}/run_wheel_tests.py`);
    const test = `TMPDIR=${quote(stage)} PYTHONIOENCODING=utf-8 ${python} ${runner} ${quote(`${stage}/dist`)}`;
    await remote.run(`printf 'Wheel test runtime: ' && ${python} --version && ${test}`, {
        stepName: "Testing the installed Python wheels",
        streamOutput: true,
    });
}
