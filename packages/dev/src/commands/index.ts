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

import type { Registerable } from "../command";
import { artifacts, packageCommand } from "./artifacts";
import { build } from "./build";
import { chdsect } from "./chdsect";
import { clean, deleteCommand } from "./clean";
import { doctor } from "./doctor";
import { examples } from "./examples";
import { imports } from "./imports";
import { init } from "./init";
import { make } from "./make";
import { python } from "./python";
import { swig } from "./swig";
import { sync } from "./sync";
import { test } from "./test";
import { watch } from "./watch";

/** Every command, in the order that `zdev --help` lists them. */
export const commands: Registerable[] = [
    init,
    doctor,
    sync,
    build,
    test,
    watch,
    make,
    clean,
    deleteCommand,
    artifacts,
    packageCommand,
    imports,
    chdsect,
    examples,
    python,
    swig,
];
