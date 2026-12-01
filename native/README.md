# Miscellaneous Native Development Notes

## Build directory on a dedicated zFS

Use a dedicated 500-cylinder zFS at `~/zo-build` to keep builds out of your home filesystem.
Run these Zowe CLI commands locally, replacing `zosmf_dev`, `YOURID`, and `/u/yourid` for your environment.
The mount directory must be empty; use its absolute z/OS path.

```sh
zowe files create zfs YOURID.ZO.BUILD.ZFS \
  --cyls-pri 500 --zosmf-profile zosmf_dev
zowe files create dir /u/yourid/zo-build --zosmf-profile zosmf_dev
zowe files mount fs YOURID.ZO.BUILD.ZFS /u/yourid/zo-build \
  --mode rdwr --zosmf-profile zosmf_dev
zowe files list fs --path /u/yourid/zo-build --zosmf-profile zosmf_dev
```

Confirm the listing shows your zFS mounted read/write. Add site-specific SMS classes or `--volumes` to the
[create command](https://docs.zowe.org/stable/web_help/docs/zowe_zos-files_create_zos-file-system) if required.

In the repository's local `config.yaml`, set `deployDir` in your active build profile to `~/zo-build`:

```yaml
deployDir: ~/zo-build
```

Run `npm run z:rebuild`. If testing with a custom `serverPath` in your SSH profile, use `~/zo-build/c/build-out`.

`npm run z:delete` deletes the build contents and accepts `EDC5114I` (`EBUSY`) from the mounted root as a warning;
the zFS stays mounted. After an IPL, check the mount before building and repeat the mount command if needed.

## Metal C/C/C++ & HLASM

The following sections relate to code in the `native/c` folder.

### Logging

The C++ application uses `ZLogger` for command and server logging in every build, without requiring Metal C. Both `LOG_*` and `ZLOG_*` macros are available from `zlogger.hpp`, including in shared command handlers. Ordinary commands write to `~/.zowex/logs/zowex.log`; `ZServer::run` selects server mode before starting workers, so server and handler messages share `~/.zowex/logs/zowex_server.log`. Logs remain per-user, with newly created directories restricted to `0700` and files to `0600`.

Only Debug builds (`make -DBuildType=DEBUG`) define `ZLOG_ENABLE`, enabling the Metal C instrumentation macros and linking their logger. Metal C records use a separate `zowex_metal.log` file so BSAM cannot overwrite C++ logs. C++ messages always use standard file I/O, even in Debug builds. The former `make -DZLOG_ENABLE=1` option is no longer needed for C++ logging and does not enable Metal C instrumentation outside Debug builds.

When switching build types, force a rebuild with `make -u -DBuildType=DEBUG` or `make -u -DBuildType=RELEASE`; object files share an output directory.

You can call the logger directly:

```cpp
int main() {
  ZLogger::get_instance().trace("This is a trace message: %s", "details here");
}
```

Or, you can use the macros:

```cpp
LOG_INFO("Command progress: %d records processed", count);
ZLOG_TRACE("Detailed command diagnostics");
```

Metal C has a similar set of macros in the format `ZLOGXMSG`:

```c
ZLOGDMSG("Debug message");
```

Where `X` is the desired log level for the message (outlined below in the "Log Levels" section).

#### Log Levels

The logger supports the following log levels (in order of verbosity):

- `TRACE` (T) - Most verbose, includes all debugging information
- `DEBUG` (D) - Debugging information
- `INFO` (I) - General informational messages
- `WARN` (W) - Warning messages (default)
- `ERROR` (E) - Error messages
- `FATAL` (F) - Fatal errors that may cause program termination
- `OFF` - Disable all logging

#### Configuration

Set the log level for `zo` using the `ZO_LOG_LEVEL` environment variable:

```bash
# Start zo in interactive mode with log level "TRACE"
ZO_LOG_LEVEL=TRACE ./zo --it
```

`ZO_LOG_LEVEL` applies to both command and server mode. Both default to `WARN` without an explicit level. `zo server --verbose` selects `DEBUG`, overriding `ZO_LOG_LEVEL`. Level names are case-insensitive; `WARNING` is accepted as an alias for `WARN`. `OFF` disables file messages unless `--verbose` is passed. To change the level programmatically, use `ZLogger::set_log_level(LogLevel)`. In Debug builds this also updates the Metal C level; `ZLGSTLVL` changes only the Metal C level. `ZLOG_FATAL` writes a fatal diagnostic without exiting; `LOG_FATAL` also prints to stderr and exits with status 1.

Override where log files are written using the `ZO_LOGS_DIR` environment variable. This is useful for shared installations where users may not have write access to the default location, or for redirecting logs elsewhere for troubleshooting:

```bash
# Write logs to a custom directory instead of ~/.zowex/logs
ZO_LOGS_DIR=/tmp/my-zowex-logs ./zo --it
```

Relative log directories are resolved against the current working directory. Paths containing `..` components or control characters are rejected before creating directories. The canonical log directory must belong to the effective user and must not be group- or world-writable; invalid locations disable logging rather than falling back to another directory. C++ log files must be regular, singly linked files owned by that user. Their open descriptors are checked before any truncation or output, so symbolic or hard links cannot redirect log writes.

Both C++ logs append by default and roll over after exceeding 100 KiB, keeping one active file and nine backups (`.1` through `.9`) in FIFO order, roughly 1 MiB per log. If archiving the active file fails, logging continues through the existing append stream rather than reopening or truncating it; data preservation takes precedence over the size limit. A persistent rotation failure warns once after the active file exceeds twice the limit. Formatted C++ messages are bounded to 4095 bytes. The `fatal(message, exit_code)` overload treats its message as literal text, including percent sequences, and exits with the requested status.

`ZLogger::initialize()` selects command mode and appends. `initialize_server(verbose, truncate)` selects server mode; `truncate` defaults to `false`, and explicitly setting it to `true` clears only the active server log, not its backups. `shutdown()` closes logging until either initialization method is called again. The Debug-only Metal C logger retains its BSAM record formatting and truncation behavior; it does not participate in C++ log rotation.

### PKCS#12 certificate export

`zo system cert export --format p12` protects the private key and certificates with
PBES2/AES-256-CBC, PBKDF2-HMAC-SHA-256, and a SHA-256 integrity MAC. It does not
fall back to RC4 or 3DES when AES export fails.

Prerequisites for PKCS#12 export:

- System SSL with [APAR OA64899](https://www.ibm.com/support/pages/apar/OA64899) support.
  IBM introduced this support on z/OS 2.5 and 3.1 through the applicable PTFs.
  Build hosts also need the updated System SSL headers.
- Active ICSF. Where CSFSERV profiles protect the callable services, the exporting
  user needs READ access to `CSF1GSK`, `CSF1GAV`, and `CSF1TRD`.
- An 8–128-character passphrase representable in 7-bit ASCII, supplied through
  `--password`.
- An importing application that supports PBES2/AES-256 PKCS#12 bundles. System SSL
  importers need the corresponding OA64899 support and active ICSF as well.

System SSL controls the KDF work factor; `zo` does not expose an iteration-count
option. Exported USS files remain owner-read/write only (`0600`).

PEM export contains no private key and does not require these PBES2/ICSF prerequisites.
See IBM's [`gsk_export_key()` reference](https://www.ibm.com/docs/en/zos/3.2.0?topic=reference-gsk-export-key)
for the algorithm and passphrase requirements.

### Testing

Longer term, we may be able to make use of [Catch2](https://github.com/catchorg/Catch2). However, with our testing of Metal C code, we are exploring custom-written infrastructure with the ability to handle abends or other z-specific scenarios. So, in the near term, we will use custom testing infrastructure found in `native/c/test`:

- `ztest.hpp`
- `ztest.cpp`

This infrastructure requires `ibm-clang` compiler to enable "new" language features (lambdas) in order to provide a ~[Jest](https://jestjs.io/) testing syntax.

#### Format

Tests are written in jest-style:

```c

void my_tests()
{
  describe("my tests",
           []() -> void
           {
             it("should pass the test",
                []() -> void
                {
                  int rc = 0;
                  Expect(rc).ToBe(0);
                });
            });
}

```

Tests also support before and after hooks, allowing you to clean up resources before/after tests are finished running.

```cpp

describe("an_extern_function tests",
  []() -> void
  {
    int* x;
    beforeAll([&x]() -> void {
      x = (int*)malloc(sizeof(int));
      memset(x, 0, sizeof(int));
    });

    beforeEach([&x]() -> void {
      *x = -1;
    });

    afterAll([&x]() -> void {
      free(x);
      x = nullptr;
    });

    it("should increment x",
      [&x]() -> void
      {
        an_extern_function(x, true);
        Expect(*x).ToBe(0);
      });

    it("should not increment x",
      [&x]() -> void
      {
        an_extern_function(x, false);
        Expect(*x).ToBe(-1);
      });
  });
```

#### Building

Tests are built via a `makefile` in `c/test` and are also a default build target for the project root `makefile`.

#### Executing

Tests may be run from the `c/test` folder via `make test` or from client project using `npm run z:test`.

#### Migrated data set write regression tests

The `migrated data set writes` tests require an active migration service and authority to migrate test data sets.
The tests are skipped unless `ZNP_TEST_MIGRATION` is set to `HSM` or `CADISK`.

Run the tests from `native/c/test` on z/OS:

```sh
ZNP_TEST_MIGRATION=HSM ./build-out/ztest_runner 'migrated data set writes'
# For CA Disk:
ZNP_TEST_MIGRATION=CADISK ./build-out/ztest_runner 'migrated data set writes'
```

Each test creates a unique sequential data set under the test user's `ZNP#TEST` qualifier and writes initial content.
The test submits `HMIGRATE` or `DARCHIVE` and polls the catalog until the volume is `MIGRAT` or `ARCIVE`.
The test then calls `zds_write` or `zds_write_streamed` without an earlier OPEN or explicit restore.
Both tests expect success and verify the replacement content.
The suite registers each created data set for cleanup, including when a write fails.

DFSMShsm migration has a two-minute wait limit.
CA Disk migration has a 46-minute wait limit per test because archive requests are deferred.
A migration command error or timeout indicates a setup failure, not reproduction of the write regression.
The tests detect the regression when a write returns `Writing to RECFM=U data sets is not supported` instead of succeeding.

#### Results

Test results are printed as they are executed, potentially interlaced with joblog output if using `_BPXK_JOBLOG=STDERR`, e.g.:

```txt
zstorage tests
  PASS  should obtain and free 31-bit storage
  PASS  should obtain and free 64-bit storage
zut tests
  PASS  should upper case and truncate a long string
  PASS  should upper case and pad a short string
zjb tests
  PASS  should be able to list a job
07.29.29 JOB01916  $HASP100 IEFBR14$ ON INTRDR                            FROM STC01874 DKELOSKY
07.29.29 JOB01916  IRR010I  USERID DKELOSKY IS ASSIGNED TO THIS JOB.
```

Summary results are printed upon completion, e.g.:

```txt
======== TESTS SUMMARY ========
Total Suites: 5 passed, 1 failed, 6 total
Tests:      : 13 passed, 1 failed, 14 total
```

#### Debugging

By default, LE or Metal C abends will signal for program termination. When this occurs, a message may appear:

```txt
    unexpected ABEND occurred.  Add `TEST_OPTIONS.remove_signal_handling = true` to `it(...)` to capture abend dump
```

In this situation, no CEEDUMP is captured. To disable this behavior, disable signal handling by passing a `TEST_OPTIONS` object as a parameter to `it()`, e.g.:

```c
             TEST_OPTIONS opts = {};
             opts.remove_signal_handling = true;

             it("should recover from an abend", []() -> void
                {
                  int rc = ZRCVYEN();
                Expect(rc).ToBe(0); }, opts);
           });
```

#### Timeouts

Tests have a default timeout of 10 seconds to prevent hung tests. For tests that need more time (e.g., mainframe I/O operations), the timeout can be increased:

```c
             TEST_OPTIONS opts = {};
             opts.timeout_sec = 30;

             it("should complete slow operation", []() -> void
                {
                  // Test with 30 second timeout
                }, opts);
```

If `timeout_sec` is 0, the default timeout of 10 seconds applies to tests and hooks.

#### API

The testing infrastructure provides the following APIs

##### describe(name, fn)

`describe(name, fn)` creates a block that groups related tests. One top level `describe()` must exist and nesting is not yet supported.

##### `it(name, fn)

`it(name, fn)` is a test case contained within a `describe()` block. Individual tests and assertions are achieved with `expect()` calls and are contained within the `fn` provided by the second operand.

##### expect(value)

The `expect()` function is used to test a value (`int`, `string`, `pointer`, etc...) which returns a `RESULT_CHECK` object. To assert that a result matches an expected value,
use the `ToBe()` function on the `RESULT_CHECK` object.

Multiple `expect()` functions can exist within a `test()` to test multiple scenarios. However, if an `expect()` fails, the remaining `expect()` calls in a `test()` are skipped.

###### Expect(value) && ExpectWithContext(value, context)

`Expect(value)` and `ExpectWithContext(value, context)` are two C macros (`#define`s) which provide extra information whenever an `expect` fails. These provide the source filename and line number for which `expect` failed. `ExpectWithContext()` allows providing a second parameter to provide extra debugging information alongside a failed test.

For example:

```c
ExpectWithContext(5, "Failed to submit job").ToBe(3);
```

Produces:

```txt
  FAIL  should fail
    expected int '5' to be '3'
    at ./zjb.test.cpp:132   (Failed to submit job)
```

##### ToBe(value)

Use `.ToBe()` to compare values set in `RESULT_CHECK` through `expect`. If the expected value and checked value do not match, an exception is thrown and the test fails.

##### Not()

Use `.Not()` to inverse compare values behavior. `Not()` returns a `RESULT_CHECK` object which is then checked vai `ToBE()`.

### Creating a CHDR from a DSECT

To create a C header from an HLASM DSECT:

- Create the `asmchdr` element, e.g. `cvt.s`
- Generate & download the header via `npm run z:chdsect cvt.s`
- Save the file to ensure proper formating

OR:

- create a `.s` file in `asmchdr` folder, e.g. `asasymbp.s`
- upload, e.g. `npm run z:upload asmchdr/asasymbp.s`
- allocate output adata data set if none exists, e.g. `zo data-set create-adata <hlq>.adata`
- allocate output chdr data set if none exists, e.g. `zo data-set create-vb <hlq>.chdr`
- build `.s` file, e.g. `as -madata --gadata="//'<hlq>.USER(ASASYMBP)'" asasymbp.s`
- convert the file via `ccnedsct`, e.g. `zo tool ccnedsct --ad "<hlq>.adata(asasymbp)" --cd "<hlq>.chdr(asasymbp)"`
- copy, download the `.h` file where needed, e.g. `zowe files download ds "<hlq>.chdr(asasymbp)" --file native/c/chdsect/asasymbp.h`

By default, the `zo tool ccnedsct` command retains its SYSPRINT and SYSOUT listings in unique files under the directory path `~/.zowex/ccnedsct` and prints their paths. The `.zowex` and `ccnedsct` directories and the generated files are owned by the current user with mode `0700`.
Existing output directories must already meet these requirements and must not be symlinks; the command fails rather than changing their permissions. The home directory must be user-owned, with trusted, non-group/world-writable parent directories.
Use the `--sysprint` and `--sysout` command-line arguments to choose explicit output paths; these overrides retain their existing create/truncate behavior. Remove retained listings when no longer needed.

### Recovery

In order to use `ESTAEX`-type recovery, Language Environment (LE) must be enabled with `TRAP(ON,NOSPIE)`. Otherwise, `ESPIE` recovery will gain control in an
abend scenario and bypass any established `ESTAEX`.

- `_CEE_RUNOPTS` https://www.ibm.com/docs/en/zos/3.1.0?topic=options-how-specify-runtime
- `TRAP(ON,NOSPIE)` https://www.ibm.com/docs/en/zos/3.1.0?topic=ulero-trap

### Debugging Metal C

You can add temporary debugging messages within Metal C code which will issue `WTO` messages with a message prefix of `ZWEX0001I`. These messages may be used in development only
and must not appear in distributed versions of `zo`.

To see these debugging messages within z/OS UNIX, set the environment variable `export _BPXK_JOBLOG=STDERR`. Then add debug messages via `zwto_debug(...)` found within `zwto.h` in the same format as C `printf` format strings, e.g. `zwto_debug("return code was %d", rc);`.

### Dumping Storage

Raw storage address contents can be printed to the console or a file to help with debugging scenarios. This can be achieved using the `zdbg.h` header file.

### LE C/C++

To dump storage in LE, use:

```c
#include "zdbg.h"

  int data = 3;

  zut_dump_storage(title, &data, sizeof(data));

```

### Metal C

In Metal C, use:

```c
#include "zdbg.h"

  ZJB zjb = {0};

  zut_dump_storage("ZJB", &zjb, sizeof(ZJB));

```

Output is printed as a WTO.
