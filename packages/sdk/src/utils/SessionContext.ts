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

import type { ISshSession, SshSession } from "@zowe/zos-uss-for-zowe-sdk";
import { type Config, NodeSSH } from "node-ssh";
import { ZSshUtils } from "../ZSshUtils";

export class SessionContext implements Disposable {
    private sshConn?: NodeSSH;
    private connectPromise?: Promise<NodeSSH>;
    private connectionLifetime?: AbortController;

    constructor(private readonly session: SshSession) {}

    public [Symbol.dispose](): void {
        const ssh = this.sshConn;
        const lifetime = this.connectionLifetime;
        const connecting = this.connectPromise != null;
        this.sshConn = undefined;
        this.connectionLifetime = undefined;
        this.connectPromise = undefined;

        lifetime?.abort(new Error("SSH connection was disposed before it finished connecting"));
        if (connecting) ssh?.connection?.destroy();
        ssh?.dispose();
    }

    public get ISshSession(): ISshSession {
        return this.session.ISshSession;
    }

    public async getSsh(): Promise<NodeSSH> {
        if (this.connectPromise != null) return this.connectPromise;
        if (this.sshConn?.isConnected()) return this.sshConn;

        this[Symbol.dispose]();
        const ssh = new NodeSSH();
        const lifetime = new AbortController();
        this.sshConn = ssh;
        this.connectionLifetime = lifetime;
        this.connectPromise = this.connect(ssh, lifetime);
        return this.connectPromise;
    }

    private async connect(ssh: NodeSSH, lifetime: AbortController): Promise<NodeSSH> {
        const { signal } = lifetime;
        let onAbort: () => void;
        const canceled = new Promise<never>((_resolve, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
        });

        try {
            const connecting = Promise.resolve().then(() => {
                signal.throwIfAborted();
                return ssh.connect(ZSshUtils.buildSshConfig(this.session, undefined, signal) as Config);
            });
            await Promise.race([connecting, canceled]);
            signal.throwIfAborted();
            return ssh;
        } catch (error) {
            if (this.connectionLifetime === lifetime) this[Symbol.dispose]();
            throw error;
        } finally {
            signal.removeEventListener("abort", onAbort);
            if (this.connectionLifetime === lifetime) this.connectPromise = undefined;
        }
    }
}
