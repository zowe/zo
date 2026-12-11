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
import { BackupUtils, type backup, type ZSshClient } from "@zowe/zowex-for-zowe-sdk";
import { SshBaseHandler } from "../../SshBaseHandler";

export default class RestoreBackupHandler extends SshBaseHandler {
    public async processWithClient(
        params: IHandlerParameters,
        client: ZSshClient,
    ): Promise<backup.RestoreBackupResponse> {
        const { localFile, volume, jobCard, replace, catalog, rename } = params.arguments;
        const response = await BackupUtils.restoreFromFile(client, localFile, {
            volume,
            jobCard,
            replace,
            catalog,
            rename,
        });

        const message = `Restore of ${response.resourceCount} resource(s) from ${localFile} completed`;
        params.response.data.setMessage(message);
        params.response.data.setObj(response);
        params.response.console.log(message);
        return response;
    }
}
