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

import * as path from "node:path";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const NATIVE_DIR = path.join(REPO_ROOT, "native");
export const DIST_DIR = path.join(REPO_ROOT, "dist");
export const CACHE_DIR = path.join(REPO_ROOT, ".cache");

/** Converts a path to forward slashes, so remote paths and cache keys match across platforms. */
export function toPosixPath(filePath: string): string {
    return filePath.split(path.sep).join("/");
}
