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

import { EventEmitter } from "node:events";
import {
    type AgentConnectionSpec,
    type AuthenticatedSSHClient,
    type AuthFailure,
    getSupportedKeyTypes,
    KeyPair,
    SSHClient,
    type SshPublicKey,
    SshTransport,
} from "russh";
import type { Subscription } from "rxjs";
import type { ConnectConfig } from "ssh2";
import { ClientChannel } from "./ClientChannel";
import { hostVerificationSignal, runHostVerifier } from "./hostVerifier";

type DebugFn = (message: string) => void;
const noop: DebugFn = () => {};

export class Client extends EventEmitter {
    private static readonly DEFAULT_CONNECT_TIMEOUT_MS = 30e3;
    private sshClient: AuthenticatedSSHClient | null = null;
    private pendingClient: SSHClient | null = null;
    private disconnectSub: Subscription | null = null;
    private readonly closeController = new AbortController();
    private closed = false;
    private debug: DebugFn = noop;

    public connect(config: ConnectConfig): void {
        if (this.closed) {
            throw new Error("Cannot reuse a closed SSH client — create a new instance");
        }
        this.debug = config.debug ?? noop;
        this.connectAsync(config).catch((err) => {
            if (!this.closed) this.emit("error", err);
        });
    }

    public exec(command: string, callback: (err: Error | undefined, channel: ClientChannel) => void): void {
        if (!this.sshClient) {
            callback(new Error("Not connected"), undefined!);
            return;
        }
        this.execAsync(command)
            .then((ch) => callback(undefined, ch))
            .catch((err) => callback(err, undefined!));
    }

    public end(): void {
        this.debug("russh: end() called, disconnecting");
        this.cleanup();
        this.emitClose();
    }

    private cleanup(): void {
        this.disconnectSub?.unsubscribe();
        this.disconnectSub = null;
        const client = this.sshClient;
        this.sshClient = null;
        const pendingClient = this.pendingClient;
        this.pendingClient = null;
        pendingClient?.disconnect().catch(() => {});
        if (client) {
            client.disconnect().catch(() => {});
        }
    }

    private emitClose(): void {
        if (this.closed) return;
        this.closed = true;
        this.closeController.abort();
        this.debug("russh: emitting close");
        this.emit("close");
    }

    private async connectAsync(config: ConnectConfig): Promise<void> {
        const hostKeyAlgorithms = Client.getHostKeyAlgorithms(config);
        const address = `${config.host ?? "localhost"}:${config.port ?? 22}`;
        this.debug(`russh: opening TCP connection to ${address}`);
        const transport = await this.openTransport(address, config.readyTimeout);
        if (this.closed) return;

        this.debug("russh: starting SSH handshake");
        const unauthClient = await SSHClient.connect(
            transport,
            async (key: SshPublicKey) => {
                this.debug(`russh: server key ${key.algorithm()} fingerprint=${key.fingerprint()}`);
                return this.verifyHostKey(key, config);
            },
            {
                preferred: hostKeyAlgorithms ? { key: hostKeyAlgorithms } : undefined,
                connectionTimeoutSeconds: (config.readyTimeout ?? Client.DEFAULT_CONNECT_TIMEOUT_MS) / 1000,
                keepaliveIntervalSeconds:
                    config.keepaliveInterval != null ? config.keepaliveInterval / 1000 : undefined,
                keepaliveCountMax: config.keepaliveCountMax,
            },
        );
        if (this.closed) {
            unauthClient.disconnect().catch(() => {});
            return;
        }
        this.pendingClient = unauthClient;
        this.debug("russh: SSH handshake complete");

        this.disconnectSub = unauthClient.disconnect$.subscribe(() => {
            this.debug("russh: disconnect event received from server");
            this.cleanup();
            this.emitClose();
        });
        this.emit("handshake");
        if (this.closed) return;

        let authClient: AuthenticatedSSHClient;
        try {
            const username = config.username ?? "root";
            authClient = await this.authenticate(unauthClient, username, config);
        } catch (err) {
            this.debug("russh: post-handshake error, tearing down connection");
            this.cleanup();
            throw err;
        }

        this.pendingClient = null;
        if (this.closed) {
            authClient.disconnect().catch(() => {});
            return;
        }
        this.sshClient = authClient;
        this.debug("russh: emitting ready");
        this.emit("ready");
    }

    private static getHostKeyAlgorithms(config: ConnectConfig): string[] | undefined {
        if (config.algorithms?.serverHostKey == null) {
            return undefined;
        }
        // Keep ssh2's preference order for shared defaults, then allow native-only keys in modifiers and pins.
        const { generateAlgorithmList } = require("ssh2/lib/utils");
        const { DEFAULT_SERVER_HOST_KEY } = require("ssh2/lib/protocol/constants");
        const supported = getSupportedKeyTypes();
        const defaults = (DEFAULT_SERVER_HOST_KEY as string[]).filter((key) => supported.includes(key));
        const ordered = [...new Set([...defaults, ...supported])];
        return generateAlgorithmList(config.algorithms.serverHostKey, defaults, ordered);
    }

