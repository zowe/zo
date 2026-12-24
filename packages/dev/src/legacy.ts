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

import { run } from "./cli";

/** Commands of the former scripts/buildTools.ts, which `npm run tools` still accepts, and their replacements. */
export const legacyCommands: Record<string, string[]> = {
    artifacts: ["artifacts"],
    build: ["build", "--no-sync"],
    "build:chdsect": ["chdsect"],
    "build:swig": ["swig", "build"],
    clean: ["clean"],
    delete: ["delete"],
    "has:swig": ["swig", "check"],
    imports: ["imports"],
    make: ["make"],
    package: ["package"],
    "python:build": ["python", "build"],
    "python:pack": ["python", "pack"],
    "python:post": ["python", "post"],
    "python:swig:install": ["swig", "install"],
    "python:test": ["python", "test"],
    "python:wheel": ["python", "wheel"],
    "python:wheel:clean": ["python", "wheel-clean"],
    "python:wheel:test": ["python", "wheel-test"],
    rebuild: ["build", "--force"],
    test: ["test", "--no-sync"],
    upload: ["sync", "--force"],
    watch: ["watch"],
    "watch:test": ["watch", "--test"],
};

/** Replaces an old command name, which may follow options such as `--profile=name`. */
export function translateLegacyArgs(args: string[]): string[] {
    const index = args.findIndex((arg) => !arg.startsWith("-"));
    return args.flatMap((arg, i) => (i === index ? (legacyCommands[arg] ?? [arg]) : [arg]));
}

if (require.main === module) {
    run(translateLegacyArgs(process.argv.slice(2)));
}
