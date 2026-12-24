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
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export function getLatestTag(repoName: string, prefix?: string) {
    // --sort=-version:refname sorts tags by their numeric version (descending)
    const out = childProcess.execSync(
        `git ls-remote --tags --refs --sort=-version:refname https://github.com/${repoName}.git`,
    );
    const tags: string[] = [];
    for (const line of out.toString().trim().split(/\r?\n/)) {
        const lastSlashIdx = line.lastIndexOf("/");
        tags.push(line.slice(lastSlashIdx + 1));
    }
    const isPrerelease = (tag: string) => tag.includes("-beta") || tag.includes("-RC");
    const matchesPrefix = (tag: string) => prefix == null || tag.startsWith(prefix);
    const foundTag = tags.find((tag) => !isPrerelease(tag) && matchesPrefix(tag));
    if (foundTag == null) {
        throw Error(`No stable tag found for ${repoName}`);
    }
    return foundTag;
}

/**
 * Downloads a tarball to `destPath` if it isn't already cached. Throws if the
 * request fails outright (network error) or resolves with a non-2xx status
 * (e.g. the tarball was removed from the host), so callers fail fast instead
 * of proceeding to extract a missing or invalid archive.
 */
export async function downloadTarball(url: string, destPath: string) {
    if (fs.existsSync(destPath)) {
        return;
    }
    const label = path.basename(destPath).split(/\W/)[0];
    console.log(`Downloading ${label} tarball...`);
    let response: Response;
    try {
        response = await fetch(url);
    } catch (err) {
        const reason = err instanceof Error && err.cause ? err.cause : err;
        throw new Error(`Failed to download ${label} tarball from ${url}: ${reason}`);
    }
    if (!response.ok) {
        throw new Error(`Failed to download ${label} tarball from ${url}: ${response.status} ${response.statusText}`);
    }
    try {
        await pipeline(
            Readable.fromWeb(response.body as import("node:stream/web").ReadableStream),
            fs.createWriteStream(destPath),
        );
    } catch (err) {
        // A partial file would otherwise be reused as a cached download.
        fs.rmSync(destPath, { force: true });
        throw new Error(`Failed to download ${label} tarball from ${url}: ${err}`);
    }
}

/**
 * Fails unless `filePath` hashes to `expectedSha256`. A mismatching file is deleted so the next run
 * re-downloads instead of reusing a bad cache entry, and the error is raised before the file is ever
 * uploaded or executed on z/OS.
 */
export async function verifySha256(filePath: string, expectedSha256: string) {
    const expected = expectedSha256.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) {
        throw new Error(
            `No valid SHA-256 is pinned for ${path.basename(filePath)} (got "${expectedSha256}"). ` +
                "Compute it with `curl -sL <url> | shasum -a 256` and update the pinned value.",
        );
    }
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(filePath)) {
        hash.update(chunk as Buffer);
    }
    const actual = hash.digest("hex");
    if (actual !== expected) {
        fs.rmSync(filePath, { force: true });
        throw new Error(
            `Checksum mismatch for ${path.basename(filePath)}: expected ${expected}, got ${actual}. ` +
                "Refusing to upload it to z/OS; the local copy has been removed.",
        );
    }
    console.log(`Verified ${path.basename(filePath)} (sha256 ${actual}).`);
}
