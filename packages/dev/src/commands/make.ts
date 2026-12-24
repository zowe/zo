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

export const make = defineCommand({
    name: "make [targets..]",
    describe: "Run make targets in native/c on z/OS, without uploading",
    positionals: { targets: { type: "string", array: true, describe: "Targets and flags to pass to make" } },
    run: async ({ args, remote }) => {
        console.log(await remote.make(args.targets?.filter((arg) => !arg.startsWith("--"))));
    },
});
