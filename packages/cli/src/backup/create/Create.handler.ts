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

export default class CreateBackupHandler extends SshBaseHandler {
    public async processWithClient(
        params: IHandlerParameters,
        client: ZSshClient,
    ): Promise<backup.CreateBackupResponse> {
        const { localFile, resources, volume, jobCard, primarySpace, secondarySpace } = params.arguments;
        const response = await BackupUtils.backupToFile(client, resources, localFile, {
            volume,
            jobCard,
            primarySpace,
            secondarySpace,
        });

        const message = `Backup of ${response.resourceCount} resource(s) saved to ${localFile}`;
        params.response.data.setMessage(message);
        params.response.data.setObj(response);
        params.response.console.log(message);
        return response;
    }
}
