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
import { raw, sh } from "../shell";
import { syncOptions } from "./sync";

/** Variables from `testEnv` in config.yaml, overridden by any ZNP_* variables set locally. */
export function getTestEnv(configEnv: Record<string, string> = {}, localEnv: NodeJS.ProcessEnv = process.env): string {
    const znpEnv = Object.entries(localEnv).filter(([key]) => key.startsWith("ZNP_"));
    return Object.entries({ ...configEnv, ...Object.fromEntries(znpEnv) })
        .map(([key, value]) => `${key}="${value}" `)
        .join("");
}

export const test = defineCommand({
    name: "test [filter]",
    describe: "Upload changes, build, and run the native tests",
    positionals: { filter: { type: "string", describe: "Only run tests with matching names" } },
    options: syncOptions,
    run: async ({ args, remote }) => {
        if (args.sync) {
            await remote.sync({ force: args.force });
        }
        console.log(await remote.make(["all", "tests"]));

        const env = raw(getTestEnv(remote.config.testEnv));
        await remote.run(sh`cd ${remote.dirs.cTest} && ${env}./build-out/ztest_runner ${args.filter}`, {
            streamOutput: true,
            stepName: "Running tests",
            suppressError: true,
        });
        console.log("\nTesting complete!");
        await remote.fetch(["c/test/test-results.xml"], { to: "native" });
    },
});
