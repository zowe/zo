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
import { createInterface } from "node:readline/promises";
import * as yaml from "js-yaml";
import { defineCommand } from "../command";
import { CONFIG_PATH, listSshProfiles } from "../config";
import { REPO_ROOT } from "../paths";

export interface InitAnswers {
    /** Name of a Zowe SSH profile, or inline connection properties. */
    sshProfile: string | { host: string; port: number; user: string; privateKey: string };
    deployDir: string;
}

const DEFAULT_DEPLOY_DIR = "~/zo-build";

/** Fills in config.example.yaml, keeping its comments so that the optional settings stay documented. */
export function renderConfig(template: string, { sshProfile, deployDir }: InitAnswers): string {
    const toYaml = (value: unknown) => yaml.dump(value, { flowLevel: 0, lineWidth: -1 }).trim();
    const replacements: [RegExp, string][] = [
        [/^( {4}sshProfile:) .*$/m, toYaml(sshProfile)],
        [/^( {4}deployDir:) .*$/m, toYaml(deployDir)],
    ];
    return replacements.reduce((text, [pattern, value]) => {
        if (!pattern.test(text)) {
            throw new Error(
                "config.example.yaml has an unexpected format. Copy it to config.yaml and edit it by hand.",
            );
        }
        // Use a function so that "$" in the value has no special meaning.
        return text.replace(pattern, (_line, key) => `${key} ${value}`);
    }, template);
}

/** Resolves a leading `~`, which only shells expand, and checks that the file exists. */
export function resolveKeyPath(input: string): string {
    const keyPath = path.resolve(input.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(keyPath)) {
        throw new Error(`Private key file ${keyPath} was not found.`);
    }
    return keyPath;
}

async function askQuestions(defaults: Partial<InitAnswers>): Promise<InitAnswers> {
    if (!process.stdin.isTTY) {
        throw new Error("Pass --ssh-profile and --deploy-dir to create config.yaml without prompts.");
    }
    const readline = createInterface({ input: process.stdin, output: process.stdout });
    const ask = async (question: string, fallback?: string): Promise<string> => {
        for (;;) {
            const answer = (await readline.question(`${question}${fallback ? ` [${fallback}]` : ""}: `)).trim();
            if (answer || fallback) return answer || (fallback as string);
        }
    };
    try {
        let sshProfile = defaults.sshProfile;
        if (sshProfile == null) {
            // Zowe config is optional, since connection details can be given inline.
            const profiles = await listSshProfiles().catch(() => []);
            if (profiles.length > 0) {
                console.log(`Zowe SSH profiles: ${profiles.join(", ")}`);
                sshProfile = await ask("SSH profile", profiles[0]);
            } else {
                console.log("No Zowe SSH profiles were found, so enter the connection details.");
                sshProfile = {
                    host: await ask("z/OS host"),
                    port: Number(await ask("SSH port", "22")),
                    user: await ask("User ID"),
                    privateKey: resolveKeyPath(await ask("Private key file", "~/.ssh/id_rsa")),
                };
            }
        }
        return {
            sshProfile,
            deployDir: defaults.deployDir ?? (await ask("Build directory on z/OS", DEFAULT_DEPLOY_DIR)),
        };
    } finally {
        readline.close();
    }
}

export const init = defineCommand({
    name: "init",
    describe: "Create config.yaml, which says where to build on z/OS",
    options: { force: { type: "boolean", default: false, describe: "Replace an existing config.yaml" } },
    run: async ({ args }) => {
        if (fs.existsSync(CONFIG_PATH) && !args.force) {
            throw new Error("config.yaml already exists. Edit it directly, or pass --force to replace it.");
        }
        const { sshProfile, deployDir } = args as { sshProfile?: string; deployDir?: string };
        const answers =
            sshProfile && deployDir ? { sshProfile, deployDir } : await askQuestions({ sshProfile, deployDir });
        const template = fs.readFileSync(path.join(REPO_ROOT, "config.example.yaml"), "utf-8");
        const content = renderConfig(template, answers);
        // "wx" fails if the file was created while the questions were being answered.
        const file = fs.openSync(CONFIG_PATH, args.force ? "w" : "wx");
        try {
            // The file can hold connection details, so keep it private to the user.
            fs.fchmodSync(file, 0o600);
            fs.writeFileSync(file, content);
        } finally {
            fs.closeSync(file);
        }
        console.log("\nCreated config.yaml. Run `npx zdev doctor` to check the build environment.");
    },
});
