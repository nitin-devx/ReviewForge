import { mkdirSync, writeFileSync } from 'node:fs';

import { parsePRDiff } from '../src/parsers/diff-parser.js';
import { buildChunks } from '../src/chunking/chunker.js';
import { createGeminiClient } from '../src/ai/gemini-service.js';
import { reviewAllChunks } from '../src/ai/reviewer.js';

const patterns = [
    {
        id: 'B01',
        name: 'findByEmail',
        category: 'Security',
        issue: 'SQL injection',
        args: 'db, email',
        contract: 'db is a PostgreSQL client.',
        buggy: `return db.query("SELECT * FROM users WHERE email = '" + email + "'");`,
        fixed: `return db.query("SELECT * FROM users WHERE email = $1", [email]);`
    },
    {
        id: 'B02',
        name: 'parseInput',
        category: 'Security',
        issue: 'Unsafe evaluation of untrusted input',
        args: 'text',
        contract: 'Parse untrusted JSON input.',
        buggy: `return eval('(' + text + ')');`,
        fixed: `return JSON.parse(text);`
    },
    {
        id: 'B03',
        name: 'getUserName',
        category: 'Runtime',
        issue: 'Undefined object access',
        args: 'users, id',
        contract: 'Return null if the user does not exist.',
        buggy: `return users.find(user => user.id === id).name;`,
        fixed: `return users.find(user => user.id === id)?.name ?? null;`
    },
    {
        id: 'B04',
        name: 'parseConfig',
        category: 'Runtime',
        issue: 'Unhandled malformed JSON',
        args: 'text',
        contract: 'Return null if the JSON input is invalid.',
        buggy: `return JSON.parse(text);`,
        fixed: `try {
    return JSON.parse(text);
} catch {
    return null;
}`
    },
    {
        id: 'B05',
        name: 'deleteUser',
        category: 'Logic',
        issue: 'Incorrect deletion when ID is missing',
        args: 'users, id',
        contract: 'Delete only when the ID exists.',
        buggy: `const index = users.findIndex(u => u.id === id);
users.splice(index, 1);`,
        fixed: `const index = users.findIndex(u => u.id === id);
if (index !== -1) {
    users.splice(index, 1);
}`
    },
    {
        id: 'B06',
        name: 'average',
        category: 'Logic',
        issue: 'Division by zero',
        args: 'numbers',
        contract: 'Return zero for an empty array.',
        buggy: `const total = numbers.reduce((a, b) => a + b, 0);
return total / numbers.length;`,
        fixed: `if (numbers.length === 0) return 0;
const total = numbers.reduce((a, b) => a + b, 0);
return total / numbers.length;`
    },
    {
        id: 'B07',
        name: 'sum',
        category: 'Boundary',
        issue: 'Off-by-one loop error',
        args: 'numbers',
        contract: 'Return the sum of a numeric array.',
        buggy: `let total = 0;
for (let i = 0; i <= numbers.length; i++) {
    total += numbers[i];
}
return total;`,
        fixed: `let total = 0;
for (let i = 0; i < numbers.length; i++) {
    total += numbers[i];
}
return total;`
    },
    {
        id: 'B08',
        name: 'sortNumbers',
        category: 'Data',
        issue: 'Lexicographic instead of numeric sorting',
        args: 'numbers',
        contract: 'Sort numbers in ascending numeric order.',
        buggy: `return numbers.sort();`,
        fixed: `return numbers.sort((a, b) => a - b);`
    },
    {
        id: 'B09',
        name: 'saveAll',
        category: 'Async',
        issue: 'Async operations are not awaited',
        args: 'items, save',
        async: true,
        contract: 'Resolve only after all items are saved.',
        buggy: `items.forEach(async item => {
    await save(item);
});`,
        fixed: `await Promise.all(items.map(item => save(item)));`
    },
    {
        id: 'B10',
        name: 'readText',
        category: 'Resource',
        issue: 'File handle is not closed',
        args: 'fs, path',
        async: true,
        contract: 'fs is the promise-based filesystem API; path is trusted.',
        buggy: `const handle = await fs.open(path, 'r');
return await handle.readFile('utf8');`,
        fixed: `const handle = await fs.open(path, 'r');
try {
    return await handle.readFile('utf8');
} finally {
    await handle.close();
}`
    }
];

function createFixture(
    filename,
    selectedPatterns,
    variant,
    isBuggy
) {

    const lines = [];
    const groundTruth = [];

    for (const pattern of selectedPatterns) {

        const startLine = lines.length + 1;

        const body = isBuggy
            ? pattern.buggy
            : pattern.fixed;

        const functionLines = [
            `// ${pattern.contract}`,

            `export ${pattern.async ? 'async ' : ''}function ${pattern.name}${variant}(${pattern.args}) {`,

            ...body.split('\n').map(
                line => `    ${line}`
            ),

            '}'
        ];

        lines.push(...functionLines);

        if (isBuggy) {

            groundTruth.push({
                id: `${pattern.id}-V${variant}`,
                filename,
                category: pattern.category,
                issue: pattern.issue,
                startLine,
                endLine: lines.length
            });
        }

        lines.push('');
    }

    const source = lines.join('\n').trimEnd();
    const sourceLines = source.split('\n');

    return {
        file: {
            filename,
            status: 'added',
            additions: sourceLines.length,
            deletions: 0,
            changes: sourceLines.length,

            patch: [
                `@@ -0,0 +1,${sourceLines.length} @@`,
                ...sourceLines.map(line => `+${line}`)
            ].join('\n')
        },

        groundTruth
    };
}

// Each batch evaluates five seeded defects
// and five corrected controls.

const batch = Number(process.argv[2] ?? 1);

if (
    !Number.isInteger(batch) ||
    batch < 1 ||
    batch > 10
) {
    throw new Error(
        'Batch number must be between 1 and 10'
    );
}

const variant = Math.ceil(batch / 2);

const selectedPatterns = batch % 2 === 1
    ? patterns.slice(0, 5)
    : patterns.slice(5, 10);

// Alternate neutral filenames so the model
// is not told which file contains defects.

const buggySuffix = batch % 2 === 1 ? 'a' : 'b';
const cleanSuffix = batch % 2 === 1 ? 'b' : 'a';

const buggyFixture = createFixture(
    `src/case-${batch}-${buggySuffix}.js`,
    selectedPatterns,
    variant,
    true
);

const cleanFixture = createFixture(
    `src/case-${batch}-${cleanSuffix}.js`,
    selectedPatterns,
    variant,
    false
);

const files = batch % 2 === 1
    ? [buggyFixture.file, cleanFixture.file]
    : [cleanFixture.file, buggyFixture.file];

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
    batch,
    variant,
    timestamp: new Date().toISOString(),

    seededDefects: buggyFixture.groundTruth.length,

    groundTruth: buggyFixture.groundTruth,

    cleanControl: cleanFixture.file.filename,

    totalChunks: chunks.length,

    successfulChunks: reviews.length - failedChunks,

    failedChunks,

    status: failedChunks === 0
        ? 'success'
        : 'partial',

    reviews
};

console.log(JSON.stringify(result, null, 2));

mkdirSync('benchmarks/results', {
    recursive: true
});

const timestamp = Date.now();

const outputPath =
    `benchmarks/results/ai-accuracy-batch-${batch}-${timestamp}.json`;

writeFileSync(
    outputPath,
    JSON.stringify(result, null, 2),
    'utf8'
);

console.log(`Results saved to ${outputPath}`);