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

import { ImperativeError, Logger } from "@zowe/imperative";
import type { Dataset, DsMember, UssItem, ZSshClient } from "@zowe/zowex-for-zowe-sdk";
import { translateCliError } from "../CliErrorUtils";
import { SshConnection } from "../SshConnection";
import type {
    IBackendOptions,
    IListOptions,
    IUssListOptions,
    IZosFilesListResponse,
    IZosFilesOptions,
    IZosFilesResponse,
} from "./types";

// The server returns only 1000 data sets unless a limit is given. z/OSMF returns all of them.
const NO_LIMIT = 2 ** 31 - 1;

// The server reserves memory for as many members as it is asked for, so fetch more only when there are more.
const MEMBER_PAGE_SIZE = 5000;

// Messages that the server returns only when the requested item does not exist.
const notFoundMessages = [/EDC5049I/, /IDC3012I/, /^\s*Path '.*' does not exist/m];

// Adapted from Zowe Explorer's SshMvsApi.dataSet (EPL-2.0).
const attributeNames: Record<string, string> = {
    allocx: "extx",
    blksize: "blksz",
    devtype: "dev",
    dsntype: "dsntp",
    migrated: "migr",
    multivolume: "mvol",
    usedp: "used",
    volser: "vol",
    volsers: "vols",
};

function formatAttribute(value: unknown): string {
    if (typeof value === "boolean") return value ? "YES" : "NO";
    return Array.isArray(value) ? value.join(" ") : String(value);
}

function mapDataset(dataset: Dataset, attributes?: boolean): Record<string, string> {
    const item: Record<string, string> = { dsname: dataset.name };
    if (attributes) {
        for (const [key, value] of Object.entries(dataset)) {
            if (key === "name" || value === undefined) continue;
            item[attributeNames[key] ?? key] = formatAttribute(value);
        }
    }
    return item;
}

function mapMember({ name, mtime, ...attributes }: DsMember, includeAttributes?: boolean): Record<string, unknown> {
    if (!includeAttributes) return { member: name };
    // z/OSMF returns the seconds separately from the hours and minutes.
    const [, time, seconds] = /^(\d+:\d+):(\d+)$/.exec(mtime ?? "") ?? [];
    return { member: name, ...attributes, ...(time ? { mtime: time, msec: seconds } : mtime && { mtime }) };
}

function mapUssItem({ name, mode, size, user, group, mtime }: UssItem): Record<string, unknown> {
    return { name, mode, size, user, group, mtime };
}

function rejectOptions<T extends object>(options: T, names: (keyof T & string)[], action: string): void {
    for (const option of names) {
        const value: unknown = options[option];
        if (value != null && value !== false) {
            throw new ImperativeError({
                msg: `The SSH backend does not support the "${option}" option for ${action}.`,
                errorCode: "BACKEND_OPTION_NOT_SUPPORTED",
            });
        }
    }
}

function requireName(name: string, message: string): void {
    if (!name?.trim()) throw new ImperativeError({ msg: message });
}

function backendError(cause: unknown): ImperativeError {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    const translated = translateCliError(error);
    const details =
        error instanceof ImperativeError
            ? error.details
            : { msg: error.message, errorCode: (error as NodeJS.ErrnoException).code, causeErrors: error };
    const text = `${details.msg}\n${details.additionalDetails ?? ""}`;
    if (notFoundMessages.some((message) => message.test(text))) {
        return new ImperativeError({ ...details, errorCode: "404" });
    }
    if (!("summary" in translated)) {
        return error instanceof ImperativeError ? error : new ImperativeError(details);
    }
    const additionalDetails = [details.additionalDetails, translated.summary, ...(translated.tips ?? [])]
        .filter(Boolean)
        .join("\n");
    return new ImperativeError({ ...details, additionalDetails });
}

export default class SshBackend {
    private client?: Promise<ZSshClient>;

    public constructor(private readonly options: IBackendOptions) {}

    public readonly mvs = {
        dataSet: async (filter: string, options: IListOptions = {}): Promise<IZosFilesListResponse> => {
            requireName(filter, "Specify the data set name.");
            rejectOptions(options, ["volume", "recall"], "listing data sets");
            return this.run(options, (client) => listDatasets(client, filter, options));
        },
        allMembers: async (dataSetName: string, options: IListOptions = {}): Promise<IZosFilesListResponse> => {
            requireName(dataSetName, "Specify the data set name.");
            rejectOptions(options, ["volume", "recall"], "listing data set members");
            return this.run(options, (client) => listMembers(client, dataSetName, options));
        },
        resolveAlias: async (aliasName: string, options: IZosFilesOptions = {}): Promise<IZosFilesResponse> => {
            requireName(aliasName, "Specify the data set name.");
            return this.run(options, async (client) => {
                const { targetDsn } = await client.ds.resolveDsAlias({ dsname: aliasName });
                return {
                    success: true,
                    commandResponse: `Alias '${aliasName}' resolved to data set '${targetDsn}'.`,
                    apiResponse: { alias: aliasName, targetDsn },
                };
            });
        },
    };

