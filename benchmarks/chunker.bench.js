import assert from 'node:assert/strict';

import { parsePRDiff } from '../src/parsers/diff-parser.js';
import { buildChunks } from '../src/chunking/chunker.js';
import {
    formatHunksForPrompt
} from '../src/prompts/review-prompt.js';

const CHARS_PER_TOKEN = 4;
const TOKEN_BUDGET = 3000;

function estimateTokens(text) {
    return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function generateFiles(linesPerFile, fileCount) {

    return Array.from(
        { length: fileCount },
        (_, fileIndex) => {

            const lines = Array.from(
                { length: linesPerFile },
                (_, index) =>
                    `+const benchmarkValue${index} = ${index};`
            );

            return {
                filename: `src/benchmark/file-${fileIndex}.js`,
                status: 'added',
                additions: linesPerFile,
                deletions: 0,
                changes: linesPerFile,

                patch: [
                    `@@ -0,0 +1,${linesPerFile} @@`,
                    ...lines
                ].join('\n')
            };
        }
    );
}

function benchmark(name, linesPerFile, fileCount) {

    const files = generateFiles(
        linesPerFile,
        fileCount
    );

    const parsedFiles = parsePRDiff(files);

    assert.equal(parsedFiles.length, fileCount);

    const expectedLines = linesPerFile * fileCount;

    const parsedLines = parsedFiles.reduce(
        (sum, file) => sum + file.addedLineCount,
        0
    );

    assert.equal(parsedLines, expectedLines);

    const chunks = buildChunks(parsedFiles);

    let originalChars = 0;
    let retainedChars = 0;
    let originalEstimatedTokens = 0;

    // Validate every parsed file
    for (const file of parsedFiles) {

        const original = formatHunksForPrompt(
            file.hunks
        );

        const fileChunks = chunks.filter(
            chunk => chunk.filename === file.filename
        );

        const retainedText = fileChunks
            .map(chunk => chunk.formattedDiff)
            .join('');

        // TEST 1: Exact content preservation
        assert.equal(
            retainedText,
            original,
            `Formatted diff content lost: ${file.filename}`
        );

        // TEST 2: Verify chunk boundaries
        let offset = 0;

        for (const chunk of fileChunks) {

            offset += chunk.formattedDiff.length;

            if (offset < original.length) {

                assert.ok(
                    original[offset - 1] === '\n' ||
                    original[offset] === '\n',

                    `Chunk splits a code line: ${file.filename}`
                );
            }
        }

        originalChars += original.length;
        retainedChars += retainedText.length;

        originalEstimatedTokens += estimateTokens(
            original
        );
    }

    // Independently calculate estimated tokens
    const actualEstimatedTokens = chunks.map(
        chunk => estimateTokens(chunk.formattedDiff)
    );

    const budgetViolations = actualEstimatedTokens.filter(
        tokens => tokens > TOKEN_BUDGET
    ).length;

    const estimateMismatches = chunks.filter(
        chunk =>
            chunk.estimatedTokens !==
            estimateTokens(chunk.formattedDiff)
    ).length;

    // TEST 3: Token budget compliance
    assert.equal(
        budgetViolations,
        0,
        'Estimated token budget exceeded'
    );

    // TEST 4: Token estimation accuracy
    assert.equal(
        estimateMismatches,
        0,
        'Reported token estimation mismatch'
    );

    const coverage =
        (retainedChars / originalChars) * 100;

    const compliance =
        chunks.length > 0
            ? ((chunks.length - budgetViolations) /
                chunks.length) * 100
            : 0;

    return {
        workload: name,
        changedLines: expectedLines,
        files: fileCount,

        inputEstimatedTokens: originalEstimatedTokens,

        chunks: chunks.length,

        maxEstimatedChunkTokens: Math.max(
            0,
            ...actualEstimatedTokens
        ),

        budgetViolations,
        estimateMismatches,

        coveragePercent: Number(
            coverage.toFixed(2)
        ),

        compliancePercent: Number(
            compliance.toFixed(2)
        )
    };
}

// Benchmark workloads
const workloads = [
    ['Small', 100, 1],
    ['Medium', 500, 1],
    ['Large', 1000, 1],
    ['Very large', 5000, 1],
    ['Stress test', 10000, 1],
    ['Multiple small files', 100, 10]
];

const results = workloads.map(
    ([name, lines, files]) =>
        benchmark(name, lines, files)
);

console.log('\n=== OPTIMIZED CHUNKER BENCHMARK ===');

console.table(results);

console.log(JSON.stringify(results, null, 2));

// TEST 5: Oversized-line edge case
const oversizedLine = [{
    filename: 'src/oversized.js',
    status: 'added',
    hunks: [{
        newStart: 1,
        lines: [{
            type: 'added',
            lineNumber: 1,
            content: 'x'.repeat(13000)
        }]
    }]
}];

assert.throws(
    () => buildChunks(oversizedLine),
    /exceeds the chunk character budget/
);

console.log('\nOversized-line edge case: PASSED');
console.log('All chunker benchmark assertions: PASSED');