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
import { CACHE_DIR } from "../paths";
import { isTracked, listNativeFiles, modifiedTime, untrackedDependents } from "./localFiles";

export interface PendingChanges {
    added: string[];
    modified: string[];
    /** Files that were uploaded earlier but no longer exist locally. */
    removed: string[];
}

/** Remembers the modified time of each uploaded file, so that only changes need uploading. Stored per user and host. */
export class SyncCache {
    private readonly file: string;
    private entries: Record<string, number>;

    constructor(sshProfile: IProfile, cacheDir = CACHE_DIR) {
        this.file = path.join(cacheDir, `${sshProfile.user}_${sshProfile.host}.json`);
        this.entries = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, "utf8")) : {};
    }

    public getChanges(): PendingChanges {
        const files = listNativeFiles();
        const local = new Set(files);
        const tracked = files.filter(isTracked);
        return {
            added: tracked.filter((file) => this.entries[file] == null),
            modified: tracked.filter((file) => this.entries[file] != null && modifiedTime(file) !== this.entries[file]),
            removed: Object.keys(this.entries).filter((file) => !local.has(file)),
        };
    }

    /**
     * Prepares to upload files. Forgets each one, because an interrupted upload can truncate any of them,
     * and also forgets the sources that a changed header affects, so that the next sync sends those too.
     */
    public startUpload(files: string[]): void {
        for (const file of [...files, ...untrackedDependents(files, listNativeFiles())]) {
            this.forget(file);
        }
    }

    public markUploaded(file: string, mtimeMs: number): void {
        this.entries[file] = mtimeMs;
    }

    /** Treats a file as if it had never been uploaded. */
    public forget(file: string): void {
        delete this.entries[file];
    }

    public clear(): void {
        this.entries = {};
    }

    public save(): void {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file, JSON.stringify(this.entries, null, 2));
    }
}
