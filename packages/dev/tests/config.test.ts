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
import { afterEach, describe, expect, it, vi } from "vitest";
import { getDeployDirs, loadConfig } from "../src/config";

vi.mock("node:fs");

const mockConfig = (content: string | null) => {
    vi.mocked(fs.existsSync).mockReturnValue(content != null);
    vi.mocked(fs.readFileSync).mockReturnValue(content ?? "");
};

const CONFIG = `
activeProfile: one
profiles:
  one: { sshProfile: ssh1, deployDir: ~/build, preBuildCmd: env }
  two: { sshProfile: ssh2, deployDir: /tmp/two }
  bad: { sshProfile: ssh3 }
`;

describe("loadConfig", () => {
    afterEach(() => vi.resetAllMocks());

    it("reads the active profile and makes the deploy directory relative to home", () => {
        mockConfig(CONFIG);
        const config = loadConfig();
        expect(config).toEqual({ sshProfile: "ssh1", deployDir: "./build", preBuildCmd: "env" });
        expect(getDeployDirs(config).cTest).toBe("./build/c/test");
    });

    it("selects another profile and applies overrides", () => {
        mockConfig(CONFIG);
        expect(loadConfig({ profile: "two", deployDir: "/x" })).toEqual({ sshProfile: "ssh2", deployDir: "/x" });
    });

    it("keeps other settings when overrides supply the connection", () => {
        mockConfig(CONFIG);
        expect(loadConfig({ sshProfile: "ssh", deployDir: "/x" }).preBuildCmd).toBe("env");
    });

    it("does not need config.yaml when overrides supply everything", () => {
        mockConfig(null);
        expect(loadConfig({ sshProfile: "ssh", deployDir: "~/x" })).toEqual({ sshProfile: "ssh", deployDir: "./x" });
    });

    it("explains what is missing", () => {
        mockConfig(CONFIG);
        expect(() => loadConfig({ profile: "nope" })).toThrow('Could not find profile "nope"');
        expect(() => loadConfig({ profile: "bad" })).toThrow('must define both "sshProfile" and "deployDir"');
        mockConfig(null);
        expect(() => loadConfig()).toThrow("zdev init");
    });
});
