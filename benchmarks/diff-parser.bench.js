import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

import { parsePRDiff } from '../src/parsers/diff-parser.js';

const WORKLOADS = [
    100,
    1000,
    10000,
    50000,
    100000
];

const WARMUP_RUNS = 5;
const BENCHMARK_RUNS = 50;

// Generate synthetic GitHub-style changed files.
function generateFiles(totalLines) {

    const files = [];
    const linesPerFile = 1000;

    let remaining = totalLines;
    let fileIndex = 0;

    while (remaining > 0) {

        const count = Math.min(
            remaining,
            linesPerFile
        );

        const lines = Array.from(
            { length: count },
            (_, index) =>
                `+const value${index} = ${index};`
        );

        const patch = [
            `@@ -0,0 +1,${count} @@`,
            ...lines
        ].join('\n');

        files.push({
            filename: `src/benchmark/file-${fileIndex}.js`,
            status: 'added',
            additions: count,
            deletions: 0,
            changes: count,
            patch
        });

        remaining -= count;
        fileIndex++;
    }

    return files;
}

function median(values) {

    const sorted = [...values].sort(
        (a, b) => a - b
    );

    const middle = Math.floor(sorted.length / 2);

    return sorted.length % 2 === 0
        ? (sorted[middle - 1] + sorted[middle]) / 2
        : sorted[middle];
}

function percentile(values, p) {

    const sorted = [...values].sort(
        (a, b) => a - b
    );

    const index = Math.ceil(
        (p / 100) * sorted.length
    ) - 1;

    return sorted[index];
}

function benchmark(totalLines) {

    const files = generateFiles(totalLines);

    // Warm up the JavaScript engine.
    for (let i = 0; i < WARMUP_RUNS; i++) {
        parsePRDiff(files);
    }

    const durations = [];

    for (let i = 0; i < BENCHMARK_RUNS; i++) {

        const start = performance.now();

        const result = parsePRDiff(files);

        const duration = performance.now() - start;

        durations.push(duration);

        // Verify correctness outside the timed region.
        const parsedLines = result.reduce(
            (sum, file) =>
                sum + file.addedLineCount,
            0
        );

        assert.equal(
            result.length,
            files.length,
            'Parsed file count mismatch'
        );

        assert.equal(
            parsedLines,
            totalLines,
            'Parsed line count mismatch'
        );
    }

    const medianMs = median(durations);

    const averageMs =
        durations.reduce((sum, value) => sum + value, 0)
        / durations.length;

    return {
        changedLines: totalLines,
        files: files.length,
        runs: BENCHMARK_RUNS,
        medianMs: Number(medianMs.toFixed(3)),
        averageMs: Number(averageMs.toFixed(3)),
        p95Ms: Number(
            percentile(durations, 95).toFixed(3)
        ),
        linesPerSecond: Math.round(
            totalLines / (medianMs / 1000)
        ),
        lineCountCoverage: '100%',
        status: 'success'
    };
}

const results = WORKLOADS.map(benchmark);

console.log('\n=== DIFF PARSER BENCHMARK ===');

console.table(results);

console.log(JSON.stringify(results, null, 2));