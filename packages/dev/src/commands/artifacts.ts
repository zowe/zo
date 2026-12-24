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

import { defineCommand } from "../command";
import type { Remote } from "../remote/Remote";
import { sh } from "../shell";

const PAX_FILE = "server.pax.Z";

/** Archives built binaries on z/OS and downloads the archive to a local directory. */
async function downloadPax(remote: Remote, binaries: string[], to: string): Promise<void> {
    await remote.run(
        [
            sh`cd ${remote.dirs.root} && mkdir -p bin dist && cd bin`,
            ...binaries.map((name) => sh`cp ${`../c/build-out/${name}`} ${name} && chmod 700 ${name}`),
            sh`pax -wvz -o saveext -f ${`../dist/${PAX_FILE}`} ${binaries}`,
            sh`rm ${binaries} && rmdir ../bin`,
        ].join("\n"),
        { stepName: "Packaging artifacts" },
    );
    await remote.fetch([`dist/${PAX_FILE}`], { to, flatten: true, binary: true });
}

const downloadSdkArtifacts = (remote: Remote) => downloadPax(remote, ["zo"], "packages/sdk/bin");

export const artifacts = defineCommand({
    name: "artifacts",
    describe: "Download the built server for the client packages to bundle",
    run: ({ remote }) => downloadSdkArtifacts(remote),
});

export const packageCommand = defineCommand({
    name: "package",
    describe: "Download the built binaries for the client packages and as a release PAX in dist/",
    run: async ({ remote }) => {
        await downloadSdkArtifacts(remote);
        await downloadPax(remote, ["zo", "zoa"], "dist");
    },
});
