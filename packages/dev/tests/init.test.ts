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

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { describe, expect, it } from "vitest";
import { renderConfig, resolveKeyPath } from "../src/commands/init";
import { REPO_ROOT } from "../src/paths";

const template = fs.readFileSync(path.join(REPO_ROOT, "config.example.yaml"), "utf-8");
const render = (answers: Parameters<typeof renderConfig>[1]) => {
    const text = renderConfig(template, answers);
    return { text, profile: (yaml.load(text) as any).profiles.default };
};

describe("renderConfig", () => {
    it("fills in a Zowe profile and keeps the comments", () => {
        const { text, profile } = render({ sshProfile: "lpar1.ssh", deployDir: "~/my-build" });
        expect(profile).toMatchObject({ sshProfile: "lpar1.ssh", deployDir: "~/my-build" });
        expect(text).toContain("# testEnv:");
    });

    it("supports inline connection details", () => {
        const sshProfile = { host: "example.com", port: 2222, user: "ibmuser", privateKey: "C:\\keys\\id_rsa" };
        expect(render({ sshProfile, deployDir: "/u/x" }).profile.sshProfile).toEqual(sshProfile);
    });

    it.each(["a: b", "#x", "$& $1", "'quoted'", "null"])("escapes %j", (value) => {
        expect(render({ sshProfile: value, deployDir: value }).profile).toMatchObject({
            sshProfile: value,
            deployDir: value,
        });
    });

    it("rejects a template it does not recognize", () => {
        expect(() => renderConfig("profiles: {}", { sshProfile: "x", deployDir: "y" })).toThrow("unexpected format");
    });
});

describe("resolveKeyPath", () => {
    it("expands the home directory", () => {
        expect(resolveKeyPath("~")).toBe(os.homedir());
        expect(resolveKeyPath(REPO_ROOT)).toBe(REPO_ROOT);
    });

    it("rejects a missing file", () => {
        expect(() => resolveKeyPath("~/no/such/key")).toThrow("was not found");
    });
});
