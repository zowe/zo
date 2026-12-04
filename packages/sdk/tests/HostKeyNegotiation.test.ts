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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeferredPromise } from "@zowe/imperative";
import { SshKnownHosts, SshSession } from "@zowe/zos-uss-for-zowe-sdk";
import { Server, type ServerConnection, Client as Ssh2Client, utils } from "ssh2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../src/ssh-rs";
import * as sshRs from "../src/ssh-rs";
import { Client as NativeClient } from "../src/ssh-rs/Client";
import { SessionContext } from "../src/utils";
import { ZSshClient } from "../src/ZSshClient";
import { ZSshUtils } from "../src/ZSshUtils";

describe.each([
    { transport: "ssh2", createClient: () => new Ssh2Client() },
    { transport: "russh", createClient: () => new NativeClient() },
])("$transport host key negotiation", ({ createClient, transport }) => {
    const rsa = utils.generateKeyPairSync("rsa", { bits: 2048 });
    const ecdsa = utils.generateKeyPairSync("ecdsa", { bits: 256 });
    const rsaKey = Buffer.from(rsa.public.split(" ")[1], "base64");
    const getAlgorithms = SshKnownHosts.getHostKeyAlgorithms.bind(SshKnownHosts);
    const verify = SshKnownHosts.verify.bind(SshKnownHosts);
    const connections = new Set<ServerConnection>();
    const authenticate = vi.fn();
    let server: Server;
    let directory: string;
    let knownHosts: string;
    let port: number;
    let client: Client;

    beforeAll(async () => {
        directory = mkdtempSync(join(tmpdir(), "zrs-host-key-"));
        knownHosts = join(directory, "known_hosts");
        server = new Server(
            {
                hostKeys: [ecdsa.private, rsa.private],
                algorithms: { serverHostKey: ["ecdsa-sha2-nistp256", "rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"] },
            },
            (connection) => {
                connections.add(connection);
                connection.on("close", () => connections.delete(connection));
                connection.on("error", () => {});
                connection.on("authentication", (context) => {
                    authenticate();
                    context.accept();
                });
            },
        );
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        port = (server.address() as AddressInfo).port;
    });

    beforeEach(() => {
        writeFileSync(knownHosts, "");
        vi.spyOn(SshKnownHosts, "getHostKeyAlgorithms").mockImplementation((host, port) =>
            getAlgorithms(host, port, knownHosts),
        );
        vi.spyOn(SshKnownHosts, "verify").mockImplementation((host, key, port) => verify(host, key, port, knownHosts));
        client = createClient();
    });

    afterEach(() => {
        client.end();
        for (const connection of connections) {
            connection.end();
        }
    });

    afterAll(async () => {
        try {
            if (server) {
                await new Promise<void>((resolve) => server.close(() => resolve()));
            }
        } finally {
            if (directory) {
                rmSync(directory, { recursive: true, force: true });
            }
        }
    });

    const connect = (session: SshSession) =>
        new Promise<void>((resolve, reject) => {
            client.once("ready", resolve);
            client.once("error", reject);
            client.connect(ZSshUtils.buildSshConfig(session));
        });

    it.each(["profile pin", "known_hosts"])("negotiates the trusted RSA key from %s", async (trust) => {
        const session = new SshSession({ hostname: "127.0.0.1", port, user: "testuser", password: "test-password" });
        session.hostKeyVerifier = vi.fn().mockResolvedValue(false);
        if (trust === "profile pin") {
            session.ISshSession.hostKey = rsaKey.toString("base64");
        } else {
            writeFileSync(knownHosts, `[127.0.0.1]:${port} ${rsa.public}\n`);
        }

        await connect(session);

        expect(SshKnownHosts.verify).toHaveBeenCalledWith("127.0.0.1", rsaKey, port);
        expect(ZSshUtils.isHostVerified(session)).toBe(true);
        expect(session.hostKeyVerifier).not.toHaveBeenCalled();
        expect(authenticate).toHaveBeenCalled();
    });

    it("rejects a different key of the trusted algorithm before authentication", async () => {
        const differentRsa = utils.generateKeyPairSync("rsa", { bits: 2048 });
        writeFileSync(knownHosts, `[127.0.0.1]:${port} ${differentRsa.public}\n`);
        const session = new SshSession({ hostname: "127.0.0.1", port, user: "testuser", password: "test-password" });

        await expect(connect(session)).rejects.toBeInstanceOf(Error);

        expect(SshKnownHosts.verify).toHaveBeenCalledWith("127.0.0.1", rsaKey, port);
        expect(ZSshUtils.isHostVerified(session)).toBe(false);
        expect(authenticate).not.toHaveBeenCalled();
    });

    it("cancels pending approval when server startup times out", async () => {
        const approval = new DeferredPromise<boolean>();
        const save = vi.fn();
        const checking = new DeferredPromise<void>();
        const confirm = vi.fn(() => {
            checking.resolve();
            return approval.promise;
        });
        const session = ZSshUtils.buildSession(
            { host: "127.0.0.1", port, user: "testuser", password: "test-password" },
            { confirm, save },
        );
        const emit = vi.spyOn(client, "emit");
        const factory = vi.spyOn(sshRs, "createClient").mockReturnValue(client);
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
            const connecting = ZSshClient.create(session, {
                useNativeSsh: client instanceof NativeClient,
                serverStartupTimeout: 5,
            });
            const rejected = expect(connecting).rejects.toMatchObject({ errorCode: "ESERVERSTARTUPTIMEOUT" });
            await checking.promise;
            await vi.advanceTimersByTimeAsync(5000);
            await rejected;
            vi.useRealTimers();

            // Closing must release the handshake even while the application's approval is unresolved.
            await vi.waitFor(() => expect(connections.size).toBe(0));
            approval.resolve(true);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(factory).toHaveBeenCalledWith(client instanceof NativeClient);
            expect(confirm).toHaveBeenCalledOnce();
            expect(save).not.toHaveBeenCalled();
            expect(session.ISshSession.hostKey).toBeUndefined();
            expect(ZSshUtils.isHostVerified(session)).toBe(false);
            expect(authenticate).not.toHaveBeenCalled();
            expect(emit).not.toHaveBeenCalledWith("handshake");
            expect(emit).not.toHaveBeenCalledWith("ready");
            expect(emit).not.toHaveBeenCalledWith("error", expect.anything());
        } finally {
            vi.useRealTimers();
            approval.resolve(false);
        }
    });

    it.runIf(transport === "ssh2")("closes a disposed session while host key approval is pending", async () => {
        const approval = new DeferredPromise<boolean>();
        const checking = new DeferredPromise<void>();
        const save = vi.fn();
        const session = ZSshUtils.buildSession(
            { host: "127.0.0.1", port, user: "testuser", password: "test-password" },
            {
                confirm: () => {
                    checking.resolve();
                    return approval.promise;
                },
                save,
            },
        );
        using context = new SessionContext(session);
        try {
            const rejected = expect(context.getSsh()).rejects.toThrow("SSH connection was disposed");
            await checking.promise;
            expect(connections.size).toBe(1);
            context[Symbol.dispose]();

            await rejected;
            await vi.waitFor(() => expect(connections.size).toBe(0));
            approval.resolve(true);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(save).not.toHaveBeenCalled();
            expect(session.ISshSession.hostKey).toBeUndefined();
            expect(ZSshUtils.isHostVerified(session)).toBe(false);
            expect(authenticate).not.toHaveBeenCalled();
        } finally {
            approval.resolve(false);
        }
    });
});
