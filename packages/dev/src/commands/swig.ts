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
import { defineCommand, defineGroup } from "../command";
import { downloadTarball, getLatestTag, verifySha256 } from "../downloads";
import { CACHE_DIR } from "../paths";
import type { Remote } from "../remote/Remote";
import { uploadFile } from "../remote/transfer";
import { sh } from "../shell";

// Precompiled SWIG binary for z/OS, published to the zowex release used as a
// persistent host for dev artifacts (see RELEASE_TAG in ../python/post.ts).
const SWIG_RELEASE_URL = "https://github.com/zowe/zo/releases/download/py-bindings-dev/swig-4.4.1.pax.Z";
const SWIG_RELEASE_SHA256 = "024ae42af6c1210e6c67b0dd2dc18372a97430eb3e36f6461de9343005d0f96e";

/** Uploads archives from the local cache without EBCDIC conversion, to preserve their binary contents. */
async function uploadArchives(remote: Remote, files: string[]): Promise<void> {
    await remote.sftp((sftp) =>
        Promise.all(
            files.map((file) =>
                uploadFile(sftp, {
                    from: file,
                    to: `${remote.dirs.pythonSwig}/${path.basename(file)}`,
                    binary: true,
                }),
            ),
        ),
    );
}

const build = defineCommand({
    name: "build",
    describe: "Build SWIG for z/OS from source and download the package",
    run: async ({ remote }) => {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const swigVersion = getLatestTag("swig/swig", "v4.").slice(1);
        const pcreVersion = getLatestTag("PCRE2Project/pcre2").split("-").pop() as string;
        const swigTgz = path.join(CACHE_DIR, `swig-${swigVersion}.tar.gz`);
        const pcreTgz = path.join(CACHE_DIR, `pcre2-${pcreVersion}.tar.gz`);
        await Promise.all([
            downloadTarball(`https://prdownloads.sourceforge.net/swig/swig-${swigVersion}.tar.gz`, swigTgz),
            downloadTarball(
                `https://github.com/PCRE2Project/pcre2/releases/download/pcre2-${pcreVersion}/pcre2-${pcreVersion}.tar.gz`,
                pcreTgz,
            ),
        ]);

        console.log("Uploading source tarballs...");
        await uploadArchives(remote, [swigTgz, pcreTgz]);
        await remote.run(sh`cd ${remote.dirs.pythonSwig} && LDFLAGS='' . build.sh ${swigVersion} ${pcreVersion}`, {
            streamOutput: true,
            stepName: "Building SWIG for z/OS",
        });
        const filename = `swig-${swigVersion}.pax.Z`;
        await remote.fetch([`python/swig/${filename}`], { to: "dist", flatten: true, binary: true });
        console.log(`SWIG package downloaded to dist/${filename}`);
    },
});

/**
 * Checks for `swig` using the same PATH the build uses, since `preBuildCmd` applies. Sets a non-zero
 * exit code when swig is absent so callers can branch on it, e.g. `if npm run -s z:has:swig; then ...`.
 */
const check = defineCommand({
    name: "check",
    describe: "Check whether SWIG is available on z/OS",
    run: async ({ remote }) => {
        const out = await remote.run("command -v swig", {
            stepName: "Checking for swig on remote",
            suppressError: true,
        });
        const found = out.trim().length > 0 && !out.includes("not found");
        console.log(found ? `swig found: ${out.trim()}` : "swig not found on remote system");
        // Override any exit code set by the suppressed command so the result is explicit.
        process.exitCode = found ? 0 : 1;
    },
});

/**
 * Extracts the published SWIG build into the remote python/swig directory, which `preBuildCmd` puts
 * on PATH and points SWIG_LIB at (see native/python/swig/README.md). The Python bindings can then be
 * built on systems that have no SWIG of their own.
 */
const install = defineCommand({
    name: "install",
    describe: "Install the precompiled SWIG release on z/OS",
    run: async ({ remote }) => {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
        const filename = path.basename(SWIG_RELEASE_URL);
        const localPax = path.join(CACHE_DIR, filename);
        await downloadTarball(SWIG_RELEASE_URL, localPax);
        // Checked after downloadTarball rather than inside it so a previously cached (and possibly
        // tampered-with) copy is validated too - downloadTarball is a no-op when the file already exists.
        await verifySha256(localPax, SWIG_RELEASE_SHA256);

        const { pythonSwig } = remote.dirs;
        await remote.run(sh`mkdir -p ${pythonSwig}`, { stepName: "Creating remote SWIG directory" });
        await uploadArchives(remote, [localPax]);
        await remote.run(
            [
                sh`cd ${pythonSwig}`,
                "rm -rf Lib swig",
                sh`pax -rz -f ${filename}`,
                "chtag -b swig",
                "chmod 755 swig",
            ].join("\n"),
            { stepName: "Extracting SWIG release", streamOutput: true },
        );
        console.log(`Installed SWIG from ${SWIG_RELEASE_URL} to ${pythonSwig}`);
    },
});

export const swig = defineGroup({
    name: "swig",
    describe: "Manage SWIG, which the Python bindings are built with",
    commands: [build, check, install],
});
