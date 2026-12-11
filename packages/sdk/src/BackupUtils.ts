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

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import type { backup } from "./doc/rpc";
import type { ProgressCallback } from "./doc/types";
import type { RpcClientApi } from "./RpcClientApi";

export interface BackupTransferOptions extends backup.BackupJobOptions {
    /**
     * USS path of the temporary archive on the server. Defaults to a unique path in `/tmp`.
     */
    remoteFile?: string;
    /**
     * Receives the progress, in percent, of the archive transfer
     */
    progressCallback?: ProgressCallback;
}

export type BackupToFileOptions = BackupTransferOptions &
    Pick<backup.CreateBackupRequest, "primarySpace" | "secondarySpace">;

export type RestoreFromFileOptions = BackupTransferOptions &
    Pick<backup.RestoreBackupRequest, "replace" | "catalog" | "rename">;

// biome-ignore lint/complexity/noStaticOnlyClass: Utilities class has static methods
export class BackupUtils {
    /**
     * Backs up data sets and USS resources, then downloads the archive to a local file.
     * The local file must not exist. The temporary archive on the server is always deleted.
     * @param client Client that is connected to the server
     * @param resources Data set names, DFSMSdss data set filters, or USS paths
     * @param localFile Path of the local archive to create
     */
    public static async backupToFile(
        client: RpcClientApi,
        resources: string[],
        localFile: string,
        options: BackupToFileOptions = {},
    ): Promise<backup.CreateBackupResponse> {
        const { remoteFile = BackupUtils.tempRemoteFile(), progressCallback, ...jobOptions } = options;
        if (fs.existsSync(localFile)) {
            throw new Error(`Local file already exists: ${localFile}`);
        }
        try {
            const response = await client.backup.create({ resources, file: remoteFile, ...jobOptions });
            await client.uss.readFile(
                { fspath: response.file, encoding: "binary", stream: () => fs.createWriteStream(localFile) },
                progressCallback,
            );
            return response;
        } catch (err) {
            fs.rmSync(localFile, { force: true });
            throw err;
        } finally {
            await BackupUtils.deleteRemoteFile(client, remoteFile);
        }
    }

    /**
     * Uploads a local archive, then restores its resources to their original names.
     * Use the `rename` option to restore resources to new names.
     * The temporary archive on the server is always deleted.
     * @param client Client that is connected to the server
     * @param localFile Path of a local archive from `backupToFile`
     */
    public static async restoreFromFile(
        client: RpcClientApi,
        localFile: string,
        options: RestoreFromFileOptions = {},
    ): Promise<backup.RestoreBackupResponse> {
        const { remoteFile = BackupUtils.tempRemoteFile(), progressCallback, ...jobOptions } = options;
        const contentLen = fs.statSync(localFile).size;
        try {
            // Create the file first so that only its owner can read the archive
            await client.uss.createFile({ fspath: remoteFile, permissions: "600" });
            await client.uss.writeFile(
                { fspath: remoteFile, encoding: "binary", stream: () => fs.createReadStream(localFile), contentLen },
                progressCallback,
            );
            return await client.backup.restore({ file: remoteFile, ...jobOptions });
        } finally {
            await BackupUtils.deleteRemoteFile(client, remoteFile);
        }
    }

    private static tempRemoteFile(): string {
        return `/tmp/zowex-backup-${randomUUID()}.pax`;
    }

    private static async deleteRemoteFile(client: RpcClientApi, fspath: string): Promise<void> {
        try {
            await client.uss.deleteFile({ fspath });
        } catch {
            // The file does not exist if the operation failed before the server created it
        }
    }
}
