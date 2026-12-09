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

export const CreateDefinition: ICommandDefinition = {
    handler: `${__dirname}/Create.handler`,
    description: "Back up data sets and USS resources to a local archive. The local file must not exist.",
    type: "command",
    name: "create",
    aliases: ["c"],
    summary: "Back up resources to a local archive",
    examples: [
        {
            description: "Back up a VSAM cluster and a directory",
            options: 'backup.pax --resources "ibmuser.vsam.cluster" "/u/ibmuser/project"',
        },
        {
            description: "Back up all data sets that match a DFSMSdss filter",
            options: 'app.pax --resources "ibmuser.app.**" --volume WRK001',
        },
    ],
    positionals: [
        {
            name: "localFile",
            description: "The local archive to create",
            type: "string",
            required: true,
        },
    ],
    options: [
        {
            name: "resources",
            aliases: ["r"],
            description: "Data set names, DFSMSdss data set filters, or USS paths to back up",
            type: "array",
            required: true,
        },
        ...BACKUP_JOB_OPTIONS,
        {
            name: "primary-space",
            aliases: ["ps"],
            description: "Primary space, in cylinders, of the work data sets for each data set resource",
            type: "number",
        },
        {
            name: "secondary-space",
            aliases: ["ss"],
            description: "Secondary space, in cylinders, of the work data sets for each data set resource",
            type: "number",
        },
    ],
    profile: { optional: ["ssh"] },
};
