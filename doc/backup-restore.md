# Backup and restore

`zo` can back up data sets and z/OS UNIX (USS) resources into one pax archive, and restore them to their original names.

| Layer | Backup | Restore |
| --- | --- | --- |
| `zo` on z/OS | `zo backup create <resources...> --file <archive>` | `zo backup restore --file <archive>` |
| RPC (`zo server`) | `createBackup` | `restoreBackup` |
| SDK | `client.backup.create`, `BackupUtils.backupToFile` | `client.backup.restore`, `BackupUtils.restoreFromFile` |
| Zowe CLI | `zowe zo backup create <localFile> --resources ...` | `zowe zo backup restore <localFile>` |

The `BackupUtils` methods and the Zowe CLI commands also transfer the archive between z/OS and a local file.

## Resources

- **Data sets:** a data set name or a DFSMSdss filter, for example `MY.APP.**`. VSAM clusters, PDS, PDSE, and sequential data sets are supported. A member is not a valid resource.
- **USS:** the path of a file or a directory. `zo` copies a directory with its content, permissions, and file tags.

A resource that exists as a USS path is a USS resource. All other resources are data sets.

## How it works

For each data set resource, `zo` submits one batch job and waits for it:

1. Backup: DFSMSdss (`ADRDSSU`) `DUMP`, then TSO `TRANSMIT` into a `RECFM=FB,LRECL=80` data set. `zo` copies that data set into the archive.
2. Restore: TSO `RECEIVE`, then DFSMSdss `RESTORE` with `CATALOG`.

The work data sets have the names `<userid>.ZOWEX.B<token>.R<n>.*`. `zo` deletes them when the operation ends. The work directory is in `~/.zowex/temp`.

The archive contains the file `restorefile.json`, which lists the resources. `zo` accepts only resource entries in this file.

## Options

| Option | RPC field | Description |
| --- | --- | --- |
| `--volume` | `volume` | Volume serial for the work data sets and for restored data sets. Default: the system selects the volume. SMS can override this value. |
| `--job-card` | `jobCard` | JOB statement for the job. Separate lines with `\n`. Default: `//<userid>B JOB ,'ZOWEX BACKUP',MSGLEVEL=(1,1)`. |
| `--primary-space`, `--secondary-space` | `primarySpace`, `secondarySpace` | Space, in cylinders, of the work data sets for each data set resource (backup only). Default: 20. |
| `--replace` | `replace` | Replace resources that exist (restore only). Without this option, the restore stops at the first resource that exists. |

## Requirements and limits

- The user must have the authority to submit jobs and to use DFSMSdss `DUMP` and `RESTORE` on the data sets.
- If your site requires accounting information or a job class, set the job card.
- Restore only archives from a source that you trust. A restore writes to the data set names and USS paths that the archive contains.
- A restore does not roll back the resources that it restored before a failure.
