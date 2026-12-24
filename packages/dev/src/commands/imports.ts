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

/**
 * Informational, not a gate: the floor is enforced at bind time by pointing LDFLAGS at side decks
 * captured from a system at the minimum supported release. See native/c/compat/README.md.
 */
export const imports = defineCommand({
    name: "imports",
    describe: "List the runtime symbols that the built binaries import",
    run: async ({ remote }) => {
        try {
            await remote.make(["runtime-imports"], { streamOutput: true, stepName: "Listing runtime imports" });
        } finally {
            // Retrieve the report even on failure - that is exactly when it is needed.
            await remote.fetch(["c/build-out/runtime-imports.txt"], { to: "listings", flatten: true });
        }
    },
});
