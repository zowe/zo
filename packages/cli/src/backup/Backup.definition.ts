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

import type { ICommandDefinition } from "@zowe/imperative";
import { SshSession } from "@zowe/zos-uss-for-zowe-sdk";
import { Constants } from "../Constants";
import { CreateDefinition } from "./create/Create.definition";
import { RestoreDefinition } from "./restore/Restore.definition";

const BackupDefinition: ICommandDefinition = {
    name: "backup",
    aliases: ["bk"],
    summary: "Back up and restore data sets and USS resources",
    description:
        "Back up data sets (VSAM included) and USS files or directories to a local archive, and restore them. " +
        "The server uses DFSMSdss batch jobs for data sets.",
    type: "group",
    children: [CreateDefinition, RestoreDefinition],
    passOn: [
        {
            property: "options",
            value: [...SshSession.SSH_CONNECTION_OPTIONS, ...Constants.ZSSH_EXTRA_OPTIONS],
            merge: true,
            ignoreNodes: [{ type: "group" }],
        },
    ],
};

export = BackupDefinition;
