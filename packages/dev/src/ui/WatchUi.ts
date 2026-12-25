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

import * as fs from "node:fs";
import * as path from "node:path";
import { isCi, isDebug } from "../env";
import { CACHE_DIR } from "../paths";
import { BRAILLE_FRAMES, SPINNER_INTERVAL_MS } from "./spinner";

// ANSI escape codes for terminal formatting
const ANSI = {
    HIDE_CURSOR: "\x1b[?25l",
    SHOW_CURSOR: "\x1b[?25h",
    CLEAR_LINE: "\x1b[2K",
    CLEAR_DOWN: "\x1b[J",
    MOVE_UP: (n: number) => `\x1b[${n}A`,
    MOVE_TO_COL: (n: number) => `\x1b[${n}G`,
    GREEN: "\x1b[32m",
    RED: "\x1b[31m",
    YELLOW: "\x1b[33m",
    DIM: "\x1b[2m",
    RESET: "\x1b[0m",
};

export type FileChangeKind = "+" | "~" | "-";
export type TaskStatus = "pending" | "running" | "success" | "warning" | "error" | "no_changes";

interface TaskState {
    name: string;
    status: TaskStatus;
    error?: string;
    errorLogPath?: string;
    outputLines?: string[]; // For streaming test output (sliding window)
}

function getTaskLabel(taskName: string): string {
    if (taskName.includes(":test:make")) return "compile tests";
    if (taskName.includes(":test:run")) return "run tests";
    return "make";
}

export class WatchUi {
    private readonly files: Map<string, FileChangeKind> = new Map();
    private readonly tasks: Map<string, TaskState> = new Map();
    private timestamp: Date = new Date();
    private lineCount = 0;
    private spinnerInterval: NodeJS.Timeout | null = null;
    private spinnerFrame = 0;
    private footerMessage = "watching for changes...";
    private lastFallbackState = "";
    private readonly printedFallbackItems: Set<string> = new Set();

    private isInteractive(): boolean {
        // Allow users to force simple output mode
        if (process.env.ZOWE_WATCH_SIMPLE === "1" || process.env.ZOWE_WATCH_SIMPLE?.toUpperCase() === "TRUE") {
            return false;
        }

        // Basic TTY check
        if (process.stdout.isTTY !== true || isDebug() || isCi()) {
            return false;
        }

        // Check if terminal width is reasonable (indicates proper terminal emulation)
        const columns = process.stdout.columns;
        if (columns == null || columns < 20) {
            return false;
        }

        return true;
    }

    setFiles(files: Map<string, { kind: FileChangeKind; mtime: Date }>) {
        this.files.clear();
        this.timestamp = new Date();
        for (const [filePath, { kind }] of files.entries()) {
            this.files.set(filePath, kind);
        }
    }

    addTask(name: string) {
        this.tasks.set(name, { name, status: "pending" });
    }

    updateTask(name: string, status: TaskStatus, error?: string) {
        const task = this.tasks.get(name);
        if (task) {
            task.status = status;
            task.error = error;
            // Write full error to log file if present
            if (error) {
                const errorLogDir = path.join(CACHE_DIR, "build-errors");
                fs.mkdirSync(errorLogDir, { recursive: true });
                const logName = name.replace(/:/g, "_");
                const logPath = path.join(errorLogDir, `${logName}.log`);
                const logContent = `Build error log for [${name}]\nTimestamp: ${this.timestamp.toLocaleString()}\n${"─".repeat(50)}\n\n${error}`;
                fs.writeFileSync(logPath, logContent);
                task.errorLogPath = `.cache/build-errors/${logName}.log`;
            }
        }
    }

    appendTaskOutput(name: string, line: string) {
        const task = this.tasks.get(name);
        if (task) {
            if (!task.outputLines) {
                task.outputLines = [];
            }
            // Keep only last 10 lines (sliding window)
            task.outputLines.push(line);
            if (task.outputLines.length > 10) {
                task.outputLines.shift();
            }
        }
    }

    setFooter(message: string) {
        this.footerMessage = message;
    }

