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

import type { Transform } from "node:stream";
import { describe, expect, it } from "vitest";
import { AsciiToEbcdicTransform, EbcdicToAsciiTransform } from "../src/encoding";

const convert = (transform: Transform, data: Buffer): Buffer => {
    transform.end(data);
    return transform.read();
};

describe("encoding", () => {
    it("converts ASCII to IBM-1047", () => {
        const output = convert(new AsciiToEbcdicTransform(), Buffer.from("Hi[0]\n"));
        expect(output.toString("hex")).toBe("c889adf0bd15");
    });

    it("leaves multi-byte UTF-8 sequences alone", () => {
        const output = convert(new AsciiToEbcdicTransform(), Buffer.from("é"));
        expect(output.toString("hex")).toBe("c3a9");
    });

    it("round-trips printable ASCII", () => {
        const text = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join("");
        const ebcdic = convert(new AsciiToEbcdicTransform(), Buffer.from(text));
        expect(convert(new EbcdicToAsciiTransform(), ebcdic).toString()).toBe(text);
    });
});
