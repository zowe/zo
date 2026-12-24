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
import { sh } from "../shell";

export const clean = defineCommand({
    name: "clean",
    describe: "Remove build output on z/OS",
    run: async ({ remote }) => {
        const { dirs } = remote;
        for (const [name, dir] of [
            ["native/c", dirs.c],
            ["native/c/test", dirs.cTest],
            ["native/python", dirs.python],
            ["native/python/test", dirs.pythonTest],
        ]) {
            console.log(await remote.run(sh`cd ${dir} && make clean`, { stepName: `Cleaning ${name}` }));
        }
        console.log("Clean complete");
    },
});

export const deleteCommand = defineCommand({
    name: "delete",
    describe: "Delete the deploy directory on z/OS",
    run: async ({ remote }) => {
        const { sshProfile } = await remote.open();
        console.log(
            await remote.run(sh`rm -rf "$(cd ${remote.dirs.root} && pwd -P)"`, {
                stepName: "Removing deploy directory",
                // Ignore EBUSY error when deleting zFS root dir
                suppressError: ["EDC5114I"],
            }),
        );
        console.log("Removal complete");
        const cache = new SyncCache(sshProfile);
        cache.clear();
        cache.save();
    },
});
