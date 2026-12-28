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

export const RunIdcamsDefinition: ICommandDefinition = {
    handler: `${__dirname}/Idcams.handler`,
    type: "command",
    name: "idcams",
    aliases: ["ams"],
    summary: "Run the IDCAMS program",
    description: "Run the IDCAMS program",
    options: [
        {
            name: "controlStatements",
            aliases: ["cs"],
            description: "Control statements to run in IDCAMS.",
            type: "string",
            required: true,
        },
    ],
    examples: [
        {
            description: "List the catalog entry for SYS1.PARMLIB with IDCAMS.",
            options: "--cs 'LISTCAT ENTRIES(SYS1.PARMLIB)'",
        },
    ],
    profile: { optional: ["ssh"] },
};
