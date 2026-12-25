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
import type { Dataset, ZSshClient } from "@zowe/zowex-for-zowe-sdk";
import { translateCliError } from "../CliErrorUtils";
import { SshConnection } from "../SshConnection";
import type { IBackendOptions, IListOptions, IZosFilesResponse } from "./types";

// The server returns only 1000 data sets unless a limit is given. z/OSMF returns all of them.
const NO_LIMIT = 2 ** 31 - 1;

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

function backendError(cause: unknown): ImperativeError {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    const translated = translateCliError(error);
    const details =
        error instanceof ImperativeError
            ? error.details
            : { msg: error.message, errorCode: (error as NodeJS.ErrnoException).code, causeErrors: error };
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
        dataSet: async (filter: string, options: IListOptions = {}): Promise<IZosFilesResponse> => {
            if (!filter) {
                throw new ImperativeError({ msg: "Specify the data set name." });
            }
            for (const option of ["volume", "recall"] as const) {
                if (options[option] != null) {
                    throw new ImperativeError({
                        msg: `The SSH backend does not support the "${option}" option for listing data sets.`,
                        errorCode: "BACKEND_OPTION_NOT_SUPPORTED",
                    });
                }
            }
            try {
                const client = await this.getClient(options.responseTimeout);
                return await listDatasets(client, filter, options);
            } catch (error) {
                throw backendError(error);
            }
        },
    };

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

async function listDatasets(client: ZSshClient, filter: string, options: IListOptions): Promise<IZosFilesResponse> {
    const { attributes, start, responseTimeout, maxLength } = options;
    const limit = maxLength && maxLength > 0 ? maxLength : NO_LIMIT;
    const request = { pattern: filter, attributes, start, responseTimeout, maxItems: limit };
    let response = await client.ds.listDatasets(request);
    let rows = response.items;
    if (start) {
        // Native list accepts start but ignores it. Grow the prefix if the cap hides the requested page.
        let fetched = limit;
        const from = start.toUpperCase();
        rows = rows.filter((row) => atOrAfter(row.name, from));
        while (rows.length < limit && response.items.length === fetched) {
            fetched = Math.min(fetched * 2, NO_LIMIT);
            response = await client.ds.listDatasets({ ...request, maxItems: fetched });
            rows = response.items.filter((row) => atOrAfter(row.name, from));
        }
        rows = rows.slice(0, limit);
    }
    const items = rows.map((row) => mapDataset(row, attributes));
    return { success: true, commandResponse: null, apiResponse: { items, returnedRows: items.length } };
}
