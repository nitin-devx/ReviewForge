import * as core from '@actions/core';
import { performance } from 'node:perf_hooks';
import { reviewChunk } from './gemini-service.js';

const CONCURRENCY = Number(
    process.env.REVIEW_CONCURRENCY ?? 2
);

const THROTTLE_MS = Number(
    process.env.REVIEW_THROTTLE_MS ?? 0
);

const sleep = (ms) =>
    new Promise(resolve => setTimeout(resolve, ms));

export async function reviewAllChunks(geminiClient, chunks) {

    if (!Number.isInteger(CONCURRENCY) || CONCURRENCY < 1) {
        throw new Error(
            'REVIEW_CONCURRENCY must be a positive integer'
        );
    }

    if (!Number.isFinite(THROTTLE_MS) || THROTTLE_MS < 0) {
        throw new Error(
            'REVIEW_THROTTLE_MS must be non-negative'
        );
    }

    // Preserve the existing throttling behavior.
    // When throttling is enabled, use sequential processing.
    const workerCount = Math.min(
        THROTTLE_MS > 0 ? 1 : CONCURRENCY,
        chunks.length
    );

    const results = new Array(chunks.length);

    let nextIndex = 0;

    core.info(`Total chunks: ${chunks.length}`);
    core.info(`Active workers: ${workerCount}`);

    async function worker(workerId) {

        while (nextIndex < chunks.length) {

            const index = nextIndex++;
            const chunk = chunks[index];

            const startTime = performance.now();

            core.info(
                `[Worker ${workerId}] Reviewing chunk ` +
                `${index + 1}/${chunks.length}: ${chunk.filename}`
            );

            try {

                const findings = await reviewChunk(
                    geminiClient,
                    chunk.filename,
                    chunk.formattedDiff
                );

                const durationMs = Number(
                    (performance.now() - startTime).toFixed(2)
                );

                results[index] = {
                    filename: chunk.filename,
                    findings,
                    durationMs,
                    error: false
                };

                core.info(
                    `[Worker ${workerId}] Completed ` +
                    `${chunk.filename} in ${durationMs} ms`
                );

            } catch (error) {

                const durationMs = Number(
                    (performance.now() - startTime).toFixed(2)
                );

                core.warning(
                    `Review failed for ${chunk.filename}: ` +
                    error.message
                );

                results[index] = {
                    filename: chunk.filename,
                    findings: [],
                    durationMs,
                    error: true
                };
            }

            if (
                THROTTLE_MS > 0 &&
                nextIndex < chunks.length
            ) {
                await sleep(THROTTLE_MS);
            }
        }
    }

    const workers = Array.from(
        { length: workerCount },
        (_, index) => worker(index + 1)
    );

    await Promise.all(workers);

    const totalFindings = results.reduce(
        (sum, result) => sum + result.findings.length,
        0
    );

    const failedChunks = results.filter(
        result => result.error
    ).length;

    const successfulChunks =
        results.length - failedChunks;

    core.info('Review execution summary');

    core.info(`Successful chunks: ${successfulChunks}`);
    core.info(`Failed chunks: ${failedChunks}`);
    core.info(`Total findings: ${totalFindings}`);

    return results;
}