    private getStatusIcon(status: TaskStatus): string {
        switch (status) {
            case "running":
                return BRAILLE_FRAMES[this.spinnerFrame];
            case "success":
                return `${ANSI.GREEN}✔${ANSI.RESET}`;
            case "warning":
                return `${ANSI.YELLOW}!${ANSI.RESET}`;
            case "error":
                return `${ANSI.RED}✘${ANSI.RESET}`;
            case "no_changes":
                return `${ANSI.DIM}—${ANSI.RESET}`;
            default:
                return " ";
        }
    }

    private getFileIcon(kind: FileChangeKind): string {
        switch (kind) {
            case "+":
                return `${ANSI.GREEN}+${ANSI.RESET}`;
            case "-":
                return `${ANSI.RED}-${ANSI.RESET}`;
            case "~":
                return `${ANSI.YELLOW}~${ANSI.RESET}`;
        }
    }

    private buildLines(): string[] {
        const lines: string[] = [];

        // Timestamp header
        lines.push(`${ANSI.DIM}${this.timestamp.toLocaleString()}${ANSI.RESET}`);

        // File changes
        for (const [filePath, kind] of this.files.entries()) {
            const icon = this.getFileIcon(kind);
            lines.push(`  ${icon} ${filePath}`);
        }

        // Tasks section
        if (this.tasks.size > 0) {
            lines.push("", "  tasks:");

            for (const [, task] of this.tasks.entries()) {
                const icon = this.getStatusIcon(task.status);
                lines.push(`    [${task.name}] ${getTaskLabel(task.name)} ${icon}`);

                // Show streaming output for test tasks (sliding window of last 10 lines)
                if (task.outputLines && task.outputLines.length > 0 && task.name.includes(":test:run")) {
                    const columns = process.stdout.columns || 80;
                    const indent = "      ";
                    const maxContentWidth = columns - indent.length;
                    for (const outputLine of task.outputLines) {
                        const visible = WatchUi.stripAnsi(outputLine);
                        const truncated =
                            visible.length > maxContentWidth ? `${visible.slice(0, maxContentWidth - 3)}...` : visible;
                        lines.push(`${indent}${ANSI.DIM}${truncated}${ANSI.RESET}`);
                    }
                }

                // Show error inline if present
                if (task.error) {
                    lines.push("", `    ${ANSI.RED}error:${ANSI.RESET}`);

                    // Split error into lines and show first few
                    const allErrorLines = task.error.split("\n").filter((line) => line.trim().length > 0);
                    const maxErrorLines = 8;
                    const visibleLines = allErrorLines.slice(0, maxErrorLines);
                    const remainingCount = allErrorLines.length - maxErrorLines;

                    for (const errLine of visibleLines) {
                        lines.push(`      ${ANSI.DIM}${errLine}${ANSI.RESET}`);
                    }

                    if (remainingCount > 0) {
                        lines.push(
                            `      ${ANSI.DIM}... ${remainingCount} more line${remainingCount > 1 ? "s" : ""}${ANSI.RESET}`,
                        );
                    }

                    if (task.errorLogPath) {
                        lines.push("", `    ${ANSI.DIM}full log: ${task.errorLogPath}${ANSI.RESET}`);
                    }
                }
            }
        }

        // Footer
        lines.push("", `${ANSI.DIM}${this.footerMessage}${ANSI.RESET}`);

        return lines;
    }

    /**
     * Strips ANSI escape sequences to get the visible length of a string.
     */
    private static stripAnsi(str: string): string {
        // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ANSI escape codes
        return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
    }

    /**
     * Counts the number of physical terminal rows a set of logical lines will occupy,
     * accounting for line wrapping based on terminal width.
     */
    private countPhysicalRows(lines: string[]): number {
        const columns = process.stdout.columns || 80;
        let rows = 0;
        for (const line of lines) {
            const visibleLen = WatchUi.stripAnsi(line).length;
            rows += visibleLen === 0 ? 1 : Math.ceil(visibleLen / columns);
        }
        return rows;
    }

