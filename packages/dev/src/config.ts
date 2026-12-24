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
import * as path from "node:path";
import { type IProfile, ProfileInfo } from "@zowe/imperative";
import * as yaml from "js-yaml";
import { REPO_ROOT } from "./paths";

export const CONFIG_PATH = path.join(REPO_ROOT, "config.yaml");

export interface Config {
    /** Name of a Zowe SSH profile, or inline connection properties. */
    sshProfile: string | IProfile;
    deployDir: string;
    /** Optional pinned SSH host key fingerprint (`SHA256:<base64>` as shown by `ssh-keygen -lf`, or 64-char hex). Overrides known_hosts. */
    hostFingerprint?: string;
    preBuildCmd?: string;
    testEnv?: Record<string, string>;
    pythonEnv?: Record<string, string>;
}

export interface ConfigOverrides {
    /** Profile in config.yaml to use instead of `activeProfile`. */
    profile?: string;
    sshProfile?: string;
    deployDir?: string;
}

/** Remote directories that the native code is deployed to. */
export interface DeployDirs {
    root: string;
    c: string;
    asmchdr: string;
    cTest: string;
    python: string;
    pythonTest: string;
    pythonSwig: string;
}

function readProfile(profile: string | undefined): Partial<Config> {
    if (!fs.existsSync(CONFIG_PATH)) {
        throw new Error("Could not find config.yaml. Run `npx zdev init` to create it.");
    }
    // biome-ignore lint/suspicious/noExplicitAny: Config file is not strongly typed
    const configYaml: any = yaml.load(fs.readFileSync(CONFIG_PATH, "utf-8"));
    const name = profile ?? configYaml?.activeProfile;
    const config = configYaml?.profiles?.[name];
    if (config == null) {
        throw new Error(`Could not find profile "${name}" in config.yaml. See the README for instructions.`);
    }
    return config;
}

export function loadConfig(overrides: ConfigOverrides = {}): Config {
    const { profile, ...values } = overrides;
    // config.yaml is optional when the command line supplies everything needed to connect.
    const isOptional = values.sshProfile && values.deployDir && !profile;
    const base = isOptional && !fs.existsSync(CONFIG_PATH) ? {} : readProfile(profile);
    const sshProfile = values.sshProfile ?? base.sshProfile;
    const deployDir = values.deployDir ?? base.deployDir;
    if (!sshProfile || !deployDir) {
        throw new Error('The active profile in config.yaml must define both "sshProfile" and "deployDir".');
    }
    // Login shells and SFTP sessions both start in the home directory, but only shells expand "~".
    return { ...base, sshProfile, deployDir: deployDir.replace(/^~/, ".") };
}

export function getDeployDirs({ deployDir }: Config): DeployDirs {
    return {
        root: deployDir,
        c: `${deployDir}/c`,
        asmchdr: `${deployDir}/asmchdr`,
        cTest: `${deployDir}/c/test`,
        python: `${deployDir}/python/bindings`,
        pythonTest: `${deployDir}/python/bindings/test`,
        pythonSwig: `${deployDir}/python/swig`,
    };
}

export async function listSshProfiles(): Promise<string[]> {
    const profInfo = new ProfileInfo("zowe");
    await profInfo.readProfilesFromDisk();
    return profInfo.getAllProfiles("ssh").map((prof) => prof.profName);
}

/** Resolves a Zowe SSH profile name to its connection properties. Inline properties pass through. */
export async function resolveSshProfile(sshProfile: string | IProfile): Promise<IProfile> {
    if (typeof sshProfile !== "string") {
        return sshProfile;
    }
    const profInfo = new ProfileInfo("zowe");
    await profInfo.readProfilesFromDisk();
    const profiles = profInfo.getAllProfiles("ssh");
    const profAttrs = profiles.find((prof) => prof.profName === sshProfile);
    if (profAttrs == null) {
        const available = profiles.map((prof) => prof.profName).join(", ") || "none";
        throw new Error(`Zowe SSH profile "${sshProfile}" was not found. Available profiles: ${available}`);
    }
    const mergedArgs = profInfo.mergeArgsForProfile(profAttrs, { getSecureVals: true });
    return Object.fromEntries(mergedArgs.knownArgs.map((arg) => [arg.argName, arg.argValue]));
}
