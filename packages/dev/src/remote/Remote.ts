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
import type { IProfile } from "@zowe/imperative";
import type { Client, SFTPWrapper } from "ssh2";
import {
    type Config,
    type ConfigOverrides,
    type DeployDirs,
    getDeployDirs,
    loadConfig,
    resolveSshProfile,
} from "../config";
import { asciiToEbcdic } from "../encoding";
import { buildTypeFlags, getShortHash } from "../env";
import { NATIVE_DIR, REPO_ROOT } from "../paths";
import { sh } from "../shell";
import { startSpinner } from "../ui/spinner";
import { connect } from "./connect";
import { expandNativePaths, listNativeFiles, modifiedTime, parentDirs, untrackedDependents } from "./localFiles";
import { type RunOptions, runShell } from "./runShell";
import { SyncCache } from "./SyncCache";
import {
    downloadFile,
    makeDir,
    pathExists,
    readIfExists,
    removeFile,
    type TransferOptions,
    uploadFile,
    withSftp,
} from "./transfer";

export interface MakeOptions extends RunOptions {
    /** Remote directory to run in. Defaults to the C/C++ sources. */
    cwd?: string;
    /** Extra flags to pass ahead of the targets. */
    flags?: string[];
}

export interface SyncOptions {
    /** Upload only these files or directories, relative to the `native` folder. */
    paths?: string[];
    /** Upload every file, even if it is unchanged since the last upload. */
    force?: boolean;
}

export interface FetchOptions extends TransferOptions {
    /** Local directory to save to, relative to the repository root. */
    to: string;
    /** Drop the remote directory from the saved path. */
    flatten?: boolean;
}

interface Session {
    client: Client;
    sshProfile: IProfile;
}

/** Sources that embed the version and git hash from package.json, which make does not track. */
const VERSIONED_SOURCES = ["c/zo.cpp", "c/zoa.cpp"];

/** The z/OS build system. Loads config and connects on first use, then shares one connection. */
export class Remote {
    private session?: Promise<Session>;
    private loadedConfig?: Config;

    constructor(private readonly overrides: ConfigOverrides = {}) {}

    public get config(): Config {
        this.loadedConfig ??= loadConfig(this.overrides);
        return this.loadedConfig;
    }

    public get dirs(): DeployDirs {
        return getDeployDirs(this.config);
    }

    public open(): Promise<Session> {
        this.session ??= (async () => {
            const sshProfile = await resolveSshProfile(this.config.sshProfile);
            return { client: await connect(sshProfile, this.config.hostFingerprint), sshProfile };
        })();
        return this.session;
    }

    public async close(): Promise<void> {
        // A failed connection was already reported by the command that opened it.
        const session = await this.session?.catch(() => undefined);
        session?.client.end();
    }

    /** Runs a shell command after `preBuildCmd`. Build commands with `sh` so that values are quoted. */
    public async run(command: string, opts?: RunOptions): Promise<string> {
        const { client } = await this.open();
        const { preBuildCmd } = this.config;
        return runShell(client, preBuildCmd ? `${preBuildCmd}\n${command}` : command, opts);
    }

    /** Runs `make` with the flags for the current build type. */
    public make(targets: string[] = [], { cwd, flags = [], ...opts }: MakeOptions = {}): Promise<string> {
        const makeArgs = [...buildTypeFlags(), ...flags, ...targets];
        return this.run(sh`cd ${cwd ?? this.dirs.c} && make ${makeArgs}`, {
            stepName: `Running make ${targets.join(" ") || "all"}`,
            ...opts,
        });
    }

    /**
     * Uploads changes in the `native` folder and deletes remote copies of removed files.
     *
     * The deployed package.json is written last, so finding it means that an earlier upload finished.
     */
    public async sync({ paths = [], force = false }: SyncOptions = {}): Promise<void> {
        const { client, sshProfile } = await this.open();
        const { root } = this.dirs;
        if (!(await withSftp(client, (sftp) => pathExists(sftp, root)))) {
            await this.run(sh`mkdir -p ${root}`, { stepName: `Creating ${root}` });
        }

        const cache = new SyncCache(sshProfile);
        const spinner = startSpinner("Deploying files...");
        try {
            const count = await withSftp(client, async (sftp) => {
                if (paths.length > 0) {
                    return this.upload(sftp, cache, expandNativePaths(paths));
                }
                const packageJson = versionedPackageJson();
                const deployed = await readIfExists(sftp, `${root}/package.json`);
                const isNewVersion = !deployed?.equals(asciiToEbcdic(packageJson));
                const files =
                    force || deployed == null
                        ? listNativeFiles()
                        : [...(await this.applyRemovals(sftp, cache)), ...(isNewVersion ? VERSIONED_SOURCES : [])];
                const uploaded = await this.upload(sftp, cache, files);
                if (isNewVersion) {
                    await uploadFile(sftp, { from: packageJson, to: `${root}/package.json` });
                }
                return uploaded;
            });
            spinner.stop(`Deploy complete! (${count > 0 ? `${count} files` : "already up to date"})`);
        } catch (err) {
            spinner.stop("Deploy error!");
            throw err;
        } finally {
            cache.save();
        }
    }

    /** Downloads files, given relative to the deploy directory. */
    public async fetch(files: string[], { to, flatten, binary }: FetchOptions): Promise<void> {
        const { client } = await this.open();
        await withSftp(client, async (sftp) => {
            for (const file of files) {
                const target = path.join(REPO_ROOT, to, flatten ? path.posix.basename(file) : file);
                fs.mkdirSync(path.dirname(target), { recursive: true });
                await downloadFile(sftp, { from: `${this.dirs.root}/${file}`, to: target, binary });
            }
        });
    }

    /** Opens an SFTP session for transfers that `sync` and `fetch` don't cover. */
    public async sftp<T>(action: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
        const { client } = await this.open();
        return withSftp(client, action);
    }

    /** Deletes remote copies of files that were removed locally, and returns the files that need uploading. */
    private async applyRemovals(sftp: SFTPWrapper, cache: SyncCache): Promise<string[]> {
        const { added, modified, removed } = cache.getChanges();
        await Promise.all(
            removed.map(async (file) => {
                await removeFile(sftp, `${this.dirs.root}/${file}`);
                cache.forget(file);
            }),
        );
        const changed = [...added, ...modified];
        return [...changed, ...untrackedDependents([...changed, ...removed], listNativeFiles())];
    }

    /** Uploads files and returns how many were sent. */
    private async upload(sftp: SFTPWrapper, cache: SyncCache, files: string[]): Promise<number> {
        const { root } = this.dirs;
        const uniqueFiles = [...new Set(files)].filter((file) => fs.existsSync(path.join(NATIVE_DIR, file)));
        for (const dir of parentDirs(uniqueFiles)) {
            await makeDir(sftp, `${root}/${dir}`);
        }
        cache.startUpload(uniqueFiles);
        await Promise.all(
            uniqueFiles.map(async (file) => {
                const mtimeMs = modifiedTime(file);
                await uploadFile(sftp, { from: path.join(NATIVE_DIR, file), to: `${root}/${file}` });
                cache.markUploaded(file, mtimeMs);
            }),
        );
        return uniqueFiles.length;
    }
}

/** The root package.json, which the native build reads its version and git hash from. */
function versionedPackageJson(): Buffer {
    const packageJson = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf-8"));
    const gitHash = getShortHash();
    if (gitHash !== "local") {
        packageJson.gitHash = `+${gitHash}`;
    }
    return Buffer.from(JSON.stringify(packageJson, null, 2), "utf-8");
}
