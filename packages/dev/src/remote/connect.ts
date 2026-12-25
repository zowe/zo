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

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import type { IProfile } from "@zowe/imperative";
import { SshKnownHosts } from "@zowe/zos-uss-for-zowe-sdk";
import { Client, type ConnectConfig } from "ssh2";
import { isDebug } from "../env";

/** Converts `SHA256:<base64>` (OpenSSH style) or hex into lowercase hex; returns null if malformed. */
export function normalizeFingerprint(fingerprint?: string): string | null {
    const value = fingerprint?.trim() ?? "";
    if (/^[0-9a-f]{64}$/i.test(value)) {
        return value.toLowerCase();
    }
    const match = /^SHA256:([A-Za-z0-9+/]{43}=?)$/.exec(value);
    return match ? Buffer.from(match[1], "base64").toString("hex") : null;
}

async function openClient(sshProfile: IProfile, hostFingerprint?: string): Promise<Client> {
    const pinned = normalizeFingerprint(hostFingerprint);
    if (hostFingerprint?.trim() && pinned == null) {
        throw new Error('Invalid "hostFingerprint" in config.yaml. Expected "SHA256:<base64>" or 64 hex characters.');
    }
    const port = Number(sshProfile.port) || 22;
    // Prefer the key algorithms already trusted in known_hosts so the presented key can be matched
    const knownAlgorithms = pinned == null ? SshKnownHosts.getHostKeyAlgorithms(sshProfile.host, port) : [];
    const knownPattern = new RegExp(
        `^(?:${knownAlgorithms
            .flatMap((alg) => (alg === "ssh-rsa" ? ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"] : [alg]))
            .map((alg) => alg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join("|")})$`,
    );
    const client = new Client();
    return new Promise((resolve, reject) => {
        let hostKeyError: Error | undefined;
        client.on("close", () => {
            if (isDebug()) console.log("Client connection is closed");
        });
        client.on("error", (err) => {
            console.error("Client connection errored");
            process.exitCode = 1;
            reject(hostKeyError ?? err);
        });
        client.on("ready", () => resolve(client));
        client.connect({
            ...sshProfile,
            username: sshProfile.user,
            privateKey: sshProfile.privateKey ? fs.readFileSync(sshProfile.privateKey) : undefined,
            keepaliveInterval: 30e3,
            ...(knownAlgorithms.length > 0
                ? {
                      // ssh2 accepts a RegExp here (and skips unsupported names) but its typings don't.
                      algorithms: {
                          ...sshProfile.algorithms,
                          serverHostKey: { remove: knownPattern, prepend: knownPattern },
                      } as unknown as ConnectConfig["algorithms"],
                  }
                : {}),
            // Runs before any credentials are sent; failing closed aborts the handshake
            hostVerifier: (key: Buffer) => {
                const presentedBuf = crypto.createHash("sha256").update(key).digest();
                const display = `SHA256:${presentedBuf.toString("base64").replace(/=+$/, "")}`;
                const fail = (message: string) => {
                    hostKeyError = new Error(message);
                    return false;
                };
                let known: ReturnType<typeof SshKnownHosts.verify>;
                try {
                    known = SshKnownHosts.verify(sshProfile.host, key, port);
                } catch (err) {
                    return fail(`Could not read known_hosts: ${(err as Error).message}`);
                }
                if (known.status === "revoked") {
                    return fail(`The key presented by ${sshProfile.host} (${display}) is revoked in known_hosts.`);
                }
                if (pinned != null) {
                    const pinnedBuf = Buffer.from(pinned, "hex");
                    return presentedBuf.length === pinnedBuf.length && crypto.timingSafeEqual(presentedBuf, pinnedBuf)
                        ? true
                        : fail(
                              `Host key mismatch for ${sshProfile.host}: server presented ${display}, which does not match ` +
                                  'the pinned "hostFingerprint". Refusing to connect.',
                          );
                }
                if (known.status === "trusted") {
                    return true;
                }
                if (known.status === "changed") {
                    return fail(
                        `The host key for ${sshProfile.host} has changed. The server presented ${display}` +
                            `${known.knownFingerprint ? `, but known_hosts has ${known.knownFingerprint}` : ""}. ` +
                            "Refusing to connect.",
                    );
                }
                return fail(
                    `${sshProfile.host} is not in known_hosts and no "hostFingerprint" is pinned. The server presented ${display}. ` +
                        "Confirm it matches the host's own key (run `ssh-keygen -lf <host key file>` on the host), " +
                        'then connect once with `ssh` to add it to known_hosts, or set "hostFingerprint" in config.yaml.',
                );
            },
        });
    });
}

async function testConnection(client: Client): Promise<void> {
    return new Promise((resolve, reject) => {
        client.exec('echo "SSH connection established successfully"', (err, stream) => {
            if (err) {
                return reject(err);
            }
            stream
                .on("close", (code: number) => {
                    if (code === 0) {
                        resolve();
                    } else {
                        reject(new Error(`SSH test failed with exit code ${code}`));
                    }
                })
                .on("data", () => {})
                .stderr.on("data", (data: Buffer) => {
                    console.error(`STDERR: ${data}`);
                });
        });
    });
}

/** Opens an SSH connection, failing if the host key is untrusted or commands cannot run. */
export async function connect(sshProfile: IProfile, hostFingerprint?: string): Promise<Client> {
    const client = await openClient(sshProfile, hostFingerprint);
    try {
        await testConnection(client);
    } catch (err) {
        client.end();
        throw err;
    }
    return client;
}
