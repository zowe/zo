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
import { NATIVE_DIR, toPosixPath } from "../paths";

/** Test reports are downloaded into the source tree, so uploading them back would be noise. */
const TEST_REPORTS = new Set(["test-results.xml", "pybi_results.xml"]);

/** Lists every file below `dir`, as POSIX paths relative to the `native` folder. */
export function listNativeFiles(dir = ""): string[] {
    return fs
        .readdirSync(path.join(NATIVE_DIR, dir), { withFileTypes: true })
        .filter((entry) => !(entry.isDirectory() && entry.name === ".cache"))
        .flatMap((entry) => {
            const relPath = path.posix.join(dir, entry.name);
            return entry.isDirectory() ? listNativeFiles(relPath) : [relPath];
        });
}

/** Expands files and directories, given relative to the `native` folder, into a list of files. */
export function expandNativePaths(paths: string[]): string[] {
    return paths.flatMap((arg) => {
        const absPath = path.resolve(NATIVE_DIR, arg);
        const relPath = toPosixPath(path.relative(NATIVE_DIR, absPath));
        if (absPath !== NATIVE_DIR && !absPath.startsWith(`${NATIVE_DIR}${path.sep}`)) {
            throw new Error(`'${arg}' is outside of the native folder`);
        }
        if (!fs.existsSync(absPath)) {
            throw new Error(`'${arg}' was not found in the native folder`);
        }
        return fs.statSync(absPath).isDirectory() ? listNativeFiles(relPath) : [relPath];
    });
}

/** Whether a file should be uploaded when it changes, rather than only by a full upload. */
export function isTracked(filePath: string): boolean {
    const name = path.posix.basename(filePath);
    return !name.startsWith(".") && !TEST_REPORTS.has(name);
}

/**
 * Lists sources that must be uploaded again after a header changes. The makefiles only track headers
 * for the C++ files outside of `c/test`, so make would otherwise keep outdated Metal C and test objects.
 */
export function untrackedDependents(changed: string[], files: string[]): string[] {
    const changesMetalC = changed.some((file) => file.endsWith(".h") || file.startsWith("asmmac/"));
    const changesTests = changesMetalC || changed.some((file) => file.endsWith(".hpp"));
    return files.filter(
        (file) =>
            !file.startsWith("c/examples/") &&
            ((changesTests && file.startsWith("c/test/") && file.endsWith(".cpp")) ||
                (changesMetalC && file.startsWith("c/") && file.endsWith(".c"))),
    );
}

export function modifiedTime(filePath: string): number {
    return fs.statSync(path.join(NATIVE_DIR, filePath)).mtimeMs;
}

/** Lists the remote directories needed to hold `files`, parents first. */
export function parentDirs(files: string[]): string[] {
    const dirs = new Set<string>();
    for (const file of files) {
        for (let dir = path.posix.dirname(file); dir !== "." && !dirs.has(dir); dir = path.posix.dirname(dir)) {
            dirs.add(dir);
        }
    }
    return [...dirs].sort((a, b) => a.split("/").length - b.split("/").length);
}
