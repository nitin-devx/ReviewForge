
import * as core from '@actions/core';
import * as github from '@actions/github';
import { PerformanceTracker } from './utils/performance.js';

import { createGithubClient } from './github/client.js';
import { fetchPRFiles, fetchPRHeadSha } from './github/pr-fetcher.js';
import { parsePRDiff } from './parsers/diff-parser.js';
import { createGeminiClient } from './ai/gemini-service.js';
import { buildChunks } from './chunking/chunker.js';
import { reviewAllChunks } from './ai/reviewer.js';
import { buildReviewComments } from './github/comment-mapper.js';
import { buildSummary } from './reviewers/summary-builder.js';
import { postReview } from './github/review-poster.js';
import { loadConfig } from './config/loader.js';

async function run() {

    let tracker;

    try {

        const { context } = github;

        const SUPPORTED_ACTIONS = [
            'opened',
            'synchronize',
            'reopened'
        ];

        if (!context.payload.pull_request) {
            core.info('Not a pull request event - skipping');
            return;
        }

        if (!SUPPORTED_ACTIONS.includes(context.payload.action)) {
            core.info(
                `Skipping unsupported action type "${context.payload.action}"`
            );
            return;
        }

        // PERFORMANCE: Initialize tracker
        tracker = new PerformanceTracker();

        const prNumber = context.payload.number;
        const { owner, repo } = context.repo;
        const action = context.payload.action;
        const headSha = context.payload.pull_request.head.sha;

        core.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        core.info('ReviewForge — AI PR Reviewer');
        core.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        core.info(`Repository : ${owner}/${repo}`);
        core.info(`PR Number  : #${prNumber}`);
        core.info(`Trigger    : ${action}`);
        core.info(`Commit SHA : ${headSha}`);
        core.info('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
        core.info('Review pipeline starting...');


        // STAGE 1: Configuration and client setup

        tracker.start('initialization');

        const config = loadConfig();

        const token =
            core.getInput('github_token') ||
            process.env.GITHUB_TOKEN;

        const octokit = createGithubClient(token);

        tracker.end('initialization');


        // STAGE 2: Fetch PR files

        tracker.start('fetchPRFiles');

        const files = await fetchPRFiles(
            octokit,
            owner,
            repo,
            prNumber
        );

        tracker.end('fetchPRFiles');


        // STAGE 3: Parse PR diff

        tracker.start('diffParsing');

        const parsedDiff = parsePRDiff(files);

        tracker.end('diffParsing');

        core.info(
            `Parsed ${parsedDiff.length} file(s) ready for review`
        );

        for (const file of parsedDiff) {
            core.info(
                `${file.filename} - ${file.hunks.length} hunk(s), +${file.addedLineCount} -${file.removedLineCount}`
            );
        }

        core.info('Diff parsing complete — starting AI review...');


        // STAGE 4: Initialize Gemini

        tracker.start('geminiInitialization');

        const geminiKey =
            core.getInput('gemini_api_key') ||
            process.env.GEMINI_API_KEY;

        const geminiClient = createGeminiClient(geminiKey);

        tracker.end('geminiInitialization');


        // STAGE 5: Build chunks

        tracker.start('chunking');

        const chunks = buildChunks(parsedDiff);

        tracker.end('chunking');


        // STAGE 6: AI code review

        tracker.start('aiReview');

        const reviews = await reviewAllChunks(
            geminiClient,
            chunks,
            config.allowedSeverities
        );

        tracker.end('aiReview');

        const failedChunks = reviews.filter(
            review => review.error
        ).length;

        const successfulChunks =
            reviews.length - failedChunks;


        // STAGE 7: Comment mapping and summary

        tracker.start('commentMapping');

        const comments = buildReviewComments(reviews);
        const summary = buildSummary(reviews);

        tracker.end('commentMapping');

        core.info(summary.markdown);


        // STAGE 8: Fetch latest commit SHA

        tracker.start('fetchHeadSha');

        const realHeadSha = await fetchPRHeadSha(
            octokit,
            owner,
            repo,
            prNumber
        );

        tracker.end('fetchHeadSha');


        // STAGE 9: Publish GitHub review

        tracker.start('publishReview');

        await postReview(octokit, {
            owner,
            repo,
            prNumber,
            commitId: realHeadSha,
            comments,
            summaryMarkdown: summary.markdown,
        });

        tracker.end('publishReview');


        // STAGE 10: Collect performance results

        const performanceResults = tracker.report();

        const totalAddedLines = parsedDiff.reduce(
            (sum, file) => sum + file.addedLineCount,
            0
        );

        const totalRemovedLines = parsedDiff.reduce(
            (sum, file) => sum + file.removedLineCount,
            0
        );

        const benchmarkResults = {
            status: failedChunks === 0
                ? 'success'
                : 'partial',
            repository: `${owner}/${repo}`,
            prNumber,
            commitSha: realHeadSha,
            timestamp: new Date().toISOString(),

            workload: {
                totalFiles: files.length,
                successfulChunks,
                failedChunks,
                reviewedFiles: parsedDiff.length,
                addedLines: totalAddedLines,
                removedLines: totalRemovedLines,
                totalChangedLines:
                    totalAddedLines + totalRemovedLines,
                totalChunks: chunks.length,
                totalComments: comments.length
            },

            performance: performanceResults
        };

        core.startGroup('ReviewForge Benchmark Results');

        core.info(
            JSON.stringify(benchmarkResults, null, 2)
        );

        core.endGroup();

        core.info('ReviewForge run complete.');

    } catch (error) {

        if (tracker) {
            core.info(JSON.stringify({
                status: 'failed',
                performance: tracker.getResults()
            }, null, 2));
        }

        core.setFailed(`ReviewForge failed ${error.message}`);
    }
}

run();
