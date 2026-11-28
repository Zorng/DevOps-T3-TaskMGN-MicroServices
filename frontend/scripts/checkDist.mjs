#!/usr/bin/env node
// Scans the production build output (dist/) for things that must never ship to a browser:
// credentials, private keys, mock tooling and database or broker URLs with passwords.
// It reports the file and the rule that matched, never the matched text, so a real
// secret is not copied into CI logs.
//
// Usage: node scripts/checkDist.mjs [dist-dir] [--expect-api-url https://gateway.example]

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FORBIDDEN = [
    { rule: 'private key block', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
    { rule: 'Google OAuth client secret', pattern: /GOCSPX-[A-Za-z0-9_-]{10,}/ },
    { rule: 'client_secret field', pattern: /client_secret/i },
    { rule: 'service credential header name', pattern: /x-service-key/i },
    { rule: 'AWS access key ID', pattern: /AKIA[0-9A-Z]{16}/ },
    {
        rule: 'signed token (JWT)',
        pattern: /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    },
    { rule: 'mock service worker', pattern: /mockServiceWorker/ },
    {
        rule: 'database or broker URL with a password',
        pattern: /(postgres(ql)?|amqps?|mysql|redis):\/\/[^\s:@/"'`]+:[^\s@/"'`]+@/i,
    },
];

const TEXT_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.txt', '.svg', '.map', '.webmanifest']);

function extensionOf(name) {
    const dot = name.lastIndexOf('.');
    return dot === -1 ? '' : name.slice(dot).toLowerCase();
}

function listFiles(dir) {
    const found = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) found.push(...listFiles(full));
        else found.push(full);
    }
    return found;
}

/**
 * @param {string} dir the build output directory
 * @param {{ expectApiUrl?: string }} [options]
 * @returns {{ files: number, problems: { file: string, problem: string }[] }}
 */
export function scanDist(dir, options = {}) {
    const root = resolve(dir);
    const problems = [];
    if (!existsSync(root) || !existsSync(join(root, 'index.html'))) {
        return { files: 0, problems: [{ file: '.', problem: 'no index.html: run the production build first' }] };
    }
    const files = listFiles(root);
    let bundleText = '';
    for (const file of files) {
        const name = relative(root, file).split('\\').join('/');
        const base = name.split('/').pop() ?? name;
        if (base.startsWith('.env')) {
            problems.push({ file: name, problem: 'environment file in the build output' });
            continue;
        }
        if (!TEXT_EXTENSIONS.has(extensionOf(base))) continue;
        const text = readFileSync(file, 'utf8');
        if (extensionOf(base) === '.js') bundleText += text;
        for (const { rule, pattern } of FORBIDDEN) {
            if (pattern.test(text)) problems.push({ file: name, problem: rule });
        }
    }
    const expected = options.expectApiUrl?.replace(/\/+$/, '');
    if (expected && !bundleText.includes(expected)) {
        problems.push({ file: '*.js', problem: `the bundle does not contain the expected gateway URL ${expected}` });
    }
    return { files: files.length, problems };
}

function main(argv) {
    const args = argv.slice(2);
    let dir = 'dist';
    let expectApiUrl;
    for (let i = 0; i < args.length; i += 1) {
        if (args[i] === '--expect-api-url') {
            expectApiUrl = args[i + 1];
            i += 1;
        } else {
            dir = args[i];
        }
    }
    const { files, problems } = scanDist(dir, { expectApiUrl });
    if (problems.length > 0) {
        console.error(`Production asset check FAILED (${problems.length} problem(s)):`);
        for (const { file, problem } of problems) console.error(`  - ${file}: ${problem}`);
        return 1;
    }
    console.log(`Production asset check passed: ${files} files scanned, no forbidden content found.`);
    return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = main(process.argv);
}
