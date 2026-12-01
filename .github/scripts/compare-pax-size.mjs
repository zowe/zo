/*
 * SPDX-License-Identifier: EPL-2.0
 * Copyright Contributors to the Zowe Project.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

function paxSize(archive) {
    const countBytes = 'gzip -dc -- "$1" | tar -xOf - | wc -c';
    const bytes = execFileSync("bash", ["-o", "pipefail", "-c", countBytes, "--", archive], { encoding: "utf8" });
    return Number(bytes);
}

const [currentArchive, baselineArchive] = process.argv.slice(2);
if (!currentArchive) {
    throw new Error("Usage: node compare-pax-size.mjs <current.pax.Z> [baseline.pax.Z]");
}

const currentSize = paxSize(currentArchive);
const baselineSize = baselineArchive && existsSync(baselineArchive) ? paxSize(baselineArchive) : 0;
let change = "";
if (baselineSize) {
    const percent = (((currentSize - baselineSize) / baselineSize) * 100).toFixed(2);
    const { MAIN_SHA, REPO_URL } = process.env;
    const baseline = MAIN_SHA && REPO_URL ? `[\`${MAIN_SHA.slice(0, 7)}\`](${REPO_URL}/commit/${MAIN_SHA})` : "main";
    change = Number(percent) ? ` (${Number(percent) > 0 ? "+" : ""}${percent}% from ${baseline})` : " (no change)";
}

console.log(`line=- Extracted size: ${(currentSize / 1048576).toFixed(2)} MB${change}`);
