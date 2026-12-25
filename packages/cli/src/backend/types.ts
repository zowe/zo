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

import type { IHandlerParameters } from "@zowe/imperative";

// Replace these local contracts with @zowe/backend-for-zowe-sdk and @zowe/zos-files-for-zowe-sdk once published.
export interface IBackendOptions {
    params: IHandlerParameters;
    profileName?: string;
}

export interface IZosFilesOptions {
    responseTimeout?: number;
    tsoAccount?: string;
    tsoProcedure?: string;
}

export interface IListOptions extends IZosFilesOptions {
    attributes?: boolean;
    maxLength?: number;
    pattern?: string;
    start?: string;
    volume?: string;
    recall?: string;
}

export interface IUssListOptions extends IZosFilesOptions {
    maxLength?: number;
    group?: string | number;
    user?: string | number;
    name?: string;
    size?: string | number;
    mtime?: string | number;
    perm?: string;
    type?: string;
    depth?: number;
    filesys?: boolean;
    symlinks?: boolean;
}

export interface IZosFilesResponse {
    success: boolean;
    commandResponse: string | null;
    apiResponse?: unknown;
}

export interface IZosFilesListResponse extends IZosFilesResponse {
    apiResponse: {
        items: Record<string, unknown>[];
        returnedRows: number;
    };
}
