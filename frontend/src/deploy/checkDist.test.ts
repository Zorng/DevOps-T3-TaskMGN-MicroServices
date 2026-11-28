// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanDist } from '../../scripts/checkDist.mjs';

const dirs: string[] = [];

function makeDist(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'dist-check-'));
    dirs.push(dir);
    for (const [name, content] of Object.entries(files)) {
        const full = join(dir, name);
        mkdirSync(join(full, '..'), { recursive: true });
        writeFileSync(full, content);
    }
    return dir;
}

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const INDEX = '<!doctype html><div id="root"></div><script src="/assets/index-abc.js"></script>';

describe('scanDist', () => {
    it('passes a clean build and counts its files', () => {
        const dir = makeDist({
            'index.html': INDEX,
            'assets/index-abc.js': 'const api="https://gateway.example";console.log(api)',
            'assets/index-abc.css': 'body{margin:0}',
        });
        expect(scanDist(dir)).toEqual({ files: 3, problems: [] });
    });

    it('fails when there is no build output', () => {
        const dir = makeDist({ 'other.txt': 'x' });
        expect(scanDist(dir).problems[0]?.problem).toMatch(/run the production build first/);
    });

    it.each([
        ['a private key', '-----BEGIN PRIVATE KEY-----\nabc', 'private key block'],
        ['a Google client secret', 'const s="GOCSPX-abcdefghijklmnop";', 'Google OAuth client secret'],
        ['a client_secret field', 'form.append("client_secret", x)', 'client_secret field'],
        ['the service key header', 'headers["X-Service-Key"]=k', 'service credential header name'],
        ['an AWS key', 'k="AKIAABCDEFGHIJKLMNOP"', 'AWS access key ID'],
        ['a signed token', 't="eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk"', 'signed token (JWT)'],
        ['the mock service worker', 'importScripts("mockServiceWorker.js")', 'mock service worker'],
        ['a database URL with a password', 'u="postgresql://app:hunter2@db:5432/x"', 'database or broker URL with a password'],
    ])('reports %s without printing it', (_label, content, rule) => {
        const dir = makeDist({ 'index.html': INDEX, 'assets/index-abc.js': content });
        const { problems } = scanDist(dir);
        expect(problems).toEqual([{ file: 'assets/index-abc.js', problem: rule }]);
        expect(JSON.stringify(problems)).not.toContain('hunter2');
    });

    it('allows a database URL without a password and ordinary https URLs', () => {
        const dir = makeDist({ 'index.html': INDEX, 'assets/index-abc.js': 'a="postgresql://db:5432/x";b="https://a.example/p"' });
        expect(scanDist(dir).problems).toEqual([]);
    });

    it('fails on an environment file in the output', () => {
        const dir = makeDist({ 'index.html': INDEX, '.env.local': 'VITE_X=1' });
        expect(scanDist(dir).problems).toEqual([{ file: '.env.local', problem: 'environment file in the build output' }]);
    });

    it('ignores binary files', () => {
        const dir = makeDist({ 'index.html': INDEX, 'favicon.png': 'AKIAABCDEFGHIJKLMNOP' });
        expect(scanDist(dir).problems).toEqual([]);
    });

    it('checks that the configured gateway URL is in the bundle', () => {
        const dir = makeDist({ 'index.html': INDEX, 'assets/index-abc.js': 'const api="https://gateway.example";' });
        expect(scanDist(dir, { expectApiUrl: 'https://gateway.example/' }).problems).toEqual([]);
        const missing = scanDist(dir, { expectApiUrl: 'https://other.example' }).problems;
        expect(missing).toHaveLength(1);
        expect(missing[0]?.problem).toMatch(/expected gateway URL https:\/\/other\.example/);
    });
});
