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

import { isCi, isDebug } from "../env";

export const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const SPINNER_INTERVAL_MS = 160;

export interface Spinner {
    /** Clears the spinner and prints `text` in its place. Later calls do nothing. */
    stop(text?: string): void;
}

export function startSpinner(text = "Loading..."): Spinner {
    if (isDebug() || isCi()) {
        console.log(text);
        return { stop: () => {} };
    }

    // Truncate text to fit terminal width (leave room for spinner and padding)
    const maxWidth = (process.stdout.columns || 80) - 4;
    const displayText = text.length > maxWidth ? `${text.slice(0, maxWidth - 3)}...` : text;
    let frameIndex = 0;

    // Hide cursor
    process.stdout.write("\x1b[?25l");
    let timer: NodeJS.Timeout | undefined = setInterval(() => {
        process.stdout.write(`\x1b[2K\r${BRAILLE_FRAMES[frameIndex]} ${displayText}`);
        frameIndex = (frameIndex + 1) % BRAILLE_FRAMES.length;
    }, SPINNER_INTERVAL_MS);

    return {
        stop: (finalText = "Done!") => {
            if (timer == null) return;
            clearInterval(timer);
            timer = undefined;
            // Restore cursor
            process.stdout.write(`\x1b[?25h\x1b[2K\r${finalText}\n`);
        },
    };
}
