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

export const syncOptions = {
    sync: { type: "boolean", default: true, describe: "Upload local changes first (--no-sync to skip)" },
    force: { type: "boolean", default: false, describe: "Upload every file, not only changes" },
} as const;

export const sync = defineCommand({
    name: "sync [paths..]",
    describe: "Upload changes in the native folder to z/OS",
    positionals: {
        paths: { type: "string", array: true, describe: "Files or directories to upload, relative to native/" },
    },
    options: { force: syncOptions.force },
    run: ({ args, remote }) => remote.sync({ paths: args.paths, force: args.force }),
});