    private clear() {
        if (!this.isInteractive() || this.lineCount === 0) return;

        process.stdout.write(ANSI.MOVE_UP(this.lineCount));
        process.stdout.write(ANSI.MOVE_TO_COL(1));
        process.stdout.write(ANSI.CLEAR_DOWN);
    }

    render() {
        if (!this.isInteractive()) {
            this.renderFallback();
            return;
        }

        this.clear();
        const lines = this.buildLines();
        process.stdout.write(`${lines.join("\n")}\n`);
        this.lineCount = this.countPhysicalRows(lines);
    }

    private renderFallback() {
        const fileKey = Array.from(this.files.keys())
            .sort((a, b) => a.localeCompare(b))
            .join(",");
        const filesChanged = fileKey !== this.lastFallbackState;

        // Print file changes header once
        if (filesChanged && this.files.size > 0) {
            console.log(`\n${this.timestamp.toLocaleString()}`);
            for (const [filePath, kind] of this.files.entries()) {
                console.log(`[${kind}] ${filePath}`);
            }
            this.lastFallbackState = fileKey;
        }

        for (const [, task] of this.tasks.entries()) {
            const runningKey = `task:${task.name}:running`;
            const doneKey = `task:${task.name}:done`;

            // Print "running" once when task starts
            if (task.status === "running" && !this.printedFallbackItems.has(runningKey)) {
                console.log(`  [${task.name}] ${getTaskLabel(task.name)} running`);
                this.printedFallbackItems.add(runningKey);
            }

            // Stream test output as it comes in (for test:run tasks)
            if (task.name.includes(":test:run") && task.outputLines) {
                for (let i = 0; i < task.outputLines.length; i++) {
                    const outputKey = `task:${task.name}:output:${i}`;
                    if (!this.printedFallbackItems.has(outputKey)) {
                        console.log(`    ${task.outputLines[i]}`);
                        this.printedFallbackItems.add(outputKey);
                    }
                }
            }

            // Print final result once when task completes
            if (!this.printedFallbackItems.has(doneKey)) {
                if (
                    task.status === "success" ||
                    task.status === "error" ||
                    task.status === "warning" ||
                    task.status === "no_changes"
                ) {
                    const statusText =
                        task.status === "success"
                            ? "✔"
                            : task.status === "error"
                              ? "✘"
                              : task.status === "warning"
                                ? "!"
                                : "—";
                    console.log(`  [${task.name}] ${getTaskLabel(task.name)} ${statusText}`);
                    if (task.error) {
                        console.log("    error:");
                        const errorLines = task.error.split("\n").filter((line) => line.trim().length > 0);
                        const maxLines = 10;
                        for (const line of errorLines.slice(0, maxLines)) {
                            console.log(`      ${line}`);
                        }
                        if (errorLines.length > maxLines) {
                            console.log(
                                `      ... ${errorLines.length - maxLines} more line${errorLines.length - maxLines > 1 ? "s" : ""}`,
                            );
                        }
                        if (task.errorLogPath) {
                            console.log(`    full log: ${task.errorLogPath}`);
                        }
                    }
                    this.printedFallbackItems.add(doneKey);
                }
            }
        }

        // Print footer only when transitioning to "watching" state
        if (this.footerMessage === "watching for changes..." && !this.printedFallbackItems.has("footer:watching")) {
            console.log(this.footerMessage);
            this.printedFallbackItems.add("footer:watching");
        }
    }

    startSpinner() {
        if (!this.isInteractive()) return;

        process.stdout.write(ANSI.HIDE_CURSOR);
        this.spinnerInterval = setInterval(() => {
            this.spinnerFrame = (this.spinnerFrame + 1) % BRAILLE_FRAMES.length;
            this.render();
        }, SPINNER_INTERVAL_MS);
    }

    stopSpinner() {
        if (this.spinnerInterval) {
            clearInterval(this.spinnerInterval);
            this.spinnerInterval = null;
        }
        if (this.isInteractive()) {
            process.stdout.write(ANSI.SHOW_CURSOR);
        }
    }

    reset() {
        this.stopSpinner();
        this.files.clear();
        this.tasks.clear();
        this.lineCount = 0;
        this.lastFallbackState = "";
        this.printedFallbackItems.clear();
    }
}
