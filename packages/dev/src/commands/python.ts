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

import { defineCommand, defineGroup } from "../command";
import { buildTypeFlags } from "../env";
import { postPrecompiledBindings } from "../python/post";
import { buildPythonWheel, retainedWheelStage, testPythonWheel } from "../python/wheel";
import { sh } from "../shell";

const build = defineCommand({
    name: "build",
    describe: "Build the native Python bindings",
    run: async ({ remote }) => {
        console.log(await remote.make([], { cwd: remote.dirs.python }));
    },
});

const test = defineCommand({
    name: "test",
    describe: "Run the Python binding tests",
    run: async ({ remote }) => {
        await remote.run(sh`cd ${remote.dirs.pythonTest} && make ${buildTypeFlags()}`, {
            streamOutput: true,
            stepName: "Running Python binding tests",
            suppressError: true,
        });
        console.log("\nTesting complete!");
        await remote.fetch(["python/bindings/test/pybi_results.xml"], { to: "native", binary: true });
    },
});

const pack = defineCommand({
    name: "pack",
    describe: "Package the built bindings and download them to dist/",
    run: async ({ remote }) => {
        await remote.run(sh`cd ${remote.dirs.python} && python package_precompiled.py`, {
            streamOutput: true,
            stepName: "Packaging precompiled Python bindings",
        });
        await remote.fetch(["python/bindings/zbind_bin_dist.tar.gz"], { to: "dist", flatten: true, binary: true });
        console.log("Precompiled bindings downloaded to dist/zbind_bin_dist.tar.gz");
    },
});

const post = defineCommand({
    name: "post <pr>",
    describe: "Upload packaged bindings and link them in a pull request comment",
    positionals: { pr: { type: "string", demandOption: true, describe: "Pull request number" } },
    run: ({ args }) => postPrecompiledBindings(args.pr),
});

const wheel = defineCommand({
    name: "wheel",
    describe: "Build pip-installable wheels and download them to dist/",
    options: { abi: { type: "string", requiresArg: true, describe: "Build only this ABI level (default: all)" } },
    run: ({ args, remote }) => buildPythonWheel(remote, args.abi),
});

const wheelTest = defineCommand({
    name: "wheel-test",
    describe: "Test the wheels from the last build",
    run: ({ remote }) => testPythonWheel(remote),
});

const wheelClean = defineCommand({
    name: "wheel-clean",
    describe: "Remove the wheels and test files kept from the last build",
    run: async ({ remote }) => {
        await remote.run(sh`rm -rf ${retainedWheelStage(remote.config.deployDir)}`, {
            stepName: "Removing retained Python wheels and test files",
        });
    },
});

export const python = defineGroup({
    name: "python",
    describe: "Build, test, and package the Python bindings",
    commands: [build, test, pack, post, wheel, wheelTest, wheelClean],
});
