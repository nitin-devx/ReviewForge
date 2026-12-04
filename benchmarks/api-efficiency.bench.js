import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { mkdirSync, writeFileSync } from 'node:fs';

import {
    buildReviewComments
} from '../src/github/comment-mapper.js';

import {
    postReview
} from '../src/github/review-poster.js';

const WORKLOADS = [5, 10, 20, 50, 100];

const PR_PARAMS = {
    owner: 'benchmark-owner',
    repo: 'benchmark-repo',
    prNumber: 1,
    commitId: 'a'.repeat(40),
    summaryMarkdown: 'ReviewForge benchmark summary'
};

// Generate synthetic AI findings.
function generateReviews(totalFindings) {

    const reviews = [];

    for (let i = 0; i < totalFindings; i++) {

        const fileIndex = Math.floor(i / 10);

        if (!reviews[fileIndex]) {
            reviews[fileIndex] = {
                filename: `src/file-${fileIndex}.js`,
                findings: []
            };
        }

        reviews[fileIndex].findings.push({
            line: (i % 10) + 1,
            severity: 'warning',
            issue: `Benchmark issue ${i + 1}`,
            explanation: 'Synthetic benchmark issue.',
            suggestion: 'Apply the appropriate fix.'
        });
    }

    return reviews;
}

// Mock GitHub API client.
// No actual network requests are made.
function createMockGithubClient(
    { failReview = false } = {}
) {

    const calls = {
        createReview: [],
        createReviewComment: [],
        createComment: []
    };

    const octokit = {
        rest: {
            pulls: {

                createReview: async (params) => {

                    calls.createReview.push(params);

                    if (failReview) {
                        throw new Error(
                            'Simulated review API failure'
                        );
                    }

                    return {
                        status: 200,
                        data: { id: 1 }
                    };
                },

                createReviewComment: async (params) => {

                    calls.createReviewComment.push(params);

                    return {
                        status: 201,
                        data: { id: 1 }
                    };
                }
            },

            issues: {

                createComment: async (params) => {

                    calls.createComment.push(params);

                    return {
                        status: 201,
                        data: { id: 1 }
                    };
                }
            }
        }
    };

    return { octokit, calls };
}

// Comparison baseline:
// Publish every inline comment separately.
async function postIndividually(octokit, comments) {

    for (const comment of comments) {

        await octokit.rest.pulls.createReviewComment({
            owner: PR_PARAMS.owner,
            repo: PR_PARAMS.repo,
            pull_number: PR_PARAMS.prNumber,
            commit_id: PR_PARAMS.commitId,
            ...comment
        });
    }
}

