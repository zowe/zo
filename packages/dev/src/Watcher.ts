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

import * as path from "node:path";
import { promisify } from "node:util";
import { DeferredPromise, DeferredPromiseStatus } from "@zowe/imperative";
import * as chokidar from "chokidar";
import type { Client, SFTPWrapper } from "ssh2";
import type { DeployDirs } from "./config";
import { buildTypeFlags } from "./env";
import { NATIVE_DIR, toPosixPath } from "./paths";
import { modifiedTime, parentDirs } from "./remote/localFiles";
import type { SyncCache } from "./remote/SyncCache";
import { makeDir, removeFile, uploadFile } from "./remote/transfer";
import { sh } from "./shell";
import { type FileChangeKind, type TaskStatus, WatchUi } from "./ui/WatchUi";

interface WatcherOptions {
    client: Client;
    dirs: DeployDirs;
    cache: SyncCache;
    preBuildCmd?: string;
    /** Also build and run the native tests after each change. */
    runTests?: boolean;
}

/** Uploads and builds native code whenever a file changes. */
export class Watcher {
    private buildMutex?: DeferredPromise<void>;
    private readonly pendingChanges: Map<string, { kind: FileChangeKind; mtime: Date }> = new Map();
    private sftp: SFTPWrapper | null = null;
    private readonly ui = new WatchUi();
    private readonly client: Client;
    private readonly dirs: DeployDirs;
    private readonly cache: SyncCache;

    constructor(private readonly options: WatcherOptions) {
        this.client = options.client;
        this.dirs = options.dirs;
        this.cache = options.cache;
    }

    private async getSftp(): Promise<SFTPWrapper> {
        if (this.sftp == null) {
            this.sftp = (await promisify(this.client.sftp.bind(this.client))()) as SFTPWrapper;
            this.sftp.on("close", () => {
                this.sftp = null;
            });
        }
        return this.sftp;
    }

    private closeSftp() {
        this.sftp?.end();
        this.sftp = null;
    }

    /** Uploads anything that changed since the last upload, then watches until the connection closes. */
    public async start(): Promise<void> {
        const { added, modified } = this.cache.getChanges();
        for (const file of added) {
            this.pendingChanges.set(file, { kind: "+", mtime: new Date(modifiedTime(file)) });
        }
        for (const file of modified) {
            this.pendingChanges.set(file, { kind: "~", mtime: new Date(modifiedTime(file)) });
        }

        const watcher = chokidar.watch(".", {
            cwd: NATIVE_DIR,
            ignored: /(^|[\\/])\.cache([\\/]|$)/,
            ignoreInitial: true,
            persistent: true,
        });
        let debounceTimer: NodeJS.Timeout | undefined;
        const queueChange = (filePath: string, kind: FileChangeKind, mtime = new Date()) => {
            this.pendingChanges.set(toPosixPath(filePath), { kind, mtime });
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => void this.applyChanges(), 250);
        };
        watcher.on("add", (filePath, stats) => queueChange(filePath, "+", stats?.mtime));
        watcher.on("change", (filePath, stats) => queueChange(filePath, "~", stats?.mtime));
        watcher.on("unlink", (filePath) => queueChange(filePath, "-"));

