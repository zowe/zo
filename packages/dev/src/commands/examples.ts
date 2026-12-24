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

import * as fs from "node:fs";
import * as path from "node:path";
import { defineCommand } from "../command";
import { REPO_ROOT } from "../paths";
import type { Remote } from "../remote/Remote";
import { uploadFile } from "../remote/transfer";
import { sh } from "../shell";

interface Example {
    /** Files to upload from elsewhere in the repository, keyed by their name in the example. */
    extraFiles?: Record<string, string>;
    /** Extra build commands to run in the `tests` directory. */
    testBuild?: string;
}

const EXAMPLES: Record<string, Example> = {
    "pong-server": {},
    "jsonrpc-ssh": { extraFiles: { "zjson.hpp": "native/c/zjson.hpp" } },
    "binary-ssh": {
        testBuild: "for f in testb64 testb85 testraw; do ibm-clang++64 -std=c++17 -o $f $f.cpp; done",
    },
};

function listCppFiles(dir: string): string[] {
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".cpp"))
        .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
        .filter((file) => !file.split(path.sep).includes("node_modules"));
}

async function deployExample(remote: Remote, name: string): Promise<void> {
    const { extraFiles = {}, testBuild } = EXAMPLES[name];
    const localDir = path.join(REPO_ROOT, "examples", name);
    const remoteDir = `${remote.dirs.root}/examples/${name}`;
    const uploads = [
        ...listCppFiles(localDir).map((file) => ({
            from: path.join(localDir, file),
            to: path.posix.join(remoteDir, ...file.split(path.sep)),
        })),
        ...Object.entries(extraFiles).map(([file, source]) => ({
            from: path.join(REPO_ROOT, source),
            to: `${remoteDir}/${file}`,
        })),
    ];
    const remoteDirs = [...new Set(uploads.map(({ to }) => path.posix.dirname(to)))];
    await remote.run(sh`mkdir -p ${remoteDirs}`, { stepName: `Creating ${remoteDir}` });
    await remote.sftp((sftp) => Promise.all(uploads.map((upload) => uploadFile(sftp, upload))));

    await remote.run(sh`cd ${remoteDir} && ibm-clang++64 -std=c++17 -o server server.cpp`, {
        stepName: `Building ${name}`,
    });
    if (testBuild) {
        await remote.run(`${sh`cd ${`${remoteDir}/tests`}`} && ${testBuild}`, { stepName: `Building ${name} tests` });
    }
}

export const examples = defineCommand({
    name: "examples [names..]",
    describe: "Deploy and build the C++ examples on z/OS",
    positionals: {
        names: {
            type: "string",
            array: true,
            choices: Object.keys(EXAMPLES),
            describe: "Examples to deploy (default: all)",
        },
    },
    run: async ({ args, remote }) => {
        const names = args.names?.length ? args.names : Object.keys(EXAMPLES);
        for (const name of names) {
            await deployExample(remote, name);
        }

        const { sshProfile } = await remote.open();
        console.log("\nTo test an example, run the client from the corresponding directory:");
        for (const name of names) {
            const server = `${remote.dirs.root}/examples/${name}/server`;
            console.log(`  cd examples/${name} && npm install`);
            console.log(`  npx tsx client.ts ${sshProfile.user}@${sshProfile.host} ${server}\n`);
        }
    },
});
