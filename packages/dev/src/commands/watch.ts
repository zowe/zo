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
import { SyncCache } from "../remote/SyncCache";
import { Watcher } from "../Watcher";

export const watch = defineCommand({
    name: "watch",
    describe: "Upload and build whenever a native file changes",
    options: { test: { type: "boolean", default: false, describe: "Run the native tests after each build" } },
    run: async ({ args, remote }) => {
        const { client, sshProfile } = await remote.open();
        await new Watcher({
            client,
            dirs: remote.dirs,
            cache: new SyncCache(sshProfile),
            preBuildCmd: remote.config.preBuildCmd,
            runTests: args.test,
        }).start();
    },
});
