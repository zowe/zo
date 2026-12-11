# Backup and restore

`zo` can back up data sets and z/OS UNIX (USS) resources into one pax archive, and restore them to their original names or to new names.

| Layer | Backup | Restore |
| --- | --- | --- |
| `zo` on z/OS | `zo backup create <resources...> --file <archive>` | `zo backup restore --file <archive>` |
| RPC (`zo server`) | `createBackup` | `restoreBackup` |
| SDK | `client.backup.create`, `BackupUtils.backupToFile` | `client.backup.restore`, `BackupUtils.restoreFromFile` |
| Zowe CLI | `zowe zo backup create <localFile> --resources ...` | `zowe zo backup restore <localFile> [--rename OLD=NEW ...]` |

The `BackupUtils` methods and the Zowe CLI commands also transfer the archive between z/OS and a local file.

## Resources

- **Data sets:** a data set name or a DFSMSdss filter, for example `MY.APP.**`. VSAM clusters, PDS, PDSE, and sequential data sets are supported. A member is not a valid resource.
- **USS:** the path of a file or a directory. `zo` copies a directory with its content, permissions, and file tags.

A resource that exists as a USS path is a USS resource. All other resources are data sets.

## How it works

For each data set resource, `zo` submits one batch job and waits for it:

1. Backup: DFSMSdss (`ADRDSSU`) `DUMP`, then TSO `TRANSMIT` into a `RECFM=FB,LRECL=80` data set. `zo` copies that data set into the archive.
2. Restore: TSO `RECEIVE`, then DFSMSdss `RESTORE` with `CATALOG`. The `--catalog` option changes `CATALOG` to `RECATALOG(<catalog>)`. The `--rename` option adds `RENAMEUNCONDITIONAL`.

The work data sets have the names `<userid>.ZOWEX.B<token>.R<n>.*`. `zo` deletes them when the operation ends. The work directory is in `~/.zowex/temp`.

The archive contains the file `restorefile.json`, which lists the resources. `zo` accepts only resource entries in this file.

## Options

| Option | RPC field | Description |
| --- | --- | --- |
| `--volume` | `volume` | Volume serial for the work data sets and for restored data sets. Default: the system selects the volume. SMS can override this value. |
| `--job-card` | `jobCard` | JOB statement for the job. Separate lines with `\n`. Default: `//<userid>B JOB ,'ZOWEX BACKUP',MSGLEVEL=(1,1)`. |
| `--primary-space`, `--secondary-space` | `primarySpace`, `secondarySpace` | Space, in cylinders, of the work data sets for each data set resource (backup only). Default: 20. |
| `--replace` | `replace` | Replace resources that exist (restore only). Without this option, the restore stops at the first resource that exists. |
| `--catalog` | `catalog` | Catalog for the restored data sets (restore only). Default: the system uses the standard order of search. USS resources ignore this option. |
| `--rename` | `rename` | New names for restored resources (restore only). Each value has the format `OLD=NEW`. You can specify more than one value. Default: `zo` restores each resource to its original name. |

### Rename rules

`zo` splits each `--rename` value at the first `=`. The RPC field `rename` is an array of these values.

- **Data sets:** `OLD` and `NEW` are data set names or DFSMSdss filters, for example `MY.APP.**=NEW.APP.**`. `zo` passes all data set renames to DFSMSdss `RENAMEUNCONDITIONAL` in the job of each data set resource. DFSMSdss ignores a rename that does not match a data set. If a rename matches a VSAM cluster but not its components, DFSMSdss selects the new component names.
- **USS:** `OLD` starts with `/`, and `NEW` must be an absolute path. The rename applies to a resource with the path `OLD` and to resources below `OLD`. `zo` uses the first rename that matches.

Example: `zo backup restore --file /u/me/backup.pax --rename MY.VSAM.CLUSTER=MY.VSAM.COPY /u/me/project=/u/me/project.copy`

`zo` rejects a value that is not valid before it restores the first resource.

## Requirements and limits

- The user must have the authority to submit jobs and to use DFSMSdss `DUMP` and `RESTORE` on the data sets.
- If your site requires accounting information or a job class, set the job card.
- Restore only archives from a source that you trust. A restore writes to the data set names and USS paths that the archive contains, or to the new names from the `--rename` option.
- A restore does not roll back the resources that it restored before a failure.
