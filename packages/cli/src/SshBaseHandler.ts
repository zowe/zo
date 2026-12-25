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

import type { ICommandHandler, IHandlerParameters } from "@zowe/imperative";
import {
    type CommandResponse,
    type ISshErrorDefinition,
    SshAuthenticationError,
    type ZSshClient,
} from "@zowe/zowex-for-zowe-sdk";
import { translateCliError } from "./CliErrorUtils";
import { SshConnection } from "./SshConnection";

export abstract class SshBaseHandler implements ICommandHandler {
    public async process(commandParameters: IHandlerParameters) {
        const connection = new SshConnection(commandParameters);
        const run = async (connectionPromise: Promise<ZSshClient>) => {
            using client = await connectionPromise;
            const response = await this.processWithClient(commandParameters, client);
            commandParameters.response.progress.endBar();
            commandParameters.response.data.setObj(response);
        };

        try {
            await run(connection.connect());
        } catch (error) {
            const translatedError = error instanceof SshAuthenticationError ? error : translateCliError(error as Error);
            if ("summary" in translatedError) {
                commandParameters.response.data.setExitCode(1);
                SshBaseHandler.logTranslatedError(commandParameters, translatedError);
                return;
            }
            await run(connection.retryWithPassword(error));
        }
    }

    public abstract processWithClient(
        commandParameters: IHandlerParameters,
        client: ZSshClient,
    ): Promise<CommandResponse>;

    /**
     * Logs a translated error with tips and resources to the console.
     * @param commandParameters The handler parameters
     * @param errorDef The translated error definition
     */
    public static logTranslatedError(commandParameters: IHandlerParameters, errorDef: ISshErrorDefinition): void {
        commandParameters.response.console.log(errorDef.summary);

        if (errorDef.tips) {
            commandParameters.response.console.log("\nTips:");
            errorDef.tips.forEach((tip) => {
                commandParameters.response.console.log(`- ${tip}`);
            });
        }

        if (errorDef.resources) {
            commandParameters.response.console.log("\nResources:");
            errorDef.resources.forEach((resource) => {
                commandParameters.response.console.log(`- ${resource.title}: ${resource.href}`);
            });
        }
    }
}
