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

import { describe, expect, it } from "vitest";
import { evaluateProbe, parseProbe, probeScript } from "../src/commands/doctor";

const HEALTHY = `Welcome to z/OS
zdev:os=z/OS 05.00 02 8561
zdev:ibm-clang++64=/openxl/bin/ibm-clang++64
zdev:xlc=/bin/xlc
zdev:as=/bin/as
zdev:make=/bin/make
zdev:swig=
zdev:compiler=IBM Open XL C/C++ for z/OS 2.1 (a=b)
zdev:writable=./zo-build
zdev:freeKb=2097152
`;

const statuses = (output: string) =>
    Object.fromEntries(evaluateProbe(parseProbe(output)).map(({ name, status }) => [name, status]));

describe("doctor", () => {
    it("ignores login messages and keeps '=' inside values", () => {
        const facts = parseProbe(HEALTHY);
        expect(facts.compiler).toBe("IBM Open XL C/C++ for z/OS 2.1 (a=b)");
        expect(Object.keys(facts)).toHaveLength(9);
    });

    it("passes a healthy system and only warns about SWIG", () => {
        expect(statuses(HEALTHY)).toEqual({
            "Operating system": "ok",
            "Open XL C/C++": "ok",
            "Metal C compiler": "ok",
            Assembler: "ok",
            Make: "ok",
            SWIG: "warn",
            "Deploy directory": "ok",
        });
    });

    it("warns about other compiler levels", () => {
        expect(statuses(HEALTHY.replace("z/OS 2.1", "z/OS 2.2"))["Open XL C/C++"]).toBe("warn");
        expect(statuses(HEALTHY.replace(/compiler=.*/, "compiler="))["Open XL C/C++"]).toBe("warn");
    });

    it("fails when required tools or the deploy directory are missing", () => {
        const result = statuses("zdev:os=z/OS");
        expect(result["Open XL C/C++"]).toBe("fail");
        expect(result["Metal C compiler"]).toBe("fail");
        expect(result["Deploy directory"]).toBe("fail");
    });

    it("quotes the deploy directory", () => {
        expect(probeScript({ root: "./a b" })).toContain("dir='./a b'");
    });
});
