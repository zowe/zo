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

import type { Argv, InferredOptionTypes, Options, PositionalOptions } from "yargs";
import { Remote } from "./remote/Remote";

type Positionals = Record<string, PositionalOptions>;
type Flags = Record<string, Options>;

export interface CommandContext<Args> {
    args: Args;
    /** The z/OS build system. Connects on first use, so commands that never touch it stay local. */
    remote: Remote;
}

interface CommandSpec<P extends Positionals, F extends Flags> {
    /** Command name followed by any positionals, e.g. `sync [paths..]`. */
    name: string;
    describe: string;
    positionals?: P;
    options?: F;
    run(context: CommandContext<InferredOptionTypes<P & F>>): Promise<void> | void;
}

/** A command or group of commands that can be added to a yargs parser. */
export interface Registerable {
    name: string;
    describe: string;
    register(parser: Argv): Argv;
}

// biome-ignore lint/complexity/noBannedTypes: `{}` means "no arguments", unlike Record<string, never>
export function defineCommand<P extends Positionals = {}, F extends Flags = {}>(spec: CommandSpec<P, F>): Registerable {
    const { name, describe, options = {}, run } = spec;
    const positionals: Positionals = spec.positionals ?? {};
    return {
        name,
        describe,
        register: (parser) =>
            parser.command(
                name,
                describe,
                (command) => {
                    for (const [key, positional] of Object.entries(positionals)) {
                        command.positional(key, positional);
                    }
                    return command.options(options);
                },
                async (argv) => {
                    const remote = new Remote({
                        profile: argv.profile as string | undefined,
                        sshProfile: argv.sshProfile as string | undefined,
                        deployDir: argv.deployDir as string | undefined,
                    });
                    try {
                        await run({ args: argv as unknown as InferredOptionTypes<P & F>, remote });
                    } finally {
                        await remote.close();
                    }
                },
            ),
    };
}

/** Groups related commands under one name, e.g. `python build` and `python test`. */
export function defineGroup(spec: { name: string; describe: string; commands: Registerable[] }): Registerable {
    const { name, describe, commands } = spec;
    return {
        name,
        describe,
        register: (parser) =>
            parser.command(name, describe, (group) =>
                commands.reduce((result, command) => command.register(result), group).demandCommand(1, ""),
            ),
    };
}
