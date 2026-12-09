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
import { BACKUP_JOB_OPTIONS } from "../BackupOptions";

export const RestoreDefinition: ICommandDefinition = {
    handler: `${__dirname}/Restore.handler`,
    description:
        "Restore the resources in a local archive to their original names. Restore only archives from a source that you trust.",
    type: "command",
    name: "restore",
    aliases: ["r"],
    summary: "Restore resources from a local archive",
    examples: [
        {
            description: "Restore an archive and replace the resources that exist",
            options: "backup.pax --replace",
        },
    ],
    positionals: [
        {
            name: "localFile",
            description: "The local archive to restore",
            type: "string",
            required: true,
        },
    ],
    options: [
        ...BACKUP_JOB_OPTIONS,
        {
            name: "replace",
            description: "Replace resources that exist",
            type: "boolean",
        },
    ],
    profile: { optional: ["ssh"] },
};