    public readonly uss = {
        fileList: async (path: string, options: IUssListOptions = {}): Promise<IZosFilesListResponse> => {
            requireName(path, "Specify the USS file name.");
            rejectOptions(
                options,
                ["group", "user", "name", "size", "mtime", "perm", "type", "depth", "filesys", "symlinks"],
                "listing USS files",
            );
            return this.run(options, (client) => listFiles(client, path, options));
        },
    };

    private async run<T>(options: IZosFilesOptions, operation: (client: ZSshClient) => Promise<T>): Promise<T> {
        try {
            return await operation(await this.getClient(options.responseTimeout));
        } catch (error) {
            throw backendError(error);
        }
    }

    private getClient(timeout?: number): Promise<ZSshClient> {
        if (!this.client) {
            const connection = new SshConnection(this.options.params, timeout, (error) => {
                // The error also rejects the request, so the command reports it.
                Logger.getAppLogger().error(error.toString());
            });
            this.client = connection
                .connect()
                .catch((error) => connection.retryWithPassword(error))
                .catch((error) => {
                    this.client = undefined;
                    throw error;
                });
        }
        return this.client;
    }

    public async dispose(): Promise<void> {
        const client = this.client;
        this.client = undefined;
        try {
            (await client)?.dispose();
        } catch (error) {
            throw backendError(error);
        }
    }
}

// Compare the data set name alphabet in EBCDIC order, where digits follow letters.
function atOrAfter(name: string, start: string): boolean {
    const alphabet = ".$-#@ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    for (let i = 0; i < Math.min(name.length, start.length); i++) {
        if (name[i] !== start[i]) return alphabet.indexOf(name[i]) > alphabet.indexOf(start[i]);
    }
    return name.length >= start.length;
}

/** Fetch rows until the requested number is found or the server has no more. */
async function fetchRows<T extends { name: string }>(
    { start, maxLength }: IListOptions,
    fetch: (maxItems: number) => Promise<{ items: T[] }>,
    pageSize = NO_LIMIT,
): Promise<T[]> {
    const limit = maxLength && maxLength > 0 ? maxLength : NO_LIMIT;
    const from = start?.toUpperCase();
    // The server accepts start but ignores it, so rows before it count towards the number of rows to fetch.
    const cap = from ? NO_LIMIT : limit;
    let maxItems = Math.min(limit, pageSize);
    while (true) {
        const { items } = await fetch(maxItems);
        const rows = from ? items.filter((item) => atOrAfter(item.name, from)) : items;
        if (rows.length >= limit || items.length < maxItems || maxItems === cap) return rows.slice(0, limit);
        maxItems = Math.min(maxItems * 2, cap);
    }
}

function listResponse(items: Record<string, unknown>[]): IZosFilesListResponse {
    return { success: true, commandResponse: null, apiResponse: { items, returnedRows: items.length } };
}

async function listDatasets(client: ZSshClient, filter: string, options: IListOptions): Promise<IZosFilesListResponse> {
    const { attributes, start, responseTimeout } = options;
    const rows = await fetchRows(options, (maxItems) =>
        client.ds.listDatasets({ pattern: filter, attributes, start, responseTimeout, maxItems }),
    );
    return listResponse(rows.map((row) => mapDataset(row, attributes)));
}

async function listMembers(client: ZSshClient, dsname: string, options: IListOptions): Promise<IZosFilesListResponse> {
    const { attributes, start, responseTimeout } = options;
    // z/OSMF matches a single character with "%" and the server with "?".
    const pattern = options.pattern?.replaceAll("%", "?");
    const rows = await fetchRows(
        options,
        (maxItems) => client.ds.listDsMembers({ dsname, attributes, pattern, start, responseTimeout, maxItems }),
        MEMBER_PAGE_SIZE,
    );
    return listResponse(rows.map((row) => mapMember(row, attributes)));
}

async function listFiles(client: ZSshClient, path: string, options: IUssListOptions): Promise<IZosFilesListResponse> {
    const { maxLength, responseTimeout } = options;
    // Like z/OSMF, include hidden files and accept a trailing slash.
    const fspath = path.replace(/(?<=.)\/$/, "");
    const { items } = await client.uss.listFiles({ fspath, all: true, long: true, responseTimeout });
    // The server has no limit on the number of files.
    const rows = maxLength && maxLength > 0 ? items.slice(0, maxLength) : items;
    return listResponse(rows.map(mapUssItem));
}
