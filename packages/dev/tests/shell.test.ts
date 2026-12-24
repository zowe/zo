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
import { quote, raw, sh } from "../src/shell";

describe("quote", () => {
    it("leaves safe words readable", () => {
        expect(quote("./zo-build/c")).toBe("./zo-build/c");
        expect(quote("-DBuildType=DEBUG")).toBe("-DBuildType=DEBUG");
    });

    it.each([
        ["", "''"],
        ["zo > data-set", "'zo > data-set'"],
        ["$(id)", "'$(id)'"],
        ["a;b", "'a;b'"],
        ["~/x", "'~/x'"],
        ["a\nb", "'a\nb'"],
        ["it's", String.raw`'it'\''s'`],
    ])("quotes %j", (value, expected) => {
        expect(quote(value)).toBe(expected);
    });
});

describe("sh", () => {
    it("quotes interpolated values but not the template", () => {
        expect(sh`cd ${"my dir"} && make ${"all; rm x"}`).toBe("cd 'my dir' && make 'all; rm x'");
    });

    it("expands arrays into words and drops missing values", () => {
        expect(sh`make ${["-DX=1", "a b", undefined]}`).toBe("make -DX=1 'a b'");
        expect(sh`make ${[]}`).toBe("make ");
    });

    it.each([undefined, null])("treats %s as empty", (value) => {
        expect(sh`run ${value}`).toBe("run ");
    });

    it("inserts raw text unchanged", () => {
        expect(sh`${raw('A="$B" ')}run ${1}`).toBe('A="$B" run 1');
    });
});