    private verifyHostKey(key: SshPublicKey, config: ConnectConfig): Promise<boolean> {
        if (this.closed || config.hostVerifier == null) {
            return Promise.resolve(false);
        }
        return new Promise<boolean>((resolve, reject) => {
            const signal = this.closeController.signal;
            const cancel = () => verify(false);
            const verify = (valid: boolean) => {
                signal.removeEventListener("abort", cancel);
                resolve(valid === true && !this.closed);
            };
            signal.addEventListener("abort", cancel, { once: true });
            try {
                hostVerificationSignal.run(signal, runHostVerifier, config, Buffer.from(key.bytes()), verify);
            } catch (error) {
                signal.removeEventListener("abort", cancel);
                reject(error);
            }
        });
    }

    /**
     * Opens the TCP transport with a timeout so a stalled connection attempt cannot
     * hang the client indefinitely. Falls back to `readyTimeout` when configured.
     */
    private async openTransport(address: string, readyTimeout?: number): Promise<SshTransport> {
        const timeoutMs = readyTimeout ?? Client.DEFAULT_CONNECT_TIMEOUT_MS;
        let timeoutId: NodeJS.Timeout;
        const signal = this.closeController.signal;
        let cancel: () => void;
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
            cancel = () => reject(new Error("SSH client closed while opening TCP connection"));
            signal.addEventListener("abort", cancel, { once: true });
            timeoutId = setTimeout(
                () => reject(new Error(`Timed out opening TCP connection to ${address}`)),
                timeoutMs,
            );
        });
        try {
            const socketPromise = SshTransport.newSocket(address);
            // Avoid unhandled rejection if the socket settles after the timeout wins
            socketPromise.catch(() => {});
            return await Promise.race([socketPromise, timeoutPromise]);
        } finally {
            clearTimeout(timeoutId!);
            signal.removeEventListener("abort", cancel!);
        }
    }

    private async authenticate(
        unauthClient: SSHClient,
        username: string,
        config: ConnectConfig,
    ): Promise<AuthenticatedSSHClient> {
        // Checked first: an explicitly configured agent is a deliberate override of
        // whatever privateKey/password a session also carries, not a fallback.
        if (typeof config.agent === "string") {
            this.debug(`russh: authenticating with agent for ${username}`);
            const result = await unauthClient.authenticateWithAgent(username, Client.resolveAgentSpec(config.agent));
            return this.assertAuthSuccess(result, "Agent");
        }

        if (config.privateKey) {
            this.debug(`russh: authenticating with public key for ${username}`);
            const keyData =
                typeof config.privateKey === "string"
                    ? config.privateKey
                    : Buffer.from(config.privateKey).toString("utf-8");
            const passphrase = typeof config.passphrase === "string" ? config.passphrase : undefined;
            const keyPair = await KeyPair.parse(keyData, passphrase);
            if (this.closed) throw new Error("SSH client closed before authentication");

            const result = await unauthClient.authenticateWithKeyPair(username, keyPair, null);
            return this.assertAuthSuccess(result, "Public key");
        }

        if (config.password) {
            this.debug(`russh: authenticating with password for ${username}`);
            const result = await unauthClient.authenticateWithPassword(username, config.password);
            return this.assertAuthSuccess(result, "Password");
        }

        throw new Error("No authentication method available: provide agent, privateKey, or password");
    }

    /**
     * Maps an ssh2-style `agent` string to a russh connection spec, following the same
     * convention as ssh2's own `agent` option: `"pageant"` selects Pageant, otherwise the
     * value is a socket path on POSIX or a named pipe path on Windows.
     */
    private static resolveAgentSpec(agent: string): AgentConnectionSpec {
        if (agent === "pageant") {
            return { kind: "pageant" };
        }
        return process.platform === "win32"
            ? { kind: "named-pipe", path: agent }
            : { kind: "unix-socket", path: agent };
    }

    private assertAuthSuccess(result: AuthenticatedSSHClient | AuthFailure, method: string): AuthenticatedSSHClient {
        if ("remainingMethods" in result) {
            const remaining = (result as AuthFailure).remainingMethods.join(", ");
            throw Object.assign(new Error(`${method} authentication failed. Remaining methods: ${remaining}`), {
                level: "client-authentication",
            });
        }
        this.debug(`russh: ${method.toLowerCase()} authentication succeeded`);
        return result as AuthenticatedSSHClient;
    }

    private async execAsync(command: string): Promise<ClientChannel> {
        this.debug(`russh: opening channel for exec: ${command}`);
        const newCh = await this.sshClient!.openSessionChannel();
        const channel = await this.sshClient!.activateChannel(newCh);
        await channel.requestExec(command);
        this.debug(`russh: [ch ${channel.id}] exec channel opened`);
        return new ClientChannel(channel, this.debug);
    }
}
