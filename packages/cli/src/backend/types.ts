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

export interface IListOptions {
    attributes?: boolean;
    maxLength?: number;
    start?: string;
    responseTimeout?: number;
    volume?: string;
    recall?: string;
    tsoAccount?: string;
    tsoProcedure?: string;
}

export interface IZosFilesResponse {
    success: boolean;
    commandResponse: null;
    apiResponse: {
        items: Record<string, string>[];
        returnedRows: number;
    };
}
