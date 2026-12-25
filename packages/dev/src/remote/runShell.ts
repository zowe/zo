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

import type { Client } from "ssh2";
import { isDebug } from "../env";
import { startSpinner } from "../ui/spinner";

export interface RunOptions {
    /** Text shown while the command runs. Defaults to the command itself. */
    stepName?: string;
    /** Print output as it arrives instead of showing a spinner. */
    streamOutput?: boolean;
    /** Resolve even if the command fails: always, or only when the output contains one of these message IDs. */
    suppressError?: boolean | string[];
}

const redact = (text: string) => text.replace(/https?:\/\/[^\s/]+@/g, "https://[redacted]@");

function describe(command: string): string {
    // For multi-line commands, show only the first line in the spinner
    const [firstLine, ...rest] = command.trim().split("\n");
    return `$ ${firstLine}${rest.length > 0 ? "..." : ""}`;
}

/**
 * Runs a command in a login shell, so the user's own environment applies, and resolves with stdout.
 * A failing command rejects and sets the process exit code, even when the error is suppressed.
 */
export function runShell(client: Client, command: string, opts: RunOptions = {}): Promise<string> {
    const stepName = opts.stepName ?? "Command";
    const spinner = opts.streamOutput ? null : startSpinner(opts.stepName ?? describe(command));
    const streamStderr = opts.streamOutput ?? isDebug();
    return new Promise<string>((resolve, reject) => {
        const fail = (err: Error) => {
            const message = redact(err.message);
            spinner?.stop(`Error: ${message}`);
            reject(new Error(message));
        };
        client.shell(false, (err, stream) => {
            if (err) {
                fail(err);
                return;
            }
            let data = "";
            let error = "";
            let hasError = false;
            stream.on("close", () => {
                if (hasError) return;
                spinner?.stop();
                // Print any stderr output (warnings) that wasn't already streamed live
                const warnings = error.trim();
                if (warnings.length > 0 && !streamStderr) {
                    process.stderr.write(`${redact(warnings)}\n`);
                }
                resolve(data);
            });
            stream.on("data", (part: Buffer) => {
                const output = part.toString();
                data += output;
                if (opts.streamOutput) {
                    process.stdout.write(output);
                }
            });
            stream.stderr.on("data", (part: Buffer) => {
                const output = part.toString();
                error += output;
                if (streamStderr) {
                    process.stderr.write(output);
                }
            });
            stream.on("error", (err: Error) => {
                hasError = true;
                fail(err);
            });
            stream.on("exit", (exitCode: number) => {
                if (exitCode === 0) return;
                hasError = true;
                const fullError = redact((error || data).trim());
                const expectedCodes = Array.isArray(opts.suppressError) ? opts.suppressError : [];
                if (expectedCodes.some((code) => new RegExp(`\\b${code}\\b`).test(fullError))) {
                    spinner?.stop();
                    console.warn(`Warning: ${fullError}`);
                    resolve(data);
                    return;
                }
                spinner?.stop(`\x1b[31m${stepName} failed\x1b[0m`);
                process.exitCode = exitCode;
                if (opts.suppressError === true) {
                    resolve(data);
                } else {
                    reject(new Error(fullError || `${stepName} failed (${exitCode})`));
                }
            });
            stream.end(`${command}\nexit $?\n`);
        });
    });
}
