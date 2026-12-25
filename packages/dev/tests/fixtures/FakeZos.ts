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
import * as path from "node:path";
import { type Connection, type ParsedKey, Server, type ServerChannel, type SFTPWrapper, utils } from "ssh2";

const { OPEN_MODE, STATUS_CODE } = utils.sftp;

interface ShellResult {
    stdout?: string;
    stderr?: string;
    code?: number;
}

/** An SSH server that records the scripts it is sent and keeps uploaded files in memory. */
export class FakeZos {
    public readonly scripts: string[] = [];
    public readonly files = new Map<string, Buffer>();
    public readonly dirs = new Set<string>(["."]);
    /** Files that refuse to be written. */
    public readonly locked = new Set<string>();
    public connections = 0;
    /** Decides what a script prints and returns. Scripts succeed silently by default. */
    public onScript: (script: string) => ShellResult = () => ({});
    public port = 0;
    public readonly fingerprint: string;
    private readonly server: Server;
    private readonly clients = new Set<Connection>();

    constructor() {
        // Not ssh2's own generator, which now and then produces a key that it cannot parse.
        const { privateKey } = crypto.generateKeyPairSync("ec", {
            namedCurve: "P-256",
            privateKeyEncoding: { type: "sec1", format: "pem" },
            publicKeyEncoding: { type: "spki", format: "pem" },
        });
        const publicKey = (utils.parseKey(privateKey) as ParsedKey).getPublicSSH();
        this.fingerprint = `SHA256:${crypto.createHash("sha256").update(publicKey).digest("base64").replace(/=+$/, "")}`;
        this.server = new Server({ hostKeys: [privateKey] }, (client) => this.handleClient(client));
    }

    public async start(): Promise<this> {
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        this.port = (this.server.address() as { port: number }).port;
        return this;
    }

    /** Drops every open connection, as an unreachable host would. */
    public disconnect(): void {
        for (const client of this.clients) client.end();
    }

    public async stop(): Promise<void> {
        this.disconnect();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    /** Uploaded paths, relative to `dir`. */
    public list(dir: string): string[] {
        return [...this.files.keys()]
            .filter((file) => file.startsWith(`${dir}/`))
            .map((file) => file.slice(dir.length + 1))
            .sort((a, b) => a.localeCompare(b));
    }

    private handleClient(client: Connection) {
        this.connections++;
        this.clients.add(client);
        client.on("close", () => this.clients.delete(client));
        client.on("error", () => {});
        client.on("authentication", (ctx) => ctx.accept());
        client.on("ready", () => {
            client.on("session", (accept) => {
                const session = accept();
                session.on("exec", (acceptExec) => {
                    const channel = acceptExec();
                    channel.exit(0);
                    channel.end();
                });
                session.on("shell", (acceptShell) => this.handleShell(acceptShell()));
                session.on("sftp", (acceptSftp) => this.handleSftp(acceptSftp()));
            });
        });
    }

    private handleShell(channel: ServerChannel) {
        let script = "";
        const finish = () => {
            // The watcher first sends "echo" on its own, to wait for the shell to be ready.
            const body = script.replace(/^echo\n/, "").replace(/\s*exit \$\?\n$/, "");
            this.scripts.push(body);
            for (const [, dir] of body.matchAll(/^mkdir -p (\S+)$/gm)) {
                this.dirs.add(path.posix.normalize(dir));
            }
            const { stdout = "", stderr = "", code = 0 } = this.onScript(body);
            if (stderr) channel.stderr.write(stderr);
            if (stdout) channel.write(stdout);
            channel.exit(code);
            channel.end();
        };
        channel.on("data", (data: Buffer) => {
            script += data.toString();
            if (script === "echo\n") channel.write("\n");
            if (script.endsWith("exit $?\n")) finish();
        });
    }

    private handleSftp(sftp: SFTPWrapper) {
        const handles = new Map<number, string>();
        let nextHandle = 0;
        const resolve = (name: string) => path.posix.normalize(name).replace(/\/$/, "");
        const attrs = (size: number) => ({ mode: 0o644, uid: 0, gid: 0, size, atime: 0, mtime: 0 });
        const stat = (id: number, name: string) => {
            const file = this.files.get(resolve(name));
            if (file == null && !this.dirs.has(resolve(name))) {
                sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
            } else {
                sftp.attrs(id, attrs(file?.length ?? 0));
            }
        };
        sftp.on("OPEN", (id, name, flags) => {
            const file = resolve(name);
            if ((flags & OPEN_MODE.WRITE) !== 0) {
                if (this.locked.has(file) || !this.dirs.has(path.posix.dirname(file))) {
                    sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
                    return;
                }
                this.files.set(file, Buffer.alloc(0));
            } else if (!this.files.has(file)) {
                sftp.status(id, STATUS_CODE.NO_SUCH_FILE);
                return;
            }
            const handle = Buffer.alloc(4);
            handle.writeUInt32BE(nextHandle);
            handles.set(nextHandle++, file);
            sftp.handle(id, handle);
        });
        const fileOf = (handle: Buffer) => handles.get(handle.readUInt32BE(0)) as string;
        sftp.on("WRITE", (id, handle, offset, data) => {
            const file = fileOf(handle);
            const old = this.files.get(file) as Buffer;
            const content = Buffer.alloc(Math.max(old.length, offset + data.length));
            old.copy(content);
            data.copy(content, offset);
            this.files.set(file, content);
            sftp.status(id, STATUS_CODE.OK);
        });
        sftp.on("READ", (id, handle, offset, length) => {
            const content = this.files.get(fileOf(handle)) as Buffer;
            if (offset >= content.length) {
                sftp.status(id, STATUS_CODE.EOF);
            } else {
                sftp.data(id, content.subarray(offset, offset + length));
            }
        });
        sftp.on("CLOSE", (id) => sftp.status(id, STATUS_CODE.OK));
        sftp.on("STAT", stat);
        sftp.on("LSTAT", stat);
        sftp.on("FSTAT", (id, handle) => stat(id, fileOf(handle)));
        sftp.on("FSETSTAT", (id) => sftp.status(id, STATUS_CODE.OK));
        sftp.on("SETSTAT", (id) => sftp.status(id, STATUS_CODE.OK));
        sftp.on("MKDIR", (id, name) => {
            const dir = resolve(name);
            const created = !this.dirs.has(dir) && this.dirs.has(path.posix.dirname(dir));
            if (created) this.dirs.add(dir);
            sftp.status(id, created ? STATUS_CODE.OK : STATUS_CODE.FAILURE);
        });
        sftp.on("REMOVE", (id, name) => {
            sftp.status(id, this.files.delete(resolve(name)) ? STATUS_CODE.OK : STATUS_CODE.NO_SUCH_FILE);
        });
    }
}
