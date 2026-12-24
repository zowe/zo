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

import * as childProcess from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { getShortHash } from "../env";
import { DIST_DIR, REPO_ROOT } from "../paths";

// Constants for precompiled Python bindings
const STICKY_MARKER = "Precompiled Python bindings";
const COMMENT_HEADER = "🐍 Precompiled Python bindings";
const RELEASE_TAG = "py-bindings-dev";
const RELEASE_TITLE = "Python Bindings (Dev Artifacts)";
const RELEASE_NOTES =
    "Persistent host for precompiled Python bindings built from pull requests. Not for distribution — assets here are dev artifacts linked from PR comments.";
const TARBALL = path.join(DIST_DIR, "zbind_bin_dist.tar.gz");

/** Runs `gh` with the given args, returning trimmed stdout. */
function gh(args: string[]): string {
    try {
        return childProcess.execFileSync("gh", args, { cwd: REPO_ROOT, encoding: "utf-8" }).trim();
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
            throw new Error(
                'Required executable "gh" was not found on PATH. Install the GitHub CLI: https://cli.github.com/',
            );
        }
        throw err;
    }
}

/**
 * Finds the REST comment id of the most recent comment on the PR that was
 * authored by the current user and contains the sticky marker. Returns null if
 * no such comment exists (so a fresh one should be created).
 */
function findStickyCommentId(prNumber: string): number | null {
    const comments = JSON.parse(gh(["pr", "view", prNumber, "--json", "comments"])).comments as Array<{
        body: string;
        url: string;
        viewerDidAuthor: boolean;
        createdAt: string;
    }>;
    const mine = comments
        .filter((c) => c.viewerDidAuthor && c.body.includes(STICKY_MARKER))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const latest = mine.at(-1);
    if (!latest) {
        return null;
    }
    // gh exposes a GraphQL node id; the numeric REST id needed for PATCH lives in the URL.
    const match = latest.url.match(/#issuecomment-(\d+)/);
    return match ? Number(match[1]) : null;
}

/** Uploads available Python artifacts to the dev prerelease and links them in a sticky PR comment. */
export function postPrecompiledBindings(prNumber: string) {
    if (!/^\d+$/.test(prNumber)) {
        throw new Error("Usage: npm run z:python:post -- <PR_NUMBER>");
    }

    const wheels = fs.existsSync(DIST_DIR)
        ? fs
              .readdirSync(DIST_DIR)
              .filter((name) => name.startsWith("zo-") && name.endsWith(".whl") && !name.endsWith("-py3-none-any.whl"))
        : [];
    if (wheels.length > 1) {
        throw new Error(
            "Multiple zo wheels found in dist/. Keep the wheel you want to post and move the others elsewhere.",
        );
    }
    if (!fs.existsSync(TARBALL) && wheels.length === 0) {
        throw new Error(
            "No Python artifacts found in dist/. Run npm run z:python:pack or npm run z:python:wheel first.",
        );
    }

    const hash = getShortHash();
    const artifacts: Array<{ source: string; name: string; label: string }> = [];
    if (fs.existsSync(TARBALL)) {
        artifacts.push({ source: TARBALL, name: `zbind_bin_dist-pr${prNumber}-${hash}.tar.gz`, label: "Tarball" });
    }
    if (wheels.length) {
        const parts = wheels[0].split("-");
        if (parts.length !== 5 && parts.length !== 6) throw new Error(`Invalid wheel filename: ${wheels[0]}`);
        // A numeric build tag preserves a pip-installable filename while distinguishing PR builds.
        const name = [...parts.slice(0, 2), `1pr${prNumber}g${hash}`, ...parts.slice(-3)].join("-");
        artifacts.push({ source: path.join(DIST_DIR, wheels[0]), name, label: "Wheel" });
    }
    const staging = fs.mkdtempSync(path.join(DIST_DIR, ".python-post-"));
    try {
        const staged = artifacts.map((artifact) => {
            const destination = path.join(staging, artifact.name);
            fs.copyFileSync(artifact.source, destination);
            return destination;
        });
        const wheel = artifacts.find((artifact) => artifact.label === "Wheel");
        if (wheel) {
            const checksum = crypto
                .createHash("sha256")
                .update(fs.readFileSync(path.join(staging, wheel.name)))
                .digest("hex");
            const name = `${wheel.name}.sha256`;
            const destination = path.join(staging, name);
            fs.writeFileSync(destination, `${checksum}  ${wheel.name}\n`);
            staged.push(destination);
            artifacts.push({ source: destination, name, label: "Wheel SHA-256" });
        }
        const repo = gh(["repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);

        // Ensure the shared prerelease exists; create it only the first time.
        let releaseExists = true;
        try {
            childProcess.execFileSync("gh", ["release", "view", RELEASE_TAG], { cwd: REPO_ROOT, stdio: "ignore" });
        } catch {
            releaseExists = false;
        }
        if (!releaseExists) {
            console.log(`Creating prerelease "${RELEASE_TAG}"...`);
            gh(["release", "create", RELEASE_TAG, "--prerelease", "--title", RELEASE_TITLE, "--notes", RELEASE_NOTES]);
        }

        console.log(`Uploading ${artifacts.length} Python artifact(s)...`);
        gh(["release", "upload", RELEASE_TAG, ...staged, "--clobber"]);
        const assets = JSON.parse(gh(["release", "view", RELEASE_TAG, "--json", "assets"])).assets as Array<{
            name: string;
            url: string;
        }>;
        const downloads = artifacts.map((artifact) => ({
            ...artifact,
            url:
                assets.find((asset) => asset.name === artifact.name)?.url ??
                `https://github.com/${repo}/releases/download/${RELEASE_TAG}/${artifact.name}`,
        }));
        const wheelLinks: string[] = [];
        const otherLinks: string[] = [];
        for (const artifact of downloads) {
            const links = artifact.label.startsWith("Wheel") ? wheelLinks : otherLinks;
            links.push(`- **${artifact.label}:** [\`${artifact.name}\`](${artifact.url})`);
        }
        const body = [
            `### ${COMMENT_HEADER}`,
            "",
            `Built from \`${hash}\` on z/OS.`,
            "",
            ...wheelLinks,
            ...(otherLinks.length ? ["", "---", "", "Others:", "", ...otherLinks] : []),
            "",
            `<sub>Hosted as assets on the \`${RELEASE_TAG}\` prerelease (dev artifacts, not for distribution).</sub>`,
        ].join("\n");

        const existingCommentId = findStickyCommentId(prNumber);
        if (existingCommentId != null) {
            console.log(`Updating existing comment ${existingCommentId} on PR #${prNumber}...`);
            const input = path.join(staging, "comment.json");
            fs.writeFileSync(input, JSON.stringify({ body }));
            gh(["api", "--method", "PATCH", `repos/${repo}/issues/comments/${existingCommentId}`, "--input", input]);
        } else {
            console.log(`Posting comment to PR #${prNumber}...`);
            const input = path.join(staging, "comment.md");
            fs.writeFileSync(input, body);
            gh(["pr", "comment", prNumber, "--body-file", input]);
        }

        console.log(`\n✅ ${existingCommentId != null ? "Updated" : "Posted"} Python bindings on PR #${prNumber}`);
        for (const artifact of downloads) console.log(`   ${artifact.label}: ${artifact.url}`);
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}
