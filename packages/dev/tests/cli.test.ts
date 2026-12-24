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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeZos } from "./fixtures/FakeZos";

// Work on a small throwaway repository, so tests never touch real sources, downloads, or the upload cache.
const paths = vi.hoisted(() => ({ root: "" }));
vi.mock("../src/paths", async (importOriginal) => {
    const { toPosixPath } = await importOriginal<typeof import("../src/paths")>();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "zdev-test-"));
    paths.root = root;
    return {
        REPO_ROOT: root,
        NATIVE_DIR: path.join(root, "native"),
        DIST_DIR: path.join(root, "dist"),
        CACHE_DIR: path.join(root, ".cache"),
        toPosixPath,
    };
});

const settings = vi.hoisted(() => ({ current: {} as object }));
vi.mock("../src/config", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/config")>()),
    loadConfig: () => settings.current,
}));

vi.mock("../src/ui/spinner", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../src/ui/spinner")>()),
    startSpinner: () => ({ stop: () => {} }),
}));

import { main } from "../src/cli";

let zos: FakeZos;

const native = (file: string) => path.join(paths.root, "native", file);
const write = (file: string, content = file) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
};
/** Changes a file and moves its modified time forward, since writes can land within the same tick. */
const modify = (file: string) => {
    fs.writeFileSync(file, "changed");
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(file, later, later);
};

beforeEach(async () => {
    vi.stubEnv("CI", undefined);
    vi.stubEnv("ZOWE_NATIVE_DEBUG", undefined);
    vi.stubEnv("GITHUB_EVENT_NAME", undefined);
    vi.stubEnv("ZOWE_WATCH_SIMPLE", "1");
    for (const method of ["log", "warn", "error"] as const) {
        vi.spyOn(console, method).mockImplementation(() => {});
    }
    write(path.join(paths.root, "package.json"), JSON.stringify({ version: "1.0.0" }));
    write(native("c/zo.cpp"), "int x[1];\n");
    write(native("c/test/zo.test.cpp"));
    write(native("c/.clang-format"));

    zos = await new FakeZos().start();
    zos.dirs.add("build");
    settings.current = {
        sshProfile: { host: "127.0.0.1", port: zos.port, user: "tester", password: "secret" },
        hostFingerprint: zos.fingerprint,
        deployDir: "./build",
        preBuildCmd: "export READY=1",
        testEnv: { ZNP_ONE: "from config", ZNP_TWO: "from config" },
    };
});

afterEach(async () => {
    process.exitCode = undefined;
    vi.unstubAllEnvs();
    await zos.stop();
    fs.rmSync(path.join(paths.root, "native"), { recursive: true });
    fs.rmSync(path.join(paths.root, ".cache"), { recursive: true, force: true });
});

