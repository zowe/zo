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
import { NATIVE_DIR } from "../paths";
import { sh } from "../shell";

export const chdsect = defineCommand({
    name: "chdsect [target]",
    describe: "Generate C headers from the assembler DSECTs in native/asmchdr",
    positionals: { target: { type: "string", describe: "Assembler file to convert, e.g. cvt.s (default: all)" } },
    run: async ({ args, remote }) => {
        const localDir = path.join(NATIVE_DIR, "asmchdr");
        const targets = args.target ? [args.target] : fs.readdirSync(localDir).filter((file) => file.endsWith(".s"));
        if (targets.length === 0) {
            throw new Error("No .s files found in native/asmchdr");
        }

        console.log(`Building chdsect target(s): ${targets.join(", ")}`);
        await remote.sync({ paths: ["gen_chdsect.sh", "makefile", ...targets].map((file) => `asmchdr/${file}`) });
        for (const target of targets) {
            console.log(
                await remote.run(sh`cd ${remote.dirs.asmchdr} && make ${`build-${target}`} 2>&1`, {
                    stepName: `Building chdsect ${target}`,
                }),
            );
            const header = target.replace(".s", ".h");
            await remote.fetch([`asmchdr/build-out/${header}`], {
                to: "native/c/chdsect",
                flatten: true,
                binary: true,
            });
        }
        console.log("Chdsect complete!");
    },
});
