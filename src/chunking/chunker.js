import * as core from '@actions/core';
import {
    formatHunksForPrompt
} from '../prompts/review-prompt.js';

const CHARS_PER_TOKEN = 4;
const MAX_TOKENS_PER_CHUNK = 3000;

const MAX_CHARS_PER_CHUNK =
    CHARS_PER_TOKEN * MAX_TOKENS_PER_CHUNK;

function estimateTokens(text) {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Splits formatted diff text at line boundaries.
 * Preserves the original text without truncation.
 */
function splitFormattedDiff(text, maxChars) {

    const parts = [];

    let start = 0;

    while (start < text.length) {

        let end = Math.min(
            start + maxChars,
            text.length
        );

        // Move the split point to a newline boundary
        // if it would otherwise cut through a code line.
        if (
            end < text.length &&
            text[end - 1] !== '\n' &&
            text[end] !== '\n'
        ) {
            const newlineIndex = text.lastIndexOf(
                '\n',
                end - 1
            );

            if (newlineIndex < start) {
                throw new Error(
                    'A formatted diff line exceeds ' +
                    'the chunk character budget'
                );
            }

            end = newlineIndex + 1;
        }

        parts.push(
            text.slice(start, end)
        );

        start = end;
    }

    return parts;
}

export function buildChunks(parsedFiles) {

    const chunks = [];

    for (const file of parsedFiles) {

        const hasAddedLines = file.hunks.some(
            hunk => hunk.lines.some(
                line => line.type === 'added'
            )
        );

        if (!hasAddedLines) {
            core.info(
                `Skipping ${file.filename} - no added lines`
            );

            continue;
        }

        const formattedDiff = formatHunksForPrompt(
            file.hunks
        );

        const originalEstimatedTokens =
            estimateTokens(formattedDiff);

        const parts = splitFormattedDiff(
            formattedDiff,
            MAX_CHARS_PER_CHUNK
        );

        for (let i = 0; i < parts.length; i++) {

            const part = parts[i];

            chunks.push({
                filename: file.filename,
                status: file.status,

                formattedDiff: part,
                estimatedTokens: estimateTokens(part),

                chunkIndex: i + 1,
                totalChunks: parts.length
            });
        }

        core.info(
            `${file.filename}: ` +
            `~${originalEstimatedTokens} estimated tokens ` +
            `split into ${parts.length} chunk(s)`
        );
    }

    core.info(
        `Built ${chunks.length} chunk(s) for review`
    );

    return chunks;
}