async function benchmark(totalFindings) {

    const reviews = generateReviews(totalFindings);

    // Measure comment mapping latency.
    const start = performance.now();

    const comments = buildReviewComments(reviews);

    const mappingMs = performance.now() - start;

    assert.equal(
        comments.length,
        totalFindings,
        'Mapped comment count mismatch'
    );

    // Validate file paths, line numbers and comment content.
    const expectedFindings = reviews.flatMap(
        review => review.findings.map(
            finding => ({
                filename: review.filename,
                finding
            })
        )
    );

    for (let i = 0; i < comments.length; i++) {

        const comment = comments[i];
        const expected = expectedFindings[i];

        assert.equal(
            comment.path,
            expected.filename
        );

        assert.equal(
            comment.line,
            expected.finding.line
        );

        assert.equal(comment.side, 'RIGHT');

        assert.ok(
            comment.body.includes(expected.finding.issue)
        );
    }

    // Experiment A: individual publishing.
    const individual = createMockGithubClient();

    await postIndividually(
        individual.octokit,
        comments
    );

    const individualRequests =
        individual.calls.createReviewComment.length;

    assert.equal(
        individualRequests,
        totalFindings
    );

    // Experiment B: actual ReviewForge implementation.
    const batched = createMockGithubClient();

    await postReview(batched.octokit, {
        ...PR_PARAMS,
        comments
    });

    const batchedRequests =
        batched.calls.createReview.length +
        batched.calls.createReviewComment.length +
        batched.calls.createComment.length;

    assert.equal(
        batchedRequests,
        1,
        'Expected one batched publishing request'
    );

    assert.equal(
        batched.calls.createReview.length,
        1
    );

    assert.equal(
        batched.calls.createComment.length,
        0
    );

    const postedReview =
        batched.calls.createReview[0];

    // Verify all comments are included.
    assert.deepEqual(
        postedReview.comments,
        comments
    );

    assert.equal(
        postedReview.commit_id,
        PR_PARAMS.commitId
    );

    assert.equal(
        postedReview.pull_number,
        PR_PARAMS.prNumber
    );

    assert.equal(
        postedReview.body,
        PR_PARAMS.summaryMarkdown
    );

    assert.equal(postedReview.event, 'COMMENT');

    const reduction =
        ((individualRequests - batchedRequests) /
            individualRequests) * 100;

    return {
        findings: totalFindings,
        mappedComments: comments.length,

        mappingMs: Number(
            mappingMs.toFixed(4)
        ),

        individualRequests,
        batchedRequests,

        requestsSaved:
            individualRequests - batchedRequests,

        requestReductionPercent:
            Number(reduction.toFixed(2)),

        mappingAccuracyPercent: 100,
        payloadCompletenessPercent: 100,

        status: 'success'
    };
}

// Verify fallback behavior.
async function testFallback() {

    const mock = createMockGithubClient({
        failReview: true
    });

    const comments = buildReviewComments(
        generateReviews(5)
    );

    await postReview(mock.octokit, {
        ...PR_PARAMS,
        comments
    });

    assert.equal(
        mock.calls.createReview.length,
        1
    );

    assert.equal(
        mock.calls.createComment.length,
        1
    );

    assert.equal(
        mock.calls.createComment[0].body,
        PR_PARAMS.summaryMarkdown
    );

    assert.equal(
        mock.calls.createComment[0].issue_number,
        PR_PARAMS.prNumber
    );

    return {
        reviewAttempts: 1,
        fallbackRequests: 1,
        inlineCommentsPublished: 0,
        summaryPublished: true,
        status: 'success'
    };
}

// Verify invalid line numbers are rejected.
function testInvalidLines() {

    const invalidLines = [
        undefined,
        null,
        0,
        -10,
        '15',
        NaN,
        Infinity,
        1.5
    ];

    const reviews = [{
        filename: 'src/invalid.js',

        findings: invalidLines.map(line => ({
            line,
            severity: 'warning',
            issue: 'Invalid line test',
            explanation: 'Synthetic test.',
            suggestion: 'Ignore invalid line.'
        }))
    }];

    const comments = buildReviewComments(reviews);

    assert.equal(
        comments.length,
        0,
        'Invalid line numbers should be rejected'
    );

    return {
        tested: invalidLines.length,
        rejected: invalidLines.length,
        status: 'success'
    };
}

// Execute benchmarks.
const results = [];

for (const workload of WORKLOADS) {

    results.push(
        await benchmark(workload)
    );
}

const fallback = await testFallback();
const invalidLines = testInvalidLines();

const report = {
    timestamp: new Date().toISOString(),

    environment: 'Mock GitHub API',

    workloads: results,

    fallback,
    invalidLines
};

console.log('\n=== GITHUB API EFFICIENCY BENCHMARK ===');

console.table(results);

console.log('\nFallback test:', fallback);
console.log('\nInvalid line test:', invalidLines);

console.log(
    JSON.stringify(report, null, 2)
);

// Save benchmark results automatically.
mkdirSync('benchmarks/results', {
    recursive: true
});

writeFileSync(
    'benchmarks/results/api-efficiency.json',
    JSON.stringify(report, null, 2),
    'utf8'
);

console.log('\nAll API efficiency assertions: PASSED');

console.log(
    'Results saved to benchmarks/results/api-efficiency.json'
);