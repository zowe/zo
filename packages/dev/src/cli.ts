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

import yargs from "yargs";
import { commands } from "./commands";

/** Parses arguments and runs the matching command, rejecting if either fails. */
export async function main(argv: string[]): Promise<void> {
    // Only `make` takes flags that zdev doesn't know, such as -DBuildType=DEBUG. Elsewhere they are typos.
    const passUnknownFlags = argv.includes("make") && !argv.includes("--get-yargs-completions");
    const parser = yargs(argv)
        .scriptName("zdev")
        .usage("$0 <command>\n\nBuild and test the native code on z/OS.")
        .parserConfiguration({ "unknown-options-as-args": passUnknownFlags })
        .options({
            profile: { type: "string", describe: "Profile in config.yaml to use" },
            "ssh-profile": { type: "string", describe: "Zowe SSH profile to connect with" },
            "deploy-dir": { type: "string", describe: "Remote directory to deploy to" },
        })
        .strict()
        .demandCommand(1, "")
        .recommendCommands()
        .completion("completion", "Print a shell completion script")
        .version(false)
        .help()
        .wrap(Math.min(100, process.stdout.columns ?? 100))
        .fail((message, err, failed) => {
            if (err) throw err;
            // An empty message means that no command was given, so the help text is the answer.
            if (!message) failed.showHelp();
            throw new Error(message ? `${message}\nRun \`zdev --help\` to see available commands.` : "");
        });
    for (const command of commands) {
        command.register(parser);
    }
    await parser.parseAsync();
}

export function run(argv: string[]): void {
    main(argv).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        if (message) {
            console.error(`\n${message}`);
        }
        process.exit(process.exitCode ?? 1);
    });
}
