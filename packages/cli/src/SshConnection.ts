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

import { type IHandlerParameters, TextUtils } from "@zowe/imperative";
import { type ISshSession, SshSession } from "@zowe/zos-uss-for-zowe-sdk";
import { type ClientOptions, SshAuthenticationError, ZSshClient, ZSshUtils } from "@zowe/zowex-for-zowe-sdk";

export class SshConnection {
    private readonly session: SshSession;
    private readonly options: ClientOptions;

    public constructor(
        private readonly params: IHandlerParameters,
        timeout: number | undefined = params.arguments.responseTimeout,
        onError?: ClientOptions["onError"],
    ) {
        this.session = ZSshUtils.buildSession(params.arguments);
        this.options = {
            numWorkers: 1,
            requestTimeout: timeout,
            responseTimeout: timeout,
            serverPath: params.arguments.serverPath,
            ...(onError && { onError }),
        };
    }

    public async connect(): Promise<ZSshClient> {
        return ZSshClient.create(this.session, this.options);
    }

    public async retryWithPassword(error: unknown): Promise<ZSshClient> {
        if (
            !(error instanceof SshAuthenticationError) ||
            !ZSshUtils.isHostVerified(this.session) ||
            !this.session.ISshSession.privateKey
        ) {
            throw error;
        }
        this.params.response.console.log(
            TextUtils.chalk.yellow("Private key authentication failed. Falling back to password authentication..."),
        );
        const password = await this.promptForPassword(this.params, this.session);
        if (!password) {
            throw error;
        }
        return ZSshClient.create(this.createPasswordSession(this.session, password), this.options);
    }

    /**
     * Prompts the user for a password with retry logic
     */
    private async promptForPassword(
        commandParameters: IHandlerParameters,
        session: SshSession,
    ): Promise<string | undefined> {
        for (let attempts = 0; attempts < 3; attempts++) {
            const password = await commandParameters.response.console.prompt(
                `${session.ISshSession.user}@${session.ISshSession.hostname}'s password: `,
                { hideText: true },
            );

            if (!password) {
                return undefined; // User cancelled
            }

            // Test the password by attempting a connection
            const testSession = this.createPasswordSession(session, password);
            try {
                using _testClient = await ZSshClient.create(testSession, this.options);
                // If we get here, the password is valid
                return password;
            } catch (error) {
                if (!(error instanceof SshAuthenticationError) || !ZSshUtils.isHostVerified(testSession)) {
                    throw error;
                }
                const errorMessage = `${error}`;
                if (errorMessage.includes("FOTS1668")) {
                    commandParameters.response.console.error("Password expired on target system");
                    return undefined;
                }
                commandParameters.response.console.error(`Password authentication failed (${attempts + 1}/3)`);
                if (attempts === 2) {
                    return undefined; // Max attempts reached
                }
            }
        }
        return undefined;
    }

    /**
     * Creates a new session with password authentication, disabling private key and agent
     */
    private createPasswordSession(originalSession: SshSession, password: string): SshSession {
        const newSessionConfig: ISshSession = {
            ...originalSession.ISshSession,
            password,
            privateKey: undefined as string | undefined,
            keyPassphrase: undefined as string | undefined,
            identityAgent: undefined as string | undefined,
        };
        const session = new SshSession(newSessionConfig);
        session.hostKeyVerifier = originalSession.hostKeyVerifier;
        return session;
    }
}
