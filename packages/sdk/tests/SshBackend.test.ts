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

import { resolve } from "node:path";
import { type IHandlerParameters, ImperativeError, Logger } from "@zowe/imperative";
import SshBackend from "../../cli/src/backend/SshBackend";
import config from "../../cli/src/imperative";
import { SshAuthenticationError, SshErrors, ZSshClient, ZSshUtils } from "../src";

vi.mock("@zowe/zowex-for-zowe-sdk", () => import("../src"));

describe("SSH backend", () => {
    const listDatasets = vi.fn();
    const listDsMembers = vi.fn();
    const resolveDsAlias = vi.fn();
    const listFiles = vi.fn();
    const dispose = vi.fn();
    const client = {
        ds: { listDatasets, listDsMembers, resolveDsAlias },
        uss: { listFiles },
        dispose,
        [Symbol.dispose]: dispose,
    } as unknown as ZSshClient;
    let params: IHandlerParameters;
    let backend: SshBackend;

    beforeEach(() => {
        params = {
            arguments: { host: "example.com", user: "testuser", responseTimeout: 9, serverPath: "/zo" },
            response: { console: { log: vi.fn(), error: vi.fn(), prompt: vi.fn().mockResolvedValue("password") } },
        } as unknown as IHandlerParameters;
        vi.spyOn(ZSshClient, "create").mockResolvedValue(client);
        listDatasets.mockResolvedValue({ success: true, items: [], returnedRows: 0 });
        backend = new SshBackend({ params, profileName: "test" });
    });

    it("registers an absolute SSH module path", () => {
        const [entry] = config.backends;
        expect(entry.profileType).toBe("ssh");
        expect(entry.module).toBe(resolve(__dirname, "../../cli/src/backend/SshBackend"));
    });

    it("connects lazily, shares the connection across calls and disposes once", async () => {
        expect(ZSshClient.create).not.toHaveBeenCalled();
        expect(params.response.console.prompt).not.toHaveBeenCalled();
        const calls = await Promise.all([backend.mvs.dataSet("A"), backend.mvs.dataSet("B")]);
        expect(calls[0]).toEqual({ success: true, commandResponse: null, apiResponse: { items: [], returnedRows: 0 } });
        expect(ZSshClient.create).toHaveBeenCalledTimes(1);
        expect(ZSshClient.create).toHaveBeenCalledWith(
            expect.objectContaining({ ISshSession: expect.objectContaining({ port: 22 }) }),
            { numWorkers: 1, requestTimeout: 9, responseTimeout: 9, serverPath: "/zo", onError: expect.any(Function) },
        );
        expect(listDatasets).toHaveBeenCalledTimes(2);
        expect(dispose).not.toHaveBeenCalled();
        await backend.dispose();
        await backend.dispose();
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it("can be disposed without opening a connection", async () => {
        await backend.dispose();
        expect(ZSshClient.create).not.toHaveBeenCalled();
        expect(dispose).not.toHaveBeenCalled();
    });

    it("returns only dsname by default and ignores TSO options", async () => {
        listDatasets.mockResolvedValue({ items: [{ name: "A.B", volser: "VOL1" }], returnedRows: 1 });
        const result = await backend.mvs.dataSet("A", { tsoAccount: "ACCT", tsoProcedure: "PROC" });
        expect(listDatasets).toHaveBeenCalledWith({ pattern: "A", maxItems: 2 ** 31 - 1 });
        expect(result.apiResponse).toEqual({ items: [{ dsname: "A.B" }], returnedRows: 1 });
    });

    it("maps attributes to z/OSMF names and string values and forwards list options", async () => {
        listDatasets.mockResolvedValue({
            items: [
                {
                    name: "A.B",
                    allocx: 3,
                    volser: "VOL1",
                    volsers: ["VOL1", "VOL2"],
                    blksize: 80,
                    devtype: "3390",
                    dsntype: "PDS",
                    migrated: false,
                    multivolume: true,
                    usedp: 0,
                    lrecl: 80,
                    dsorg: "PO",
                    recfm: undefined,
                },
            ],
            returnedRows: 1,
        });
        const result = await backend.mvs.dataSet("A", {
            attributes: true,
            maxLength: 5,
            start: "A.B",
            responseTimeout: 30,
        });
        expect(listDatasets).toHaveBeenCalledWith({
            pattern: "A",
            attributes: true,
            maxItems: 5,
            start: "A.B",
            responseTimeout: 30,
        });
        expect(ZSshClient.create).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ requestTimeout: 30, responseTimeout: 30 }),
        );
        expect(result).toStrictEqual({
            success: true,
            commandResponse: null,
            apiResponse: {
                items: [
                    {
                        dsname: "A.B",
                        extx: "3",
                        vol: "VOL1",
                        vols: "VOL1 VOL2",
                        blksz: "80",
                        dev: "3390",
                        dsntp: "PDS",
                        migr: "NO",
                        mvol: "YES",
                        used: "0",
                        lrecl: "80",
                        dsorg: "PO",
                    },
                ],
                returnedRows: 1,
            },
        });
    });

    it("applies start inclusively before limiting rows when the server ignores start", async () => {
        const items = ["A.A", "A.B", "A.C", "A.D"].map((name) => ({ name }));
        listDatasets.mockImplementation(({ maxItems }) => ({
            items: items.slice(0, maxItems),
            returnedRows: maxItems,
        }));
        const result = await backend.mvs.dataSet("A", { start: "A.B", maxLength: 2 });
        expect(result.apiResponse).toEqual({ items: [{ dsname: "A.B" }, { dsname: "A.C" }], returnedRows: 2 });
    });

    it.each([undefined, 0])("returns every data set when maxLength is %s", async (maxLength) => {
        const items = Array.from({ length: 1500 }, (_, i) => ({ name: `A.D${1000 + i}` }));
        listDatasets.mockImplementation(({ maxItems }) => ({ items: items.slice(0, maxItems || 1000) }));
        expect((await backend.mvs.dataSet("A", { maxLength })).apiResponse.returnedRows).toBe(1500);
        const fromStart = await backend.mvs.dataSet("A", { maxLength, start: "A.D1100" });
        expect(fromStart.apiResponse.returnedRows).toBe(1400);
        expect(fromStart.apiResponse.items[0]).toEqual({ dsname: "A.D1100" });
    });

    it("rejects an empty data set name before connecting", async () => {
        await expect(backend.mvs.dataSet("")).rejects.toThrow("Specify the data set name.");
        expect(ZSshClient.create).not.toHaveBeenCalled();
    });

    it("logs client errors instead of printing them", async () => {
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const error = vi.fn();
        vi.spyOn(Logger, "getAppLogger").mockReturnValue({ error, debug: vi.fn() } as unknown as Logger);
        await backend.mvs.dataSet("A");
        await vi.mocked(ZSshClient.create).mock.calls[0][1]?.onError?.(new Error("Request timed out"));
        expect(error).toHaveBeenCalledWith("Error: Request timed out");
        expect(consoleError).not.toHaveBeenCalled();
    });

    it.each([{ volume: "VOL1" }, { recall: "wait" }])("rejects %o before connecting", async (options) => {
        await expect(backend.mvs.dataSet("A", options)).rejects.toMatchObject({
            errorCode: "BACKEND_OPTION_NOT_SUPPORTED",
        });
        expect(ZSshClient.create).not.toHaveBeenCalled();
    });

    it("uses the verified private key fallback and closes the test client", async () => {
        params.arguments.privateKey = "/test/key";
        vi.spyOn(ZSshUtils, "isHostVerified").mockReturnValue(true);
        vi.mocked(ZSshClient.create).mockRejectedValueOnce(
            new SshAuthenticationError(new Error("Authentication failed.")),
        );
        await backend.mvs.dataSet("A");
        expect(params.response.console.prompt).toHaveBeenCalledOnce();
        expect(ZSshClient.create).toHaveBeenCalledTimes(3);
        expect(vi.mocked(ZSshClient.create).mock.calls[2][0].ISshSession.password).toBe("password");
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("reports the original error when the password prompt is cancelled", async () => {
        params.arguments.privateKey = "/test/key";
        vi.spyOn(ZSshUtils, "isHostVerified").mockReturnValue(true);
        vi.mocked(params.response.console.prompt).mockResolvedValue("");
        vi.mocked(ZSshClient.create).mockRejectedValueOnce(new SshAuthenticationError(new Error("Key rejected")));
        await expect(backend.mvs.dataSet("A")).rejects.toThrow("Key rejected");
        expect(ZSshClient.create).toHaveBeenCalledOnce();
    });

    it("can be disposed or retried after a failed connection", async () => {
        vi.mocked(ZSshClient.create).mockRejectedValueOnce(new Error("Connection closed"));
        await expect(backend.mvs.dataSet("A")).rejects.toThrow("Connection closed");
        await backend.dispose();
        expect(dispose).not.toHaveBeenCalled();
        await expect(backend.mvs.dataSet("A")).resolves.toMatchObject({ success: true });
        await backend.dispose();
        expect(dispose).toHaveBeenCalledOnce();
    });

    it("preserves SDK errors and adds translated details and tips without logging", async () => {
        listDatasets.mockRejectedValue(
            new ImperativeError({ msg: "Request timed out", errorCode: "ETIMEDOUT", additionalDetails: "original" }),
        );
        const result = backend.mvs.dataSet("A");
        await expect(result).rejects.toBeInstanceOf(ImperativeError);
        await expect(result).rejects.toMatchObject({
            message: "Request timed out",
            errorCode: "ETIMEDOUT",
            additionalDetails: ["original", SshErrors.REQUEST_TIMEOUT.summary, ...SshErrors.REQUEST_TIMEOUT.tips].join(
                "\n",
            ),
        });
        expect(params.response.console.log).not.toHaveBeenCalled();
        expect(params.response.console.error).not.toHaveBeenCalled();
    });

    it("wraps unknown connection errors without changing the message", async () => {
        vi.mocked(ZSshClient.create).mockRejectedValue(
            Object.assign(new Error("Connection closed"), { code: "ECONNREFUSED" }),
        );
        const result = backend.mvs.dataSet("A");
        await expect(result).rejects.toBeInstanceOf(ImperativeError);
        await expect(result).rejects.toMatchObject({ message: "Connection closed", errorCode: "ECONNREFUSED" });
    });

    it("treats undefined, null and false options as not given", async () => {
        const options = { volume: undefined, recall: null as unknown as undefined };
        await expect(backend.mvs.dataSet("A", options)).resolves.toMatchObject({ success: true });
        listDsMembers.mockResolvedValue({ items: [] });
        await expect(backend.mvs.allMembers("A", options)).resolves.toMatchObject({ success: true });
        listFiles.mockResolvedValue({ items: [] });
        await expect(backend.uss.fileList("/a", { filesys: false, symlinks: false })).resolves.toMatchObject({
            success: true,
        });
    });

    describe("allMembers", () => {
        it("returns only member names by default and ignores TSO options", async () => {
            listDsMembers.mockResolvedValue({ items: [{ name: "M1", user: "USER" }, { name: "M2" }] });
            const result = await backend.mvs.allMembers("A.PDS", { tsoAccount: "ACCT", tsoProcedure: "PROC" });
            expect(listDsMembers).toHaveBeenCalledWith({ dsname: "A.PDS", maxItems: 5000 });
            expect(result).toStrictEqual({
                success: true,
                commandResponse: null,
                apiResponse: { items: [{ member: "M1" }, { member: "M2" }], returnedRows: 2 },
            });
        });

        it("maps attributes to the z/OSMF format", async () => {
            const stats = { vers: 1, mod: 0, c4date: "2026/01/02", m4date: "2026/01/03", cnorc: 3, user: "USER" };
            listDsMembers.mockResolvedValue({
                items: [
                    { name: "M1", ...stats, mtime: "16:04:48", sclm: "N" },
                    { name: "M2", mtime: "" },
                ],
            });
            const { apiResponse } = await backend.mvs.allMembers("A.PDS", {
                attributes: true,
                pattern: "M%*",
                maxLength: 9,
                responseTimeout: 30,
            });
            expect(listDsMembers).toHaveBeenCalledWith({
                dsname: "A.PDS",
                attributes: true,
                pattern: "M?*",
                maxItems: 9,
                responseTimeout: 30,
            });
            expect(apiResponse.items).toStrictEqual([
                { member: "M1", ...stats, mtime: "16:04", msec: "48", sclm: "N" },
                { member: "M2" },
            ]);
        });

        it.each([
            { options: {}, rows: 12000, first: "M100000", requests: [5000, 10000, 20000] },
            { options: { maxLength: 6000 }, rows: 6000, first: "M100000", requests: [5000, 6000] },
            { options: { maxLength: 3 }, rows: 3, first: "M100000", requests: [3] },
            { options: { start: "m106000" }, rows: 6000, first: "M106000", requests: [5000, 10000, 20000] },
            { options: { start: "M100002", maxLength: 2 }, rows: 2, first: "M100002", requests: [2, 4] },
        ])("requests only as many members as needed for $options", async ({ options, rows, first, requests }) => {
            const items = Array.from({ length: 12000 }, (_, i) => ({ name: `M${100000 + i}` }));
            listDsMembers.mockImplementation(({ maxItems }) => ({ items: items.slice(0, maxItems) }));
            const { apiResponse } = await backend.mvs.allMembers("A.PDS", options);
            expect(apiResponse.returnedRows).toBe(rows);
            expect(apiResponse.items).toHaveLength(rows);
            expect(apiResponse.items[0]).toEqual({ member: first });
            expect(listDsMembers.mock.calls.map(([request]) => request.maxItems)).toEqual(requests);
        });

        it.each([{ volume: "VOL1" }, { recall: "wait" }])("rejects %o before connecting", async (options) => {
            await expect(backend.mvs.allMembers("A.PDS", options)).rejects.toMatchObject({
                message: `The SSH backend does not support the "${Object.keys(options)[0]}" option for listing data set members.`,
                errorCode: "BACKEND_OPTION_NOT_SUPPORTED",
            });
            expect(ZSshClient.create).not.toHaveBeenCalled();
        });

        it("rejects an empty name before connecting", async () => {
            await expect(backend.mvs.allMembers("")).rejects.toThrow("Specify the data set name.");
            expect(ZSshClient.create).not.toHaveBeenCalled();
        });

        it("reports a missing data set as 404", async () => {
            const msg =
                "Error: Could not list members for 'A.PDS': EDC5049I The specified file name could not be located. (errno 49)";
            listDsMembers.mockRejectedValue(new ImperativeError({ msg, errorCode: "-1" }));
            const result = backend.mvs.allMembers("A.PDS");
            await expect(result).rejects.toBeInstanceOf(ImperativeError);
            await expect(result).rejects.toMatchObject({ message: msg, errorCode: "404" });
        });

        it("keeps the error code of other failures", async () => {
            const msg = "Error: Insufficient permissions for opening data set 'A.PDS' (S913 abend)";
            listDsMembers.mockRejectedValue(new ImperativeError({ msg, errorCode: "-1" }));
            await expect(backend.mvs.allMembers("A.PDS")).rejects.toMatchObject({ message: msg, errorCode: "-1" });
        });
    });

    describe("resolveAlias", () => {
        it("returns the target data set", async () => {
            resolveDsAlias.mockResolvedValue({ success: true, targetDsn: "A.TARGET" });
            const result = await backend.mvs.resolveAlias("a.alias", { responseTimeout: 30, tsoAccount: "ACCT" });
            expect(resolveDsAlias).toHaveBeenCalledWith({ dsname: "a.alias" });
            expect(result).toStrictEqual({
                success: true,
                commandResponse: "Alias 'a.alias' resolved to data set 'A.TARGET'.",
                apiResponse: { alias: "a.alias", targetDsn: "A.TARGET" },
            });
        });

        it("rejects an empty name before connecting", async () => {
            await expect(backend.mvs.resolveAlias("")).rejects.toThrow("Specify the data set name.");
            expect(ZSshClient.create).not.toHaveBeenCalled();
        });

        it("reports a missing alias as 404 and keeps the IDCAMS output", async () => {
            const details = {
                msg: "Could not determine the target data set for the specified alias. Ensure the alias exists and is cataloged.",
                additionalDetails: "IDCAMS failed. IDCAMS output:\nIDC3012I ENTRY A.ALIAS NOT FOUND",
            };
            resolveDsAlias.mockRejectedValue(new ImperativeError({ ...details, errorCode: "-1" }));
            await expect(backend.mvs.resolveAlias("A.ALIAS")).rejects.toMatchObject({
                message: details.msg,
                additionalDetails: details.additionalDetails,
                errorCode: "404",
            });
        });
    });

    describe("fileList", () => {
        const file = {
            name: "f",
            mode: "-rw-r--r--",
            size: 5,
            user: "USER",
            group: "GRP",
            mtime: "2026-01-02T03:04:05",
        };

        it("maps files to the z/OSMF format and includes hidden files", async () => {
            listFiles.mockResolvedValue({ items: [{ ...file, links: 1, filetag: "IBM-1047" }], returnedRows: 1 });
            const result = await backend.uss.fileList("/a", { responseTimeout: 30, tsoAccount: "ACCT" });
            expect(listFiles).toHaveBeenCalledWith({ fspath: "/a", all: true, long: true, responseTimeout: 30 });
            expect(result).toStrictEqual({
                success: true,
                commandResponse: null,
                apiResponse: { items: [file], returnedRows: 1 },
            });
        });

        it.each([
            ["/a/b/", "/a/b"],
            ["/", "/"],
        ])("lists %s as %s", async (path, fspath) => {
            listFiles.mockResolvedValue({ items: [] });
            await backend.uss.fileList(path);
            expect(listFiles).toHaveBeenCalledWith(expect.objectContaining({ fspath }));
        });

        it.each([
            [undefined, 3],
            [0, 3],
            [2, 2],
        ])("applies a maxLength of %s", async (maxLength, count) => {
            listFiles.mockResolvedValue({ items: [file, file, file] });
            const { apiResponse } = await backend.uss.fileList("/a", { maxLength });
            expect(apiResponse.items).toHaveLength(count);
            expect(apiResponse.returnedRows).toBe(count);
        });

        it.each([
            { group: "GRP" },
            { user: 0 },
            { name: "*.c" },
            { size: "+1M" },
            { mtime: -1 },
            { perm: "755" },
            { type: "f" },
            { depth: 2 },
            { filesys: true },
            { symlinks: true },
        ])("rejects %o before connecting", async (options) => {
            await expect(backend.uss.fileList("/a", options)).rejects.toMatchObject({
                errorCode: "BACKEND_OPTION_NOT_SUPPORTED",
            });
            expect(ZSshClient.create).not.toHaveBeenCalled();
        });

        it("rejects an empty path before connecting", async () => {
            await expect(backend.uss.fileList(" ")).rejects.toThrow("Specify the USS file name.");
            expect(ZSshClient.create).not.toHaveBeenCalled();
        });

        it("reports a missing path as 404", async () => {
            listFiles.mockRejectedValue(
                new ImperativeError({
                    msg: "Error: could not list USS files: '/a' rc: '-1'",
                    additionalDetails: "  Details:\nPath '/a' does not exist\n",
                    errorCode: "-1",
                }),
            );
            await expect(backend.uss.fileList("/a")).rejects.toMatchObject({ errorCode: "404" });
        });
    });

    it("leaves operations that the server cannot perform undefined", () => {
        expect(Object.keys(backend.mvs)).toEqual(["dataSet", "allMembers", "resolveAlias"]);
        expect(Object.keys(backend.uss)).toEqual(["fileList"]);
    });
});
