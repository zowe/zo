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
import * as os from "node:os";
import * as path from "node:path";
import type { Readable, Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BackupUtils } from "../src/BackupUtils";
import type { CommandRequest } from "../src/doc/rpc";
import { RpcClientApi } from "../src/RpcClientApi";

const ARCHIVE = "archive content";

// Simulates the server: "readFile" writes the archive to the stream and "writeFile" reads the stream
class FakeClient extends RpcClientApi {
    public uploaded = "";
    public failOn?: string;
    public mock = vi.fn(async (request: CommandRequest & Record<string, unknown>) => {
        if (request.command === this.failOn) {
            throw new Error(`${request.command} failed`);
        }
        if (request.command === "readFile") {
            const stream = (request.stream as () => Writable)();
            await new Promise<void>((resolve) => stream.end(ARCHIVE, resolve));
        } else if (request.command === "writeFile") {
            for await (const chunk of (request.stream as () => Readable)()) {
                this.uploaded += chunk.toString();
            }
        }
        return { success: true, file: request.file, resourceCount: 1 };
    });
    public request = this.mock as unknown as RpcClientApi["request"];

    public commands(): string[] {
        return this.mock.mock.calls.map((call) => call[0].command);
    }
}

describe("BackupUtils", () => {
    let client: FakeClient;
    let tempDir: string;
    let localFile: string;

    beforeEach(() => {
        client = new FakeClient();
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "zowex-backup-test-"));
        localFile = path.join(tempDir, "backup.pax");
    });

    afterEach(() => {
        fs.rmSync(tempDir, { recursive: true, force: true });
    });

    describe("backupToFile", () => {
        it("should create, download, and delete the remote archive", async () => {
            const response = await BackupUtils.backupToFile(client, ["MY.VSAM", "/u/me/dir"], localFile, {
                volume: "WRK001",
                primarySpace: 5,
            });

            expect(client.commands()).toEqual(["createBackup", "readFile", "deleteFile"]);
            const createRequest = client.mock.mock.calls[0][0];
            expect(createRequest).toMatchObject({
                resources: ["MY.VSAM", "/u/me/dir"],
                volume: "WRK001",
                primarySpace: 5,
            });
            expect(createRequest.file).toMatch(/^\/tmp\/zowex-backup-[0-9a-f-]+\.pax$/);
            expect(client.mock.mock.calls[1][0]).toMatchObject({ fspath: createRequest.file, encoding: "binary" });
            expect(client.mock.mock.calls[2][0]).toMatchObject({ fspath: createRequest.file });
            expect(response.resourceCount).toBe(1);
            expect(fs.readFileSync(localFile, "utf-8")).toBe(ARCHIVE);
        });

        it("should not overwrite a local file", async () => {
            fs.writeFileSync(localFile, "keep");
            await expect(BackupUtils.backupToFile(client, ["MY.VSAM"], localFile)).rejects.toThrow("already exists");
            expect(client.mock).not.toHaveBeenCalled();
            expect(fs.readFileSync(localFile, "utf-8")).toBe("keep");
        });

        it("should delete the remote archive and the local file if the download fails", async () => {
            client.failOn = "readFile";
            await expect(
                BackupUtils.backupToFile(client, ["MY.VSAM"], localFile, { remoteFile: "/u/me/x.pax" }),
            ).rejects.toThrow("readFile failed");
            expect(client.mock).toHaveBeenLastCalledWith({ command: "deleteFile", fspath: "/u/me/x.pax" });
            expect(fs.existsSync(localFile)).toBe(false);
        });
    });

    describe("restoreFromFile", () => {
        beforeEach(() => {
            fs.writeFileSync(localFile, ARCHIVE);
        });

        it("should upload, restore, and delete the remote archive", async () => {
            await BackupUtils.restoreFromFile(client, localFile, { replace: true, jobCard: "//J JOB 1" });

            expect(client.commands()).toEqual(["createFile", "writeFile", "restoreBackup", "deleteFile"]);
            const remoteFile = client.mock.mock.calls[0][0].fspath;
            expect(client.mock.mock.calls[0][0]).toMatchObject({ permissions: "600" });
            expect(client.mock.mock.calls[1][0]).toMatchObject({
                fspath: remoteFile,
                encoding: "binary",
                contentLen: ARCHIVE.length,
            });
            expect(client.mock.mock.calls[2][0]).toEqual({
                command: "restoreBackup",
                file: remoteFile,
                replace: true,
                jobCard: "//J JOB 1",
            });
            expect(client.uploaded).toBe(ARCHIVE);
        });

        it("should pass the catalog and the new names to the restore", async () => {
            const rename = ["MY.VSAM=MY.VSAM.COPY", "/u/me/dir=/u/me/dir.copy"];
            await BackupUtils.restoreFromFile(client, localFile, {
                remoteFile: "/u/me/x.pax",
                catalog: "UCAT.TEST",
                rename,
            });

            expect(client.mock.mock.calls[2][0]).toEqual({
                command: "restoreBackup",
                file: "/u/me/x.pax",
                catalog: "UCAT.TEST",
                rename,
            });
        });

        it("should delete the remote archive if the restore fails", async () => {
            client.failOn = "restoreBackup";
            await expect(BackupUtils.restoreFromFile(client, localFile)).rejects.toThrow("restoreBackup failed");
            expect(client.commands().at(-1)).toBe("deleteFile");
        });

        it("should ignore a failure to delete the remote archive", async () => {
            client.failOn = "deleteFile";
            await expect(BackupUtils.restoreFromFile(client, localFile)).resolves.toMatchObject({ success: true });
        });
    });
});
