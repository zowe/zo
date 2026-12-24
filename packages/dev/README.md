# zdev

`zdev` uploads, builds, and tests this repository's native code on z/OS. It is a private package: it is never published, and it runs from its TypeScript sources, so it has no build step.

Run `npm install` at the repository root first, which links the `zdev` command. Without that, `npx` looks for an unrelated package named `zdev` in the npm registry.

```sh
npx zdev init       # create config.yaml
npx zdev doctor     # check the z/OS build environment
npx zdev test       # upload changes, build, and run the native tests
npx zdev --help     # list every command
```

To run `zdev` without `npx`, from any directory, install it globally:

```sh
npm install -g ./packages/dev
```

This links to your checkout instead of copying it, so it stays up to date. It always works on that checkout, even when you run it from another one.

For tab completion, add the output of `zdev completion` to your shell profile.

## Adding a command

1. Create a file in `src/commands`:

   ```ts
   import { defineCommand } from "../command";
   import { sh } from "../shell";

   export const listings = defineCommand({
       name: "listings [name]",
       describe: "Show compiler listings",
       positionals: { name: { type: "string", describe: "Source file to show" } },
       options: { all: { type: "boolean", default: false, describe: "Include old listings" } },
       run: async ({ args, remote }) => {
           console.log(await remote.run(sh`cd ${remote.dirs.c} && ls ${args.name}`));
       },
   });
   ```

2. Add it to the list in `src/commands/index.ts`. Help text and argument checks come from the definition.

`args` is typed from `positionals` and `options`. `remote` is the z/OS system from `config.yaml`. It connects the first time you use it and closes by itself, so a command that never uses it works offline.

| Method                     | Purpose                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `remote.run(command)`      | Run a shell command and return its output. Runs `preBuildCmd` first.                |
| `remote.make(targets)`     | Run `make` with the flags for the current build type.                               |
| `remote.sync()`            | Upload local changes in the `native` folder.                                        |
| `remote.fetch(files, { to })` | Download files, converting them from EBCDIC unless `binary` is set.              |
| `remote.sftp(action)`      | Use an SFTP session directly.                                                       |
| `remote.dirs`              | Paths inside the deploy directory.                                                  |

Commands that fail reject with the remote output, so there is usually nothing to catch.

Always build shell commands with `` sh`...` ``. It quotes each interpolated value, so spaces and special characters in arguments are safe. Use `raw()` only for shell syntax that you wrote yourself.

## Tests

`npm test --workspace=packages/dev` runs without a mainframe. `tests/fixtures/FakeZos.ts` is an in-memory SSH and SFTP server that records what each command sends, and `tests/cli.test.ts` shows how to use it.
