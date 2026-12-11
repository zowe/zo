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

import type * as common from "./common";

export interface BackupJobOptions {
    /**
     * Volume serial for the work data sets and for restored data sets. If omitted, the system selects the volume.
     */
    volume?: string;
    /**
     * JOB statement for the DFSMSdss job. Separate lines with "\n". If omitted, the server uses a JOB statement without accounting information.
     */
    jobCard?: string;
}

export interface CreateBackupRequest extends common.CommandRequest<"createBackup">, BackupJobOptions {
    /**
     * Data set names, DFSMSdss data set filters, or USS paths to back up
     */
    resources: string[];
    /**
     * USS path of the pax archive to create
     */
    file: string;
    /**
     * Primary space, in cylinders, of the work data sets for each data set resource. Defaults to 20.
     */
    primarySpace?: number;
    /**
     * Secondary space, in cylinders, of the work data sets for each data set resource. Defaults to 20.
     */
    secondarySpace?: number;
}

export interface CreateBackupResponse extends common.CommandResponse {
    /**
     * Absolute USS path of the archive
     */
    file: string;
    /**
     * Number of resources in the archive
     */
    resourceCount: number;
}

export interface RestoreBackupRequest extends common.CommandRequest<"restoreBackup">, BackupJobOptions {
    /**
     * USS path of the pax archive to restore
     */
    file: string;
    /**
     * Replace resources that exist. Defaults to false.
     */
    replace?: boolean;
    /**
     * Catalog for the restored data sets (DFSMSdss RECATALOG). If omitted, the system uses the standard order of search.
     */
    catalog?: string;
    /**
     * New names for restored resources. Each item is "OLD=NEW", split at the first "=".
     * If OLD starts with "/", the item renames a USS path and the paths below it. NEW must be an absolute path.
     * All other items rename data sets (DFSMSdss RENAMEUNCONDITIONAL). OLD and NEW can be DFSMSdss data set filters.
     */
    rename?: string[];
}

export interface RestoreBackupResponse extends common.CommandResponse {
    /**
     * Number of resources that were restored
     */
    resourceCount: number;
}
