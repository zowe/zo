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

describe("SSH data set backend", () => {
    const listDatasets = vi.fn();
    const dispose = vi.fn();
    const client = { ds: { listDatasets }, dispose, [Symbol.dispose]: dispose } as unknown as ZSshClient;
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
});