describe("sync", () => {
    it("uploads everything in EBCDIC the first time", async () => {
        await main(["sync"]);
        expect(zos.list("build")).toEqual(["c/.clang-format", "c/test/zo.test.cpp", "c/zo.cpp", "package.json"]);
        expect(zos.files.get("build/c/zo.cpp")?.toString("hex")).toBe("8995a340a7adf1bd5e15");
    });

    it("then uploads only changes and deletes removed files", async () => {
        await main(["sync"]);
        const uploaded = new Map(zos.files);
        zos.files.set("build/c/zo.cpp", Buffer.from("untouched"));
        await main(["sync"]);
        expect(zos.files.get("build/c/zo.cpp")?.toString()).toBe("untouched");

        modify(native("c/zo.cpp"));
        write(native("c/new/added.cpp"));
        fs.rmSync(native("c/test/zo.test.cpp"));
        await main(["sync"]);
        expect(zos.list("build")).toEqual(["c/.clang-format", "c/new/added.cpp", "c/zo.cpp", "package.json"]);
        expect(zos.files.get("build/c/zo.cpp")).not.toEqual(uploaded.get("build/c/zo.cpp"));
    });

    it("uploads a file restored with an older modified time", async () => {
        await main(["sync"]);
        zos.files.delete("build/c/zo.cpp");
        fs.utimesSync(native("c/zo.cpp"), new Date(0), new Date(0));
        await main(["sync"]);
        expect(zos.list("build")).toContain("c/zo.cpp");
    });

    it("uploads the sources that make cannot connect to a changed header", async () => {
        for (const file of ["c/zut.hpp", "c/zam.h", "c/zut.cpp", "c/zam.c", "c/examples/x/x.c"]) write(native(file));
        await main(["sync"]);
        const syncAfter = async (file: string) => {
            for (const name of zos.list("build")) if (name !== "package.json") zos.files.delete(`build/${name}`);
            modify(native(file));
            await main(["sync"]);
            return zos.list("build").filter((name) => name !== "package.json");
        };
        expect(await syncAfter("c/zut.hpp")).toEqual(["c/test/zo.test.cpp", "c/zut.hpp"]);
        expect(await syncAfter("c/zam.h")).toEqual(["c/test/zo.test.cpp", "c/zam.c", "c/zam.h"]);
        expect(await syncAfter("c/zut.cpp")).toEqual(["c/zut.cpp"]);

        // Also when the header itself was already uploaded by path
        modify(native("c/zam.h"));
        await main(["sync", "c/zam.h"]);
        zos.files.delete("build/c/zam.c");
        await main(["sync"]);
        expect(zos.list("build")).toContain("c/zam.c");
    });

    it("uploads the versioned sources when the version changes", async () => {
        await main(["sync"]);
        zos.files.delete("build/c/zo.cpp");
        write(path.join(paths.root, "package.json"), JSON.stringify({ version: "2.0.0" }));
        await main(["sync"]);
        expect(zos.list("build")).toContain("c/zo.cpp");
    });

    it("does not upload downloaded test reports as changes", async () => {
        await main(["sync"]);
        write(native("c/test/test-results.xml"));
        await main(["sync"]);
        expect(zos.list("build")).not.toContain("c/test/test-results.xml");
    });

    it("uploads everything again with --force or when no earlier upload finished", async () => {
        await main(["sync"]);
        zos.files.delete("build/c/zo.cpp");
        await main(["sync", "--force"]);
        expect(zos.list("build")).toHaveLength(4);

        // Other commands can create the deploy directory without uploading the sources.
        zos.files.clear();
        await main(["sync", "c/zo.cpp"]);
        await main(["sync"]);
        expect(zos.list("build")).toHaveLength(4);
    });

    it("creates missing parents of the deploy directory", async () => {
        settings.current = { ...settings.current, deployDir: "./a/b/build" };
        await main(["sync"]);
        expect(zos.scripts).toEqual(["export READY=1\nmkdir -p ./a/b/build"]);
        expect(zos.list("a/b/build")).toHaveLength(4);
    });

    it("uploads only the given paths, even if unchanged", async () => {
        await main(["sync"]);
        zos.files.clear();
        await main(["sync", "c/test", "../native/c/zo.cpp"]);
        expect(zos.list("build")).toEqual(["c/test/zo.test.cpp", "c/zo.cpp"]);
        await main(["sync", native("c/.clang-format")]);
        expect(zos.list("build")).toContain("c/.clang-format");
    });

    it("rejects paths that are missing or outside of the native folder", async () => {
        await expect(main(["sync", "c/nope.cpp"])).rejects.toThrow("'c/nope.cpp' was not found");
        await expect(main(["sync", "../package.json"])).rejects.toThrow("outside of the native folder");
        expect(zos.files.size).toBe(0);
    });

    it("sends every file again after an upload fails", async () => {
        await main(["sync"]);
        zos.locked.add("build/c/zo.cpp");
        await expect(main(["sync", "--force"])).rejects.toThrow("Failed to upload ./build/c/zo.cpp");
        zos.locked.clear();
        zos.files.delete("build/c/zo.cpp");
        await main(["sync"]);
        expect(zos.list("build")).toContain("c/zo.cpp");
    });
});

