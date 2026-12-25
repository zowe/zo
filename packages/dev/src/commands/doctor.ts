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
import type { DeployDirs } from "../config";
import { sh } from "../shell";

type Status = "ok" | "warn" | "fail";

export interface Check {
    status: Status;
    name: string;
    detail: string;
}

const PREFIX = "zdev:";
const ICONS: Record<Status, string> = { ok: "\x1b[32m✔\x1b[0m", warn: "\x1b[33m!\x1b[0m", fail: "\x1b[31m✘\x1b[0m" };

/** The Open XL C/C++ level that the project is built with. See native/c/compat/README.md. */
const SUPPORTED_COMPILER = "2.1";

/** Builds a read-only script that prints one `zdev:key=value` line for each fact about the system. */
export function probeScript({ root }: Pick<DeployDirs, "root">): string {
    return [
        `echo "${PREFIX}os=$(uname -Irsv 2>/dev/null || uname -rsv)"`,
        ...["ibm-clang++64", "xlc", "as", "make", "swig"].map(
            (tool) => `echo "${PREFIX}${tool}=$(command -v ${tool} 2>/dev/null)"`,
        ),
        `echo "${PREFIX}compiler=$(ibm-clang++64 --version 2>/dev/null | head -n 1)"`,
        // Check the nearest parent that exists, because the first upload creates the deploy directory.
        sh`dir=${root}`,
        `while [ ! -d "$dir" ] && [ "$dir" != "$(dirname "$dir")" ]; do dir=$(dirname "$dir"); done`,
        `[ -w "$dir" ] && echo "${PREFIX}writable=$dir"`,
        `echo "${PREFIX}freeKb=$(df -kP "$dir" 2>/dev/null | tail -n 1 | awk '{print $4}')"`,
    ].join("\n");
}

export function parseProbe(output: string): Record<string, string> {
    const lines = output.split(/\r?\n/).filter((line) => line.startsWith(PREFIX));
    return Object.fromEntries(
        lines.map((line) => {
            const [key, ...value] = line.slice(PREFIX.length).split("=");
            return [key, value.join("=").trim()];
        }),
    );
}

function checkCompiler(facts: Record<string, string>): Check {
    const name = "Open XL C/C++";
    if (!facts["ibm-clang++64"]) {
        return {
            status: "fail",
            name,
            detail: "ibm-clang++64 is not on PATH. Add it with preBuildCmd in config.yaml.",
        };
    }
    const version = /(\d+\.\d+)/.exec(facts.compiler ?? "")?.[1];
    if (version === SUPPORTED_COMPILER) {
        return { status: "ok", name, detail: facts.compiler };
    }
    const found = version ? `Found ${version}` : "Could not determine the version";
    return {
        status: "warn",
        name,
        detail: `${found}, but ${SUPPORTED_COMPILER} is recommended. See native/c/compat/README.md.`,
    };
}

/** Turns the facts reported by `probeScript` into results to show the user. */
export function evaluateProbe(facts: Record<string, string>): Check[] {
    const tool = (command: string, name: string, missing: Omit<Check, "name">): Check =>
        facts[command]
            ? { status: "ok", name, detail: facts[command] }
            : { ...missing, name, detail: `${command} is not on PATH. ${missing.detail}` };
    const freeMb = Math.floor(Number(facts.freeKb) / 1024);
    return [
        { status: "ok", name: "Operating system", detail: facts.os || "unknown" },
        checkCompiler(facts),
        tool("xlc", "Metal C compiler", { status: "fail", detail: "Install IBM C/C++ for z/OS." }),
        tool("as", "Assembler", { status: "fail", detail: "Check the PATH set by preBuildCmd." }),
        tool("make", "Make", { status: "fail", detail: "Check the PATH set by preBuildCmd." }),
        tool("swig", "SWIG", { status: "warn", detail: "Only needed for the Python bindings." }),
        facts.writable
            ? { status: "ok", name: "Deploy directory", detail: `${facts.writable} is writable, ${freeMb} MB free` }
            : { status: "fail", name: "Deploy directory", detail: "Not writable. Change deployDir in config.yaml." },
    ];
}

export const doctor = defineCommand({
    name: "doctor",
    describe: "Check that z/OS is ready to build the native code",
    run: async ({ remote }) => {
        // Reading config first means a missing or invalid config.yaml is reported before connecting.
        const { dirs } = remote;
        const { sshProfile } = await remote.open();
        const facts = parseProbe(await remote.run(probeScript(dirs), { stepName: "Checking the build environment" }));
        const checks: Check[] = [
            { status: "ok", name: "SSH connection", detail: `${sshProfile.user}@${sshProfile.host}` },
            ...evaluateProbe(facts),
        ];
        for (const { status, name, detail } of checks) {
            console.log(`${ICONS[status]} ${name}: ${detail}`);
        }
        if (checks.some(({ status }) => status === "fail")) {
            throw new Error("Some checks failed. Fix them before building.");
        }
        console.log("\nReady to build. Try `npx zdev test`.");
    },
});
