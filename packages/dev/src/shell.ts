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

/** Shell source that `sh` inserts as is. Never build one from user input. */
export class RawShell {
    constructor(public readonly text: string) {}
}

export type ShellValue = string | number | RawShell | null | undefined | ShellValue[];

const SAFE_WORD = /^[\w@%+=:,./-]+$/;

export function raw(text: string): RawShell {
    return new RawShell(text);
}

/** Quotes a value as one POSIX shell word, leaving words that need no quoting readable. */
export function quote(value: string): string {
    return SAFE_WORD.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function render(value: ShellValue): string {
    if (value == null) return "";
    if (Array.isArray(value)) return value.map(render).filter(Boolean).join(" ");
    return value instanceof RawShell ? value.text : quote(String(value));
}

/**
 * Builds a shell command, quoting every interpolated value. Arrays become separate words, and
 * null or undefined values are dropped.
 *
 * @example sh`cd ${dir} && make ${targets}`
 */
export function sh(strings: TemplateStringsArray, ...values: ShellValue[]): string {
    return strings.reduce((command, text, i) => command + render(values[i - 1]) + text);
}
