# API Matrix

### Legend

- ✅ Supported
- 🚧 Partially supported
- ❌ Not supported
- ➖ Not applicable

### z/OS Components

- **`zo` CLI** - `zo` native CLI (`zowe-server` PAX in GitHub releases)
- **`zo` Server** - JsonRPC server (`zo server` command)
- **Python Bindings** - Python native wrapper (`zo` wheel in GitHub releases)

### Client Components

- **Node.js SDK** - Node.js SDK for extenders ([docs](https://github.com/zowe/zo/tree/main/packages/sdk#readme))
- **CLI Plug-in** - Experimental plug-in for Zowe CLI ([docs](https://github.com/zowe/zo/tree/main/packages/cli#readme))
- **Zowe Explorer** - SSH support built in to Zowe Explorer for VS Code since 3.6.0 ([docs](https://docs.zowe.org/stable/getting-started/ze-configuring-zowe-remote-ssh))

## Data Sets

| Operation                | z/OSMF          | FTP | `zo`<br>CLI     | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| ------------------------ | --------------- | --- | --------------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| List data sets           | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| List data set members    | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Read data set            | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Read data set member     | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Write data set           | ✅              | ✅  | 🚧 <sup>1</sup> | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Write data set member    | ✅              | ✅  | 🚧 <sup>1</sup> | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Create data set          | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Create data set member   | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Delete data set          | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Delete data set member   | ✅              | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Recall data set          | 🚧 <sup>2</sup> | ❌  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Migrate data set         | ✅              | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Delete migrated data set | ✅              | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Rename data set          | ✅              | ✅  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Rename data set member   | ✅              | ✅  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Copy data set            | ✅              | ❌  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Compress data set        | ➖              | ❌  | ✅              | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Search data sets         | 🚧 <sup>3</sup> | ❌  | 🚧 <sup>3</sup> | ✅             | ❌                 | ✅             | ❌             | ✅            |
| Resolve ALIAS data sets  | ✅              | ❌  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Invoke AMS (VSAM)        | ✅              | ❌  | 🚧 <sup>4</sup> | ❌             | ❌                 | ❌             | ❌             | ➖            |

1. RECFM=U (undefined record format) data sets are read-only; write attempts return an error.
2. Does not support some migration utilities like CA Disk.
3. Limited options compared to ISPF `srchfor`.
4. Some `IDCAMS` operations are supported like resolving data set aliases.

## USS Files

| Operation               | z/OSMF | FTP | `zo`<br>CLI     | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| ----------------------- | ------ | --- | --------------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| List files/directories  | ✅     | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Read USS file           | ✅     | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Write USS file          | ✅     | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Create file/directory   | ✅     | ✅  | 🚧 <sup>1</sup> | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Delete file/directory   | ✅     | ✅  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Copy file/directory     | ✅     | ❌  | ✅              | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Move file/directory     | ✅     | ✅  | ✅              | ✅             | ✅                 | ✅             | ❌             | ✅            |
| `chmod` file/directory  | ✅     | ❌  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| `chown` file/directory  | ✅     | ❌  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| `chtag` USS file        | ✅     | ❌  | ✅              | ✅             | ✅                 | ✅             | ✅             | ✅            |
| Invoke `extattr`        | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ➖             | ➖            |
| Get ACL entries         | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ➖             | ➖            |
| Set ACL entries         | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ➖             | ➖            |
| Link file/directory     | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ➖             | ➖            |
| Unlink file/directory   | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ➖             | ➖            |
| List z/OS file systems  | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Create z/OS file system | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Delete z/OS file system | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Mount file system       | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Unmount file system     | ✅     | ❌  | ❌              | ❌             | ❌                 | ❌             | ❌             | ➖            |

1. Recursive option is not supported.

## Jobs

| Operation        | z/OSMF | FTP | `zo`<br>CLI | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer   |
| ---------------- | ------ | --- | ----------- | -------------- | ------------------ | -------------- | -------------- | --------------- |
| Get job status   | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| List jobs        | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| List spool files | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| Read spool file  | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| Get job JCL      | ✅     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| Submit job       | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| Delete job       | ✅     | ✅  | ✅          | ✅             | ✅                 | ✅             | ✅             | ✅              |
| Cancel job       | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ✅             | ✅ <sup>1</sup> |
| Hold job         | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ✅             | ➖ <sup>2</sup> |
| Release job      | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ✅             | ➖ <sup>2</sup> |
| Change job class | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ➖              |

1. Does not support force, restart, dump, or purge.
2. Zowe Explorer does not support the Job Hold/Release operation.

## Console

| Operation                | z/OSMF | FTP | `zo`<br>CLI     | `zo`<br>Server  | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in  | Zowe Explorer |
| ------------------------ | ------ | --- | --------------- | --------------- | ------------------ | -------------- | --------------- | ------------- |
| Issue MVS command        | ✅     | ❌  | ✅ <sup>1</sup> | ✅ <sup>1</sup> | ❌                 | ✅             | ✅ <sup>1</sup> | ❌            |
| Get MVS command response | ✅     | ❌  | ❌              | ❌              | ❌                 | ❌             | ❌              | ❌            |
| Get MVS detect result    | ✅     | ❌  | ❌              | ❌              | ❌                 | ❌             | ➖              | ➖            |

1. Requires the APF-authorized `zoa` binary installed on the host and ESM
   OPERCMDS authorization — see [zoa-security.md](./zoa-security.md).

## TSO

| Operation                | z/OSMF | FTP | `zo`<br>CLI | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| ------------------------ | ------ | --- | ----------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| Start TSO address space  | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Start TSO app            | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Issue TSO command        | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ✅             | ✅            |
| Get TSO command response | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Send TSO message         | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Send TSO app message     | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Ping TSO address space   | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Receive TSO message      | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |
| Receive TSO app message  | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ➖            |
| Stop TSO address space   | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ❌             | ❌            |

## System

| Operation       | z/OSMF | FTP | `zo`<br>CLI | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| --------------- | ------ | --- | ----------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| Display symbol  | ❌     | ❌  | ✅          | ❌             | ❌                 | ❌             | ❌             | ➖            |
| List APF libs   | ❌     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ➖            |
| List linklist   | ❌     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ➖            |
| List parmlib    | ❌     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ➖            |
| List proclib    | ❌     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ➖            |
| List subsystems | ❌     | ❌  | ✅          | ❌             | ❌                 | ❌             | ❌             | ➖            |

## Certificates

| Operation               | z/OSMF | FTP | `zo`<br>CLI | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| ----------------------- | ------ | --- | ----------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| List key rings          | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Count certificates      | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| List certificates       | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Show certificate        | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Create key ring         | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Import certificate      | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Export certificate      | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Delete certificate      | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Delete key ring         | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Set default certificate | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Connect certificate     | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Trust certificate       | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Rename certificate      | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |
| Refresh DIGTCERT class  | ❌     | ❌  | ✅          | ✅             | ✅                 | ✅             | ✅             | ❌            |

## Other

| Operation            | z/OSMF | FTP | `zo`<br>CLI | `zo`<br>Server | Python<br>Bindings | Node.js<br>SDK | CLI<br>Plug-in | Zowe Explorer |
| -------------------- | ------ | --- | ----------- | -------------- | ------------------ | -------------- | -------------- | ------------- |
| Read system log      | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ➖            |
| Get server status    | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ❌            |
| Change user password | ✅     | ❌  | ❌          | ❌             | ❌                 | ❌             | ➖             | ➖            |
| Issue SSH command    | ✅     | ❌  | ✅          | ✅             | ❌                 | ✅             | ❌             | ❌            |
