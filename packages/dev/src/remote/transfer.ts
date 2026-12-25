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
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import type { Client, SFTPWrapper } from "ssh2";
import { AsciiToEbcdicTransform, EbcdicToAsciiTransform } from "../encoding";
import { isDebug } from "../env";

type SftpError = Error & { code?: number };

export interface TransferOptions {
    /** Copy bytes unchanged instead of converting between ASCII and EBCDIC. */
    binary?: boolean;
}

export interface FileTransfer extends TransferOptions {
    /** Path to read, or the content itself when uploading. */
    from: string | Buffer;
    to: string;
}

/** Runs `action` with an SFTP session that is closed afterwards. */
export async function withSftp<T>(client: Client, action: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    const sftp: SFTPWrapper = await promisify(client.sftp.bind(client))();
    try {
        return await action(sftp);
    } finally {
        sftp.end();
    }
}

/** Uploads a file, converting to EBCDIC unless `binary` is set. */
export async function uploadFile(sftp: SFTPWrapper, { from, to, binary }: FileTransfer): Promise<void> {
    if (isDebug()) {
        console.log(`Uploading '${typeof from === "string" ? from : "<buffer>"}' to ${to}`);
    }
    try {
        await pipeline(
            typeof from === "string" ? fs.createReadStream(from) : Readable.from([from]),
            binary ? new PassThrough() : new AsciiToEbcdicTransform(),
            sftp.createWriteStream(to),
        );
    } catch (err) {
        throw new Error(`Failed to upload ${to}: ${(err as Error).message}`);
    }
}

/** Downloads a file, converting to ASCII unless `binary` is set. */
export async function downloadFile(sftp: SFTPWrapper, { from, to, binary }: FileTransfer & { from: string }) {
    console.log(`Downloading '${from}' to ${to}`);
    try {
        if (binary) {
            await promisify<string, string, void>(sftp.fastGet.bind(sftp))(from, to);
        } else {
            await pipeline(sftp.createReadStream(from), new EbcdicToAsciiTransform(), fs.createWriteStream(to));
        }
    } catch (err) {
        throw new Error(`Failed to download ${from}: ${(err as Error).message}`);
    }
}

/** Creates a directory, ignoring the generic failure that servers return when it already exists. */
export async function makeDir(sftp: SFTPWrapper, remotePath: string): Promise<void> {
    try {
        await promisify<string, void>(sftp.mkdir.bind(sftp))(remotePath);
    } catch (err) {
        if ((err as SftpError).code !== 4) throw err;
    }
}

/** Deletes a file if it exists. */
export async function removeFile(sftp: SFTPWrapper, remotePath: string): Promise<void> {
    try {
        await promisify<string, void>(sftp.unlink.bind(sftp))(remotePath);
    } catch (err) {
        if ((err as SftpError).code !== 2) throw err;
    }
}

/** Reads a file's bytes, or returns undefined if it does not exist. */
export async function readIfExists(sftp: SFTPWrapper, remotePath: string): Promise<Buffer | undefined> {
    try {
        return await promisify<string, Buffer>(sftp.readFile.bind(sftp))(remotePath);
    } catch (err) {
        if ((err as SftpError).code === 2) return undefined;
        throw err;
    }
}

export async function pathExists(sftp: SFTPWrapper, remotePath: string): Promise<boolean> {
    try {
        await promisify(sftp.stat.bind(sftp))(remotePath);
        return true;
    } catch (err) {
        if ((err as SftpError).code === 2) return false;
        throw err;
    }
}