describe("build and test", () => {
    it("uploads, builds, tests, and downloads results over one connection", async () => {
        vi.stubEnv("ZNP_TWO", "local");
        zos.files.set("build/c/test/test-results.xml", Buffer.from([0x4c, 0xa7, 0x6e]));
        await main(["test", "zo > it's"]);
        expect(zos.list("build")).toContain("c/zo.cpp");
        expect(zos.scripts).toEqual([
            "export READY=1\ncd ./build/c && make all tests",
            `export READY=1\ncd ./build/c/test && ZNP_ONE="from config" ZNP_TWO="local" ./build-out/ztest_runner 'zo > it'\\''s'`,
        ]);
        expect(fs.readFileSync(native("c/test/test-results.xml"), "utf-8")).toBe("<x>");
        expect(zos.connections).toBe(1);
    });

    it("skips the upload with --no-sync", async () => {
        await main(["build", "--no-sync"]);
        expect(zos.files.size).toBe(0);
        expect(zos.scripts).toHaveLength(1);
    });

    it("stops with the compiler output when the build fails", async () => {
        zos.onScript = () => ({ stderr: "CCN5274 no matching function\n", code: 8 });
        await expect(main(["test", "--no-sync"])).rejects.toThrow("CCN5274 no matching function");
        expect(zos.scripts).toHaveLength(1);
        expect(process.exitCode).toBe(8);
    });

    it("still downloads results when tests fail, and reports the failure", async () => {
        zos.dirs.add("build/c/test");
        zos.files.set("build/c/test/test-results.xml", Buffer.from([0x4c]));
        zos.onScript = (script) => ({ code: script.includes("ztest_runner") ? 1 : 0 });
        await main(["test", "--no-sync"]);
        expect(fs.existsSync(native("c/test/test-results.xml"))).toBe(true);
        expect(process.exitCode).toBe(1);
    });

    it("passes make flags through", async () => {
        await main(["make", "zo", "-DBuildType=DEBUG"]);
        expect(zos.scripts[0]).toContain("make zo -DBuildType=DEBUG");
    });

    it("hides credentials in URLs when a command fails", async () => {
        zos.onScript = () => ({ stderr: "clone https://me:token@example.com failed", code: 1 });
        await expect(main(["make"])).rejects.toThrow("https://[redacted]@example.com");
    });
});

describe("examples", () => {
    it("deploys and builds the selected example", async () => {
        write(path.join(paths.root, "examples/jsonrpc-ssh/server.cpp"));
        write(path.join(paths.root, "examples/jsonrpc-ssh/client.ts"));
        write(native("c/zjson.hpp"));
        for (const dir of ["build", "build/examples", "build/examples/jsonrpc-ssh"]) zos.dirs.add(dir);
        await main(["examples", "jsonrpc-ssh"]);
        expect(zos.list("build/examples/jsonrpc-ssh")).toEqual(["server.cpp", "zjson.hpp"]);
        expect(zos.scripts.at(-1)).toContain(
            "cd ./build/examples/jsonrpc-ssh && ibm-clang++64 -std=c++17 -o server server.cpp",
        );
        await expect(main(["examples", "nope"])).rejects.toThrow("Invalid values");
    });
});

describe("watch", () => {
    it("uploads and builds each change until the connection closes", async () => {
        await main(["sync"]);
        zos.files.clear();
        const watching = main(["watch"]);
        await vi.waitFor(() =>
            expect(console.log).toHaveBeenCalledWith(expect.stringContaining("watching for changes")),
        );
        // Give the file watcher time to finish its initial scan, which it does not report.
        await new Promise((resolve) => setTimeout(resolve, 500));
        modify(native("c/zo.cpp"));
        await vi.waitFor(() => expect(zos.scripts).toEqual(["export READY=1\ncd ./build/c\nmake"]), 8000);
        expect(zos.list("build")).toEqual(["c/zo.cpp"]);
        zos.disconnect();
        await watching;
    });
});

describe("completion", () => {
    it("suggests commands", async () => {
        // Yargs exits once it has printed suggestions, which Vitest reports as an error.
        await expect(main(["--get-yargs-completions", "zdev", "bu"])).rejects.toThrow(
            'process.exit unexpectedly called with "0"',
        );
        expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/^build/));
    });
});

describe("errors", () => {
    it("rejects unknown commands and options without connecting", async () => {
        await expect(main(["bild"])).rejects.toThrow("Did you mean build?");
        await expect(main(["build", "--nope"])).rejects.toThrow("nope");
        await expect(main(["test", "--no-snyc"])).rejects.toThrow("snyc");
        expect(zos.connections).toBe(0);
    });

    it("refuses to connect when the host key does not match", async () => {
        settings.current = { ...settings.current, hostFingerprint: "0".repeat(64) };
        await expect(main(["build"])).rejects.toThrow("Host key mismatch");
        expect(zos.files.size).toBe(0);
    });
});
