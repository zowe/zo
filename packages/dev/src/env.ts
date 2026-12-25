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
import { REPO_ROOT } from "./paths";

export function isDebug(): boolean {
    return process.env.ZOWE_NATIVE_DEBUG?.toUpperCase() === "TRUE" || process.env.ZOWE_NATIVE_DEBUG === "1";
}

export function isCi(): boolean {
    return process.env.CI != null;
}

/** Make flags for the build type. z/OS make requires these before any targets. */
export function buildTypeFlags(): string[] {
    if (isDebug()) return ["-DBuildType=DEBUG"];
    if (isCi()) return ["-DBuildType=RELEASE"];
    return [];
}

export function pullRequestFlags(): string[] {
    return process.env.GITHUB_EVENT_NAME === "pull_request" ? ["-DIsPullRequest=TRUE"] : [];
}

/** Returns the short git commit hash, or "local" if it cannot be determined. */
export function getShortHash(): string {
    try {
        const hash = childProcess
            .execFileSync("git", ["rev-parse", "--short", "HEAD"], {
                cwd: REPO_ROOT,
                encoding: "utf-8",
                stdio: ["ignore", "pipe", "ignore"],
            })
            .trim();
        // Only accept a real short hash; anything else falls back to a safe literal.
        return /^[0-9a-f]{4,40}$/i.test(hash) ? hash : "local";
    } catch {
        return "local";
    }
}
