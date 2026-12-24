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
import { describe, expect, it } from "vitest";
import { legacyCommands, translateLegacyArgs } from "../src/legacy";
import { REPO_ROOT } from "../src/paths";

const { scripts } = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"));
const ZDEV = "zdev ";

describe("npm scripts", () => {
    it.each(Object.entries(legacyCommands))("%s has a z: script that runs the same command", (_name, args) => {
        const matches = Object.entries(scripts).filter(([, script]) => script === ZDEV + args.join(" "));
        expect(matches.map(([name]) => name)).toEqual([expect.stringMatching(/^z:/)]);
    });

    it("translates old names, keeping their arguments", () => {
        expect(translateLegacyArgs(["upload", "c/zo.cpp"])).toEqual(["sync", "--force", "c/zo.cpp"]);
        expect(translateLegacyArgs(["--profile=two", "build"])).toEqual(["--profile=two", "build", "--no-sync"]);
        expect(translateLegacyArgs(["doctor"])).toEqual(["doctor"]);
        expect(translateLegacyArgs([])).toEqual([]);
    });
});