        const closed = new Promise<void>((resolve) => {
            this.client.on("close", () => {
                clearTimeout(debounceTimer);
                this.closeSftp();
                void watcher.close();
                resolve();
            });
        });
        if (this.pendingChanges.size > 0) {
            void this.applyChanges();
        } else {
            // Show initial "watching" message when no changes pending
            console.log(`${new Date().toLocaleString()} watching for changes...`);
        }
        return closed;
    }

    private async applyChanges() {
        if (this.buildMutex?.status === DeferredPromiseStatus.Pending) {
            await this.buildMutex.promise;
        }
        if (this.pendingChanges.size === 0) {
            return;
        }

        this.buildMutex = new DeferredPromise<void>();
        try {
            // Update UI with pending file changes
            this.ui.setFiles(this.pendingChanges);
            this.ui.setFooter("syncing files...");
            this.ui.render();

            const { root } = this.dirs;
            const toDelete: string[] = [];
            const toUpload: string[] = [];
            for (const [filePath, { kind }] of this.pendingChanges.entries()) {
                (kind === "-" ? toDelete : toUpload).push(filePath);
            }
            this.pendingChanges.clear();

            const sftp = await this.getSftp();
            await Promise.all(
                toDelete.map(async (filePath) => {
                    await removeFile(sftp, `${root}/${filePath}`);
                    this.cache.forget(filePath);
                }),
            );
            // Create directories sequentially since order may matter
            for (const dir of ["", ...parentDirs(toUpload)]) {
                await makeDir(sftp, `${root}/${dir}`);
            }
            this.cache.startUpload(toUpload);
            await Promise.all(
                toUpload.map(async (filePath) => {
                    const mtimeMs = modifiedTime(filePath);
                    await uploadFile(sftp, { from: path.join(NATIVE_DIR, filePath), to: `${root}/${filePath}` });
                    this.cache.markUploaded(filePath, mtimeMs);
                }),
            );
            this.cache.save();
            await this.executeBuild(toUpload);
        } finally {
            this.buildMutex.resolve();
            this.printReadyMessage();
        }
    }

    private printReadyMessage() {
        this.ui.setFooter("watching for changes...");
        this.ui.render();
        // Reset UI state for next change batch (keeps last render visible)
        this.ui.reset();
    }

    private async executeBuild(paths: string[]) {
        const cTestChanged = paths.some((filePath) => filePath.startsWith("c/test/"));
        const cSourceChanged = paths.some((filePath) => filePath.startsWith("c/") && !filePath.startsWith("c/test/"));

        const tasksToRun = [...(cSourceChanged ? ["c"] : [])];

        const shouldRunTests = this.options.runTests && (cSourceChanged || cTestChanged);

        if (shouldRunTests) {
            tasksToRun.push("c:test:make", "c:test:run");
        }

        for (const task of tasksToRun) {
            this.ui.addTask(task);
        }
        this.ui.setFooter("");
        this.ui.startSpinner();

        try {
            let result: number | string | undefined;
            if (cSourceChanged) {
                result = await this.makeTask("c");
            }

            const buildSucceeded = typeof result === "string" || result === 0 || result === undefined;
            if (buildSucceeded && shouldRunTests) {
                const testMakeResult = await this.makeTask("c:test:make", this.dirs.cTest);
                if (typeof testMakeResult === "string" || testMakeResult === 0) {
                    await this.runTestTask("c:test:run", this.dirs.cTest, "ztest_runner");
                }
            }
        } finally {
            this.ui.stopSpinner();
            this.ui.setFooter("watching for changes...");
            this.ui.render();
        }
    }

    private makeTask(taskName: string, inDir?: string): Promise<number | string> {
        this.ui.updateTask(taskName, "running");
        this.ui.render();

        return new Promise<number | string>((resolve, reject) => {
            this.client.shell(false, async (err, stream) => {
                if (err) {
                    this.ui.updateTask(taskName, "error", err.message);
                    this.ui.render();
                    reject(err);
                    return;
                }

                // Capture initial shell output like MOTD before sending commands
                stream.write("echo\n");
                await new Promise<void>((resolve) => stream.once("data", resolve));

                const cwd = inDir ?? this.dirs.c;
                const { preBuildCmd } = this.options;
                const envSetup = preBuildCmd ? `${preBuildCmd}\n` : "";
                stream.write(`${envSetup}${sh`cd ${cwd}\nmake ${buildTypeFlags()}`}\nexit $?\n`);

                let outText = "";
                let errText = "";
                stream
                    .on("exit", (code: number) => {
                        if (errText.length > 0) {
                            const status: TaskStatus = code > 0 ? "error" : "warning";
                            this.ui.updateTask(taskName, status, errText);
                            this.ui.render();
                            resolve(code);
                        } else {
                            const status: TaskStatus = outText.length > 0 ? "success" : "no_changes";
                            this.ui.updateTask(taskName, status);
                            this.ui.render();
                            resolve(outText);
                        }
                    })
                    .on("error", (err: Error) => {
                        this.ui.updateTask(taskName, "error", err.message);
                        this.ui.render();
                        reject(err);
                    })
                    .stdout.on("data", (data: Buffer) => {
                        const str = data.toString().trim();
                        if (str.length > 0) {
                            outText += (outText.length > 0 ? "\n" : "") + str;
                        }
                    })
                    .stderr.on("data", (data: Buffer) => {
                        // Filter out INFO level messages and ones about compiler optimizations
                        const str = data.toString().trim();
                        if (/IGD\d{5}I /.test(str) || /WARNING CLC\d+:/.test(str)) return;
                        if (str.length > 0) {
                            errText += (errText.length > 0 ? "\n" : "") + str;
                        }
                    });
            });
        });
    }

    private runTestTask(taskName: string, testDir: string, runner: string): Promise<number | string> {
        this.ui.updateTask(taskName, "running");
        this.ui.render();

        return new Promise<number | string>((resolve, reject) => {
            this.client.shell(false, async (err, stream) => {
                if (err) {
                    this.ui.updateTask(taskName, "error", err.message);
                    this.ui.render();
                    reject(err);
                    return;
                }

                // Capture initial shell output like MOTD before sending commands
                stream.write("echo\n");
                await new Promise<void>((resolve) => stream.once("data", resolve));

                stream.write(`${sh`cd ${testDir}\n./build-out/${runner}`}\nexit $?\n`);

                let outText = "";
                let outputBuffer = "";
                let resolved = false;
                let hasFailed = false;
                let seenTimeLine = false;
                // Collect failures as { suite: string, tests: string[] }
                const failedSuites: { suite: string; tests: string[] }[] = [];
                let currentFailSuite: { suite: string; tests: string[] } | null = null;

                const finish = () => {
                    if (resolved) return;
                    resolved = true;
                    stream.removeAllListeners();
                    stream.stdout.removeAllListeners();
                    stream.stderr.removeAllListeners();
                    // End the shell so the SSH channel closes cleanly
                    stream.end();

                    if (hasFailed) {
                        let errorMsg = "Tests failed";
                        if (failedSuites.length > 0) {
                            const lines = ["Tests failed:"];
                            for (const { suite, tests } of failedSuites) {
                                lines.push(`  • ${suite}`);
                                for (const test of tests) {
                                    lines.push(`      ${test}`);
                                }
                            }
                            errorMsg = lines.join("\n");
                        }
                        this.ui.updateTask(taskName, "error", errorMsg);
                        this.ui.render();
                        resolve(1);
                    } else {
                        this.ui.updateTask(taskName, "success");
                        this.ui.render();
                        resolve(outText);
                    }
                };

                // Detect test completion from stdout by matching the "Time:" summary line.
                // The "exit" and "close" events do not fire reliably for shell sessions on z/OS.
                //
                // In the FAILED TESTS section, suite paths are unindented:
                //   ✗ FAIL zo > data-set > compress
                // Individual tests are indented with 2 spaces:
                //     ✗ FAIL should compress a data set (392.248ms)
                const suiteFailPattern = /^[✗-] FAIL\s+(.+)/;
                const testFailPattern = /^\s+[✗-] FAIL\s+(.+)/;
                const timeLinePattern = /^Time:\s+[\d.]+ms/;

                const processLine = (line: string) => {
                    const trimmed = line.trim();
                    if (trimmed.length > 0) {
                        this.ui.appendTaskOutput(taskName, line);
                    }
                    // Suite path line (no leading whitespace before the cross char)
                    const suiteMatch = suiteFailPattern.exec(line);
                    if (suiteMatch) {
                        currentFailSuite = { suite: suiteMatch[1].trim(), tests: [] };
                        failedSuites.push(currentFailSuite);
                    }
                    // Individual test line (indented)
                    else {
                        const testMatch = testFailPattern.exec(line);
                        if (testMatch && currentFailSuite) {
                            currentFailSuite.tests.push(testMatch[1].trim());
                        }
                    }
                    // Check for test failures from the "Tests:" summary line
                    if (/Tests:\s+.*\d+ failed/.test(trimmed)) {
                        hasFailed = true;
                    }
                    // The "Time:" line is the last line of the test summary
                    if (timeLinePattern.test(trimmed)) {
                        seenTimeLine = true;
                    }
                };

                // After the "Time:" line is detected, wait briefly for any trailing
                // data before finishing. This avoids resolving too early if the stream
                // delivers additional chunks after the summary.
                const finishAfterTimeLine = () => {
                    setTimeout(() => {
                        // Flush any leftover buffer content
                        if (outputBuffer.length > 0) {
                            processLine(outputBuffer);
                            outputBuffer = "";
                        }
                        finish();
                    }, 250);
                };

                stream.on("exit", () => {
                    // Flush any remaining buffered output before finishing
                    if (outputBuffer.length > 0) {
                        processLine(outputBuffer);
                        outputBuffer = "";
                    }
                    finish();
                });
                stream.on("error", (err: Error) => {
                    if (resolved) return;
                    resolved = true;
                    this.ui.updateTask(taskName, "error", err.message);
                    this.ui.render();
                    reject(err);
                });
                stream.stdout.on("data", (data: Buffer) => {
                    if (resolved) return;
                    const str = data.toString();
                    outText += str;

                    // Process line by line for sliding window display
                    outputBuffer += str;
                    const lines = outputBuffer.split("\n");
                    // Keep last incomplete line in buffer
                    outputBuffer = lines.pop() || "";

                    for (const line of lines) {
                        processLine(line);
                    }

                    // Also check the incomplete buffer for the Time: pattern
                    // (the line may arrive without a trailing newline)
                    if (outputBuffer.length > 0 && timeLinePattern.test(outputBuffer.trim())) {
                        processLine(outputBuffer);
                        outputBuffer = "";
                    }

                    this.ui.render();

                    if (seenTimeLine) {
                        finishAfterTimeLine();
                    }
                });
                stream.stderr.on("data", (data: Buffer) => {
                    if (resolved) return;
                    const str = data.toString().trim();
                    if (str.length > 0) {
                        // Surface stderr lines in the sliding window too
                        this.ui.appendTaskOutput(taskName, str);
                        this.ui.render();
                    }
                });
            });
        });
    }
}
