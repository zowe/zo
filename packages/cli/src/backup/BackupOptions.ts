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

import type { ICommandOptionDefinition } from "@zowe/imperative";

export const BACKUP_JOB_OPTIONS: ICommandOptionDefinition[] = [
    {
        name: "volume",
        aliases: ["vol"],
        description:
            "Volume serial for the work data sets and for restored data sets. If omitted, the system selects the volume.",
        type: "string",
    },
    {
        name: "job-card",
        aliases: ["jc"],
        description:
            "JOB statement for the DFSMSdss job. Separate lines with '\\n'. If omitted, the server uses a JOB statement without accounting information.",
        type: "string",
    },
];
