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
import { isDebug, pullRequestFlags } from "../env";
import { syncOptions } from "./sync";

export const build = defineCommand({
    name: "build",
    describe: "Upload changes and build the native binaries",
    options: syncOptions,
    run: async ({ args, remote }) => {
        if (args.sync) {
            await remote.sync({ force: args.force });
        }
        const output = await remote.make([], { stepName: "Building native/c", flags: pullRequestFlags() });
        if (isDebug()) {
            console.log(output);
        }
        console.log("Build complete!");
    },
});
