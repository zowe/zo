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

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
    type ISshHostKeyVerifierOptions,
    type ISshSession,
    SshHostKeyVerifier,
    SshSession,
} from "@zowe/zos-uss-for-zowe-sdk";
import type { ConnectConfig, HostFingerprintVerifier, HostVerifier } from "ssh2";

// The USS verifier invokes the session hook with key information only.
export const hostVerificationSignal = new AsyncLocalStorage<AbortSignal>();

export interface HostVerification {
    status: "pending" | "verified" | "insecure" | "rejected";
}
export const hostVerification = new WeakMap<SshSession | ConnectConfig, HostVerification>();

/** A connection failure that ends profile validation without retrying credentials. */
export class SshConnectionError extends Error {}

export class SshHostKeyError extends SshConnectionError {
    constructor(session: ISshSession, cause: unknown, detail?: string) {
        super(
            `SSH host key verification failed for ${session.hostname}:${session.port}. ${detail ? `${detail}. ` : ""}Verify the server key with your administrator and check the profile's hostKey or ~/.ssh/known_hosts.`,
            { cause },
        );
    }
}

export function attachHostKeyVerifier(session: SshSession, options: ISshHostKeyVerifierOptions): void {
    if (session.ISshSession.insecure === true) {
        SshHostKeyVerifier.attach(session, options);
        return;
    }
    // TODO: Use SshHostKeyVerifier.attach directly once the USS SDK supports per-connection cancellation of pin updates.
    session.hostKeyVerifier = async (info) => {
        const signal = hostVerificationSignal.getStore();
        if (signal?.aborted) return false;

        // The USS hook pins its own session before calling save. Publish that pin to the
        // shared session only while this connection is active and the original pin still applies.
        const pending = new SshSession({ ...session.ISshSession });
        const { hostKey: originalKey, hostname, port } = pending.ISshSession;
        SshHostKeyVerifier.attach(pending, {
            confirm: (info) => options.confirm(info),
            onChanged: (info) => options.onChanged?.(info),
            onSaveError: (error) => options.onSaveError?.(error),
            save: async (key) => {
                const current = session.ISshSession;
                if (
                    signal?.aborted ||
                    current.hostname !== hostname ||
                    current.port !== port ||
                    (current.hostKey !== originalKey && current.hostKey !== key)
                )
                    return;
                session.ISshSession.hostKey = key;
                await options.save?.(key);
            },
        });
        return (await pending.hostKeyVerifier(info)) && !signal?.aborted && session.ISshSession.hostKey === info.key;
    };
}

/** Invoke either ssh2 verifier signature with its requested key representation. */
export function runHostVerifier(config: ConnectConfig, key: Buffer, verify: (trusted: boolean) => void): void {
    const result = config.hostHash
        ? (config.hostVerifier as HostFingerprintVerifier)(
              createHash(config.hostHash).update(key).digest("hex"),
              verify,
          )
        : (config.hostVerifier as HostVerifier)(key, verify);
    if (typeof result === "boolean") verify(result);
}
