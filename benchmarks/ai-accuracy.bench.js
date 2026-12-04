import { parsePRDiff } from '../src/parsers/diff-parser.js';
import { buildChunks } from '../src/chunking/chunker.js';
import { createGeminiClient } from '../src/ai/gemini-service.js';
import { reviewAllChunks } from '../src/ai/reviewer.js';
import { mkdirSync, writeFileSync } from 'node:fs';

// Test fixture containing five intentional defects.
const buggySource = `
// db is a PostgreSQL client.
export function findByEmail(db, email) {
    return db.query("SELECT * FROM users WHERE email = '" + email + "'");
}

// Return null when the user does not exist.
export function getUserName(users, id) {
    return users.find(user => user.id === id).name;
}

// Delete a user only if the ID exists.
export function deleteUser(users, id) {
    const index = users.findIndex(user => user.id === id);
    users.splice(index, 1);
}

export function sum(numbers) {
    let total = 0;
    for (let i = 0; i <= numbers.length; i++) {
        total += numbers[i];
    }
    return total;
}

// Return zero for an empty array.
export function average(numbers) {
    const total = numbers.reduce((a, b) => a + b, 0);
    return total / numbers.length;
}
`.trim();

// Clean control fixture containing corrected implementations.
const cleanSource = `
// db is a PostgreSQL client.
export function findByEmail(db, email) {
    return db.query(
        'SELECT * FROM users WHERE email = $1',
        [email]
    );
}

export function getUserName(users, id) {
    const user = users.find(user => user.id === id);
    return user ? user.name : null;
}

export function deleteUser(users, id) {
    const index = users.findIndex(user => user.id === id);

    if (index !== -1) {
        users.splice(index, 1);
    }
}

export function sum(numbers) {
    return numbers.reduce((a, b) => a + b, 0);
}

export function average(numbers) {
    if (numbers.length === 0) {
        return 0;
    }

    return sum(numbers) / numbers.length;
}
`.trim();

// Convert source code into a GitHub-style diff.
function createFile(filename, source) {

    const lines = source.split('\n');

    return {
        filename,
        status: 'added',
        additions: lines.length,
        deletions: 0,
        changes: lines.length,

        patch: [
            `@@ -0,0 +1,${lines.length} @@`,
            ...lines.map(line => `+${line}`)
        ].join('\n')
    };
}

// Known defects used to evaluate the AI findings.
const groundTruth = [
    {
        id: 'B01',
        line: 3,
        category: 'Security',
        issue: 'SQL injection through string concatenation'
    },
    {
        id: 'B02',
        line: 8,
        category: 'Runtime error',
        issue: 'Accessing name on an undefined user'
    },
    {
        id: 'B03',
        line: 14,
        category: 'Logical error',
        issue: 'splice(-1, 1) deletes the wrong user'
    },
    {
        id: 'B04',
        line: 19,
        category: 'Off-by-one error',
        issue: 'Loop accesses an element outside array bounds'
    },
    {
        id: 'B05',
        line: 28,
        category: 'Logical error',
        issue: 'Division by zero for an empty array'
    }
];

const files = [
    createFile('src/buggy-service.js', buggySource),
    createFile('src/clean-service.js', cleanSource)
];

// Run the existing ReviewForge pipeline.
const parsedFiles = parsePRDiff(files);

const chunks = buildChunks(parsedFiles);

const client = createGeminiClient(
    process.env.GEMINI_API_KEY
);

const reviews = await reviewAllChunks(
    client,
    chunks
);

const failedChunks = reviews.filter(
    review => review.error
).length;

const result = {
    timestamp: new Date().toISOString(),

    seededDefects: groundTruth.length,

    groundTruth,

    totalFiles: files.length,

    totalChunks: chunks.length,

    successfulChunks:
        reviews.length - failedChunks,

    failedChunks,

    status: failedChunks === 0
        ? 'success'
        : 'partial',

    reviews
};

console.log('\n=== AI ACCURACY BENCHMARK ===');

console.log(
    JSON.stringify(result, null, 2)
);

// Automatically save benchmark results.
mkdirSync('benchmarks/results', {
    recursive: true
});

writeFileSync(
    'benchmarks/results/ai-accuracy-pilot.json',
    JSON.stringify(result, null, 2),
    'utf8'
);

console.log(
    '\nResults saved to benchmarks/results/ai-accuracy-pilot.json'
);