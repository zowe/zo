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

import { DeferredPromise } from "@zowe/imperative";
import { SshKnownHosts } from "@zowe/zos-uss-for-zowe-sdk";
import { KeyPair, SSHClient, SshTransport } from "russh";
import { Subject } from "rxjs";
import type { ConnectConfig } from "ssh2";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "../../src/ssh-rs/Client";
import { ClientChannel } from "../../src/ssh-rs/ClientChannel";
import { ZSshUtils } from "../../src/ZSshUtils";

vi.mock("russh", () => {
    return {
        getSupportedKeyTypes: () => [
            "ssh-rsa",
            "rsa-sha2-256",
            "rsa-sha2-512",
            "ssh-ed25519",
            "sk-ssh-ed25519@openssh.com",
        ],
        SSHClient: {
            connect: vi.fn(),
        },
        SshTransport: {
            newSocket: vi.fn(),
        },
        KeyPair: {
            parse: vi.fn(),
        },
    };
});

describe("Client", () => {
    let mockTransport: any;
    let mockUnauthClient: any;
    let mockAuthClient: any;

    beforeEach(() => {
        vi.clearAllMocks();

        mockTransport = {};
        vi.spyOn(SshTransport, "newSocket").mockResolvedValue(mockTransport);

        mockUnauthClient = {
            disconnect$: new Subject<void>(),
            disconnect: vi.fn().mockResolvedValue(undefined),
            authenticateWithKeyPair: vi.fn(),
            authenticateWithPassword: vi.fn(),
            authenticateWithAgent: vi.fn(),
        };
        vi.spyOn(SSHClient, "connect").mockResolvedValue(mockUnauthClient);

        mockAuthClient = {
            disconnect: vi.fn().mockResolvedValue(undefined),
            openSessionChannel: vi.fn().mockResolvedValue({ id: 1 }),
            activateChannel: vi.fn().mockResolvedValue({
                id: 1,
                requestExec: vi.fn().mockResolvedValue(undefined),
                data$: new Subject(),
                extendedData$: new Subject(),
                eof$: new Subject(),
                closed$: new Subject(),
            }),
        };
    });

    const createAndConnectClient = async (options?: any) => {
        const client = new Client();
        mockUnauthClient.authenticateWithPassword.mockResolvedValue(mockAuthClient);
        await new Promise<void>((resolve) => {
            client.on("ready", resolve);
            client.connect({ password: "pwd", ...options });
        });
        return client;
    };

    it("should throw error if attempting to connect a closed client", () => {
        const client = new Client();
        (client as any).closed = true;
        expect(() => client.connect({})).toThrow("Cannot reuse a closed SSH client — create a new instance");
    });

    it("should connect using password authentication successfully", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithPassword.mockResolvedValue(mockAuthClient);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        const debugMock = vi.fn();
        client.connect({
            host: "test-host",
            port: 22,
            username: "user",
            password: "pwd",
            debug: debugMock,
            readyTimeout: 15000,
            keepaliveInterval: 5000,
            hostVerifier: (key) => key.equals(Buffer.from("server-key")),
        });

        await readyPromise;
        expect(SshTransport.newSocket).toHaveBeenCalledWith("test-host:22");
        expect(SSHClient.connect).toHaveBeenCalled();
        expect(mockUnauthClient.authenticateWithPassword).toHaveBeenCalledWith("user", "pwd");

        // Execute and verify the host key check callback for full coverage
        const connectCall = vi.mocked(SSHClient.connect).mock.calls[0];
        const verifyCallback = connectCall[1];
        const mockKey = {
            algorithm: () => "ssh-ed25519",
            fingerprint: () => "SHA256:fingerprint_data",
            bytes: () => Buffer.from("server-key"),
        };
        const result = await verifyCallback(mockKey as any);
        expect(result).toBe(true);
        expect(debugMock).toHaveBeenCalledWith("russh: server key ssh-ed25519 fingerprint=SHA256:fingerprint_data");
    });

    describe("host key algorithm negotiation", () => {
        it("leaves native preferences unset when no override is provided", async () => {
            const client = await createAndConnectClient();
            expect(vi.mocked(SSHClient.connect).mock.calls[0][2]?.preferred).toBeUndefined();
            client.end();
        });

        it("forwards pinned RSA algorithms in SHA-2 preference order", async () => {
            const algorithms = ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"];
            const client = await createAndConnectClient({ algorithms: { serverHostKey: algorithms } });
            expect(vi.mocked(SSHClient.connect).mock.calls[0][2]?.preferred?.key).toEqual(algorithms);
            client.end();
        });

        it("negotiates a native-only host key from a pin or known_hosts preference", async () => {
            const key = "sk-ssh-ed25519@openssh.com";
            const match = /^sk-ssh-ed25519@openssh\.com$/;
            for (const serverHostKey of [[key], { remove: match, prepend: match }]) {
                const client = await createAndConnectClient({ algorithms: { serverHostKey } });
                const keys = vi.mocked(SSHClient.connect).mock.lastCall?.[2]?.preferred?.key;
                expect(keys?.[0]).toBe(key);
                expect(keys).not.toContain("ecdsa-sha2-nistp256");
                client.end();
            }
        });

        it("moves known_hosts algorithms ahead of defaults and ignores unsupported matches", async () => {
            const pattern = /^(?:rsa-sha2-512|rsa-sha2-256|ssh-rsa|unsupported-key)$/;
            const client = await createAndConnectClient({
                algorithms: { serverHostKey: { remove: pattern, prepend: pattern } },
            });
            const algorithms = vi.mocked(SSHClient.connect).mock.calls[0][2]?.preferred?.key;
            expect(algorithms?.slice(0, 3)).toEqual(["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"]);
            expect(algorithms).toContain("ssh-ed25519");
            expect(algorithms).not.toContain("unsupported-key");
            expect(new Set(algorithms).size).toBe(algorithms?.length);
            client.end();
        });
    });

    describe("connection cancellation", () => {
        it.each(["TCP", "handshake"])("does not resume after closing during %s setup", async (stage) => {
            const client = new Client();
            const pending = new DeferredPromise<any>();
            const started = new DeferredPromise<void>();
            const operation = stage === "TCP" ? SshTransport.newSocket : SSHClient.connect;
            vi.mocked(operation).mockImplementation(() => {
                started.resolve();
                return pending.promise;
            });
            const handshake = vi.fn();
            const ready = vi.fn();
            client.on("handshake", handshake);
            client.on("ready", ready);
            client.connect({ password: "pwd" });
            await started.promise;

            client.end();
            pending.resolve(stage === "TCP" ? mockTransport : mockUnauthClient);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(handshake).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
            expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
            if (stage === "TCP") {
                expect(SSHClient.connect).not.toHaveBeenCalled();
            } else {
                expect(mockUnauthClient.disconnect).toHaveBeenCalledOnce();
            }
        });

        it("disconnects without authenticating when a handshake listener closes the client", async () => {
            const client = new Client();
            client.on("handshake", () => client.end());
            client.connect({ password: "pwd" });
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(mockUnauthClient.disconnect).toHaveBeenCalledOnce();
            expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
        });

        it("does not send a private key when parsing finishes after close", async () => {
            const client = new Client();
            const parsing = new DeferredPromise<void>();
            const key = new DeferredPromise<KeyPair>();
            vi.mocked(KeyPair.parse).mockImplementation(() => {
                parsing.resolve();
                return key.promise;
            });
            client.connect({ privateKey: "private-key" });
            await parsing.promise;

            client.end();
            key.resolve({} as KeyPair);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(mockUnauthClient.disconnect).toHaveBeenCalledOnce();
            expect(mockUnauthClient.authenticateWithKeyPair).not.toHaveBeenCalled();
        });

        it.each(["resolve", "reject"])("cleans up when authentication settles with %s after close", async (outcome) => {
            const client = new Client();
            const authenticating = new DeferredPromise<void>();
            const authentication = new DeferredPromise<any>();
            mockUnauthClient.authenticateWithPassword.mockImplementation(() => {
                authenticating.resolve();
                return authentication.promise;
            });
            const ready = vi.fn();
            const close = vi.fn();
            client.on("ready", ready);
            client.on("close", close);
            client.connect({ password: "pwd" });
            await authenticating.promise;

            mockUnauthClient.disconnect$.next();
            if (outcome === "resolve") authentication.resolve(mockAuthClient);
            else authentication.reject(new Error("Connection lost"));
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(mockUnauthClient.disconnect).toHaveBeenCalledOnce();
            if (outcome === "resolve") expect(mockAuthClient.disconnect).toHaveBeenCalledOnce();
            expect(ready).not.toHaveBeenCalled();
            expect(close).toHaveBeenCalledOnce();
        });
    });

    describe("host key validation before authentication", () => {
        const rawKey = Buffer.from("server-key");
        const key = {
            algorithm: () => "ssh-ed25519",
            fingerprint: () => "SHA256:fingerprint_data",
            bytes: () => rawKey,
        };

        beforeEach(() => {
            vi.mocked(SSHClient.connect).mockImplementation(async (_transport, verify) => {
                if (!(await verify(key as any))) {
                    throw new Error("Host key verification failed");
                }
                return mockUnauthClient;
            });
        });

        it.each([
            { name: "missing verifier", config: {} },
            { name: "rejected key", config: { hostVerifier: () => false } },
            { name: "asynchronously rejected key", config: { hostVerifier: (_key, cb) => cb(false) } },
            {
                name: "verifier error",
                config: {
                    hostVerifier: () => {
                        throw new Error("verification error");
                    },
                },
            },
        ] satisfies { name: string; config: ConnectConfig }[])(
            "rejects $name before sending credentials",
            async ({ config }) => {
                const client = new Client();
                const error = new Promise<Error>((resolve) => client.once("error", resolve));
                client.connect({ password: "pwd", ...config });
                expect(await error).toBeInstanceOf(Error);
                expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
                expect(mockUnauthClient.authenticateWithKeyPair).not.toHaveBeenCalled();
                expect(mockUnauthClient.authenticateWithAgent).not.toHaveBeenCalled();
            },
        );

        it("waits for asynchronous validation before sending a password", async () => {
            let accept!: (valid: boolean) => void;
            const client = new Client();
            const ready = new Promise<void>((resolve) => client.once("ready", resolve));
            const checking = new Promise<void>((resolve) => {
                client.connect({
                    password: "pwd",
                    hostVerifier: (presented, callback) => {
                        expect(presented).toEqual(rawKey);
                        accept = callback;
                        resolve();
                    },
                });
            });
            mockUnauthClient.authenticateWithPassword.mockResolvedValue(mockAuthClient);
            await checking;
            expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
            accept(true);
            await ready;
            expect(mockUnauthClient.authenticateWithPassword).toHaveBeenCalledWith("root", "pwd");
            client.end();
        });

        it("supports synchronous fingerprint verifiers", async () => {
            const { createHash } = await import("node:crypto");
            const verifier = vi.fn().mockReturnValue(true);
            const client = await createAndConnectClient({ hostHash: "sha256", hostVerifier: verifier });
            expect(verifier).toHaveBeenCalledWith(
                createHash("sha256").update(rawKey).digest("hex"),
                expect.any(Function),
            );
            client.end();
        });

        it("cancels pending verification on close and ignores late approval", async () => {
            const client = new Client();
            const checking = new DeferredPromise<void>();
            const verification = vi.fn();
            const handshake = vi.fn();
            const ready = vi.fn();
            const close = vi.fn();
            let approve!: (valid: boolean) => void;
            vi.mocked(SSHClient.connect).mockImplementation(async (_transport, verify) => {
                const trusted = await verify(key as any);
                verification(trusted);
                if (!trusted) throw new Error("Host key verification failed");
                return mockUnauthClient;
            });
            client.on("handshake", handshake);
            client.on("ready", ready);
            client.on("close", close);
            client.connect({
                password: "pwd",
                privateKey: "private-key",
                agent: "/tmp/agent.sock",
                hostVerifier: (_key, callback) => {
                    approve = callback;
                    checking.resolve();
                },
            });
            await checking.promise;

            client.end();
            client.removeAllListeners("error");
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(verification).toHaveBeenCalledWith(false);

            approve(true);
            await new Promise<void>((resolve) => setImmediate(resolve));
            expect(verification).toHaveBeenCalledExactlyOnceWith(false);
            expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
            expect(mockUnauthClient.authenticateWithKeyPair).not.toHaveBeenCalled();
            expect(mockUnauthClient.authenticateWithAgent).not.toHaveBeenCalled();
            expect(handshake).not.toHaveBeenCalled();
            expect(ready).not.toHaveBeenCalled();
            expect(close).toHaveBeenCalledOnce();
        });

        it("discards an SDK pin approval when the native client closes independently", async () => {
            vi.spyOn(SshKnownHosts, "getHostKeyAlgorithms").mockReturnValue([]);
            vi.spyOn(SshKnownHosts, "verify").mockReturnValue({ status: "unknown" });
            const checking = new DeferredPromise<void>();
            const approval = new DeferredPromise<boolean>();
            const save = vi.fn();
            const session = ZSshUtils.buildSession(
                { host: "example.com", password: "pwd" },
                {
                    confirm: () => {
                        checking.resolve();
                        return approval.promise;
                    },
                    save,
                },
            );
            const client = new Client();
            client.connect(ZSshUtils.buildSshConfig(session, {}, new AbortController().signal));
            await checking.promise;
            client.end();
            approval.resolve(true);
            await new Promise<void>((resolve) => setImmediate(resolve));

            expect(save).not.toHaveBeenCalled();
            expect(session.ISshSession.hostKey).toBeUndefined();
            expect(ZSshUtils.isHostVerified(session)).toBe(false);
        });
    });

    it("should connect using privateKey successfully (string and buffer, with passphrase)", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithKeyPair.mockResolvedValue(mockAuthClient);
        const mockKeyPair = {};
        vi.spyOn(KeyPair, "parse").mockResolvedValue(mockKeyPair as any);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        client.connect({
            host: "test-host",
            username: "user",
            privateKey: "private-key-string",
            passphrase: "kp",
        });

        await readyPromise;
        expect(KeyPair.parse).toHaveBeenCalledWith("private-key-string", "kp");
        expect(mockUnauthClient.authenticateWithKeyPair).toHaveBeenCalledWith("user", mockKeyPair, null);

        // Test with privateKey as Buffer
        const clientBuf = new Client();
        const readyPromiseBuf = new Promise<void>((resolve) => {
            clientBuf.on("ready", resolve);
        });

        clientBuf.connect({
            privateKey: Buffer.from("private-key-buf"),
        });

        await readyPromiseBuf;
        expect(KeyPair.parse).toHaveBeenLastCalledWith("private-key-buf", undefined);
    });

    it("should handle error during connection handshake", async () => {
        const client = new Client();
        const testErr = new Error("handshake failed");
        vi.spyOn(SshTransport, "newSocket").mockRejectedValue(testErr);

        const errorPromise = new Promise<any>((resolve) => {
            client.on("error", resolve);
        });

        client.connect({});

        const err = await errorPromise;
        expect(err).toBe(testErr);
    });

    it("should pass keepaliveCountMax to SSHClient.connect", async () => {
        await createAndConnectClient({ keepaliveInterval: 5000, keepaliveCountMax: 5 });
        const configArg = vi.mocked(SSHClient.connect).mock.calls[0][2];
        expect(configArg).toMatchObject({ keepaliveIntervalSeconds: 5, keepaliveCountMax: 5 });
    });

    it("should emit error when the TCP connection times out", async () => {
        const client = new Client();
        vi.mocked(SshTransport.newSocket).mockReturnValue(new Promise(() => {}));

        const errorPromise = new Promise<any>((resolve) => {
            client.on("error", resolve);
        });

        client.connect({ host: "test-host", readyTimeout: 25 });

        const err = await errorPromise;
        expect(err.message).toContain("Timed out opening TCP connection to test-host:22");
    });

    it("should handle authentication failure and clean up", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithPassword.mockResolvedValue({
            remainingMethods: ["keyboard-interactive"],
        }); // AuthFailure format

        const errorPromise = new Promise<any>((resolve) => {
            client.on("error", resolve);
        });

        client.connect({
            password: "pwd",
        });

        const err = await errorPromise;
        expect(err.message).toContain("Password authentication failed. Remaining methods: keyboard-interactive");
        expect(err.level).toBe("client-authentication");
        expect(mockUnauthClient.disconnect).toHaveBeenCalled();
    });

    it("emits handshake before reporting a local authentication rejection", async () => {
        const client = new Client();
        const events: string[] = [];
        client.on("handshake", () => events.push("handshake"));
        mockUnauthClient.authenticateWithKeyPair.mockResolvedValue({ remainingMethods: ["password"] });
        vi.mocked(KeyPair.parse).mockResolvedValue({} as any);
        const error = new Promise<Error & { level?: string }>((resolve) => {
            client.on("error", (err) => {
                events.push("error");
                resolve(err);
            });
        });
        client.connect({ privateKey: "private-key" });

        expect(await error).toMatchObject({ level: "client-authentication" });
        expect(events).toEqual(["handshake", "error"]);
    });

    it("does not emit handshake or classify peer errors when key exchange fails", async () => {
        const client = new Client();
        const handshake = vi.fn();
        client.on("handshake", handshake);
        const peerError = new Error("All configured authentication methods failed");
        vi.mocked(SSHClient.connect).mockRejectedValue(peerError);
        const error = new Promise<Error>((resolve) => client.once("error", resolve));
        client.connect({ privateKey: "private-key" });

        expect(await error).toBe(peerError);
        expect(handshake).not.toHaveBeenCalled();
        expect(peerError).not.toHaveProperty("level");
        expect(mockUnauthClient.authenticateWithKeyPair).not.toHaveBeenCalled();
    });

    it("does not classify an unstructured disconnect during authentication", async () => {
        const client = new Client();
        const peerError = new Error("Authentication failed");
        mockUnauthClient.authenticateWithPassword.mockRejectedValue(peerError);
        const error = new Promise<Error>((resolve) => client.once("error", resolve));
        client.connect({ password: "pwd" });

        expect(await error).toBe(peerError);
        expect(peerError).not.toHaveProperty("level");
    });

    it("should handle missing authentication credentials", async () => {
        const client = new Client();

        const errorPromise = new Promise<any>((resolve) => {
            client.on("error", resolve);
        });

        client.connect({});

        const err = await errorPromise;
        expect(err.message).toContain("No authentication method available: provide agent, privateKey, or password");
    });

    it("should connect using a unix-socket agent successfully", async () => {
        // resolveAgentSpec branches on process.platform, so pin it to a POSIX value here —
        // otherwise this test would fail whenever it actually runs on Windows.
        const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("linux");
        const client = new Client();
        mockUnauthClient.authenticateWithAgent.mockResolvedValue(mockAuthClient);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        client.connect({
            username: "user",
            agent: "/tmp/ssh-agent.sock",
        });

        await readyPromise;
        expect(mockUnauthClient.authenticateWithAgent).toHaveBeenCalledWith("user", {
            kind: "unix-socket",
            path: "/tmp/ssh-agent.sock",
        });
        platformSpy.mockRestore();
    });

    it("should connect using pageant agent successfully", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithAgent.mockResolvedValue(mockAuthClient);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        client.connect({ agent: "pageant" });

        await readyPromise;
        expect(mockUnauthClient.authenticateWithAgent).toHaveBeenCalledWith("root", { kind: "pageant" });
    });

    it("should resolve a non-pageant agent string as a named pipe on Windows", async () => {
        const platformSpy = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
        const client = new Client();
        mockUnauthClient.authenticateWithAgent.mockResolvedValue(mockAuthClient);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        client.connect({ agent: "\\\\.\\pipe\\openssh-ssh-agent" });

        await readyPromise;
        expect(mockUnauthClient.authenticateWithAgent).toHaveBeenCalledWith("root", {
            kind: "named-pipe",
            path: "\\\\.\\pipe\\openssh-ssh-agent",
        });
        platformSpy.mockRestore();
    });

    it("should prefer agent authentication over privateKey and password when configured", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithAgent.mockResolvedValue(mockAuthClient);

        const readyPromise = new Promise<void>((resolve) => {
            client.on("ready", resolve);
        });

        client.connect({
            agent: "/tmp/ssh-agent.sock",
            privateKey: "should-be-ignored",
            password: "should-be-ignored",
        });

        await readyPromise;
        expect(mockUnauthClient.authenticateWithAgent).toHaveBeenCalled();
        expect(mockUnauthClient.authenticateWithKeyPair).not.toHaveBeenCalled();
        expect(mockUnauthClient.authenticateWithPassword).not.toHaveBeenCalled();
    });

    it("should handle agent authentication failure and clean up", async () => {
        const client = new Client();
        mockUnauthClient.authenticateWithAgent.mockResolvedValue({
            remainingMethods: ["password"],
        }); // AuthFailure format

        const errorPromise = new Promise<any>((resolve) => {
            client.on("error", resolve);
        });

        client.connect({ agent: "/tmp/ssh-agent.sock" });

        const err = await errorPromise;
        expect(err.message).toContain("Agent authentication failed. Remaining methods: password");
        expect(mockUnauthClient.disconnect).toHaveBeenCalled();
    });

    it("should handle exec commands correctly when connected", async () => {
        const client = await createAndConnectClient();

        // Test exec
        const execPromise = new Promise<ClientChannel>((resolve, reject) => {
            client.exec("whoami", (err, ch) => (err ? reject(err) : resolve(ch)));
        });

        const channel = await execPromise;
        expect(channel).toBeInstanceOf(ClientChannel);
        expect(mockAuthClient.openSessionChannel).toHaveBeenCalled();
        expect(mockAuthClient.activateChannel).toHaveBeenCalled();
    });

    it("should handle exec commands error when not connected", () => {
        const client = new Client();
        client.exec("whoami", (err, ch) => {
            expect(err.message).toBe("Not connected");
            expect(ch).toBeUndefined();
        });
    });

    it("should handle exec errors in connect client", async () => {
        const client = await createAndConnectClient();

        const testErr = new Error("exec fail");
        mockAuthClient.activateChannel.mockRejectedValueOnce(testErr);

        await new Promise<void>((resolve) => {
            client.exec("whoami", (err, ch) => {
                expect(err).toBe(testErr);
                expect(ch).toBeUndefined();
                resolve();
            });
        });
    });

    it("should disconnect and emit close on end()", async () => {
        const client = await createAndConnectClient();

        const closePromise = new Promise<void>((resolve) => {
            client.on("close", resolve);
        });

        client.end();
        await closePromise;

        expect(mockAuthClient.disconnect).toHaveBeenCalled();

        // Directly call emitClose a second time to cover the early return "if (this.closed) return;" branch
        const emitCloseSpy = vi.spyOn(client as any, "emitClose");
        (client as any).emitClose();
        expect(emitCloseSpy).toHaveReturned();
    });

    it("should disconnect and emit close on disconnect$ event from server", async () => {
        const client = await createAndConnectClient();

        const closePromise = new Promise<void>((resolve) => {
            client.on("close", resolve);
        });

        // Emit disconnect from server
        mockUnauthClient.disconnect$.next();
        await closePromise;
    });
});
