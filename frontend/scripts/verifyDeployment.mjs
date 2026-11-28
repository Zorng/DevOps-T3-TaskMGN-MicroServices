#!/usr/bin/env node
// Read-only checks of a deployed frontend and its gateway, from the outside, as a browser
// on the Netlify origin would see them. It sends no credentials and changes no data.
//
// Usage:
//   node scripts/verifyDeployment.mjs --site https://your-site.netlify.app --api https://gateway.example
//
// It covers: HTTPS, the single-page-app rewrite for deep links, that the bundle loads,
// and gateway CORS (preflights on the routes the app calls, rejection of an unknown origin,
// and the headers a cross-origin page may read).
// It does NOT cover Google sign-in or any signed-in behavior: those are the manual journey
// in README.md, because they need real accounts.

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEEP_LINKS = [
    '/workspaces',
    '/notifications',
    '/invitations',
    '/invitations/00000000-0000-4000-8000-000000000000',
    '/workspaces/00000000-0000-4000-8000-000000000000/tasks/00000000-0000-4000-8000-000000000001',
];
const FOREIGN_ORIGIN = 'https://not-allowed.example.invalid';
const SAMPLE_ID = '00000000-0000-4000-8000-000000000000';

function trimSlash(url) {
    return url.replace(/\/+$/, '');
}

function listHeader(value) {
    return (value ?? '')
        .split(',')
        .map((part) => part.trim().toLowerCase())
        .filter(Boolean);
}

/**
 * @param {{ site: string, api: string, origin?: string, allowInsecure?: boolean, fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ name: string, status: 'pass'|'fail'|'warn', detail: string }[]>}
 */
export async function verifyDeployment({ site, api, origin, allowInsecure = false, fetchImpl = fetch }) {
    const siteUrl = trimSlash(site);
    const apiUrl = trimSlash(api);
    const browserOrigin = origin ?? new URL(siteUrl).origin;
    const results = [];
    const add = (name, ok, detail = '', warnOnly = false) =>
        results.push({ name, status: ok ? 'pass' : warnOnly ? 'warn' : 'fail', detail: ok ? detail : detail });

    async function call(url, init) {
        try {
            return await fetchImpl(url, { redirect: 'manual', ...init });
        } catch (error) {
            return { failed: error instanceof Error ? error.message : String(error) };
        }
    }

    add('Site is served over HTTPS', siteUrl.startsWith('https://') || allowInsecure, siteUrl);
    add('Gateway is served over HTTPS', apiUrl.startsWith('https://') || allowInsecure, apiUrl);

    // --- the static site -------------------------------------------------------------
    const home = await call(`${siteUrl}/`);
    let indexHtml = '';
    if (home.failed) {
        add('Site home page loads', false, home.failed);
    } else {
        indexHtml = await home.text();
        add(
            'Site home page loads',
            home.status === 200 && (home.headers.get('content-type') ?? '').includes('text/html') && indexHtml.includes('id="root"'),
            `status ${home.status}`,
        );
    }

    for (const path of DEEP_LINKS) {
        const response = await call(`${siteUrl}${path}`);
        if (response.failed) {
            add(`Deep link ${path.replace(/[0-9a-f-]{36}/g, '<id>')}`, false, response.failed);
            continue;
        }
        const body = await response.text();
        add(
            `Deep link ${path.replace(/[0-9a-f-]{36}/g, '<id>')} serves the app`,
            response.status === 200 && body.includes('id="root"'),
            `status ${response.status}`,
        );
    }

    const scripts = [...indexHtml.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);
    add('Index page references a script bundle', scripts.length > 0, `${scripts.length} script(s)`);
    for (const src of scripts) {
        const url = new URL(src, `${siteUrl}/`).toString();
        const response = await call(url);
        const type = response.failed ? '' : (response.headers.get('content-type') ?? '');
        add(
            `Bundle ${src} loads as JavaScript`,
            !response.failed && response.status === 200 && type.includes('javascript'),
            response.failed ?? `status ${response.status}, ${type || 'no content type'}`,
        );
    }

    // --- gateway CORS ----------------------------------------------------------------
    // The gateway answers a preflight per route, with only the methods that route has, so each
    // check uses the route the app really calls.
    async function preflight(label, path, method, headers) {
        const response = await call(`${apiUrl}${path}`, {
            method: 'OPTIONS',
            headers: {
                Origin: browserOrigin,
                'Access-Control-Request-Method': method,
                'Access-Control-Request-Headers': headers.join(','),
            },
        });
        if (response.failed) return add(label, false, response.failed);
        const allowOrigin = response.headers.get('access-control-allow-origin');
        const allowMethods = listHeader(response.headers.get('access-control-allow-methods'));
        const allowHeaders = listHeader(response.headers.get('access-control-allow-headers'));
        const problems = [];
        if (response.status < 200 || response.status > 299) problems.push(`status ${response.status}`);
        if (allowOrigin !== browserOrigin) problems.push(`Access-Control-Allow-Origin is ${allowOrigin ?? 'missing'}, expected ${browserOrigin}`);
        if (!allowMethods.includes(method.toLowerCase()) && !allowMethods.includes('*')) problems.push(`method ${method} not allowed`);
        const missing = headers.filter((h) => !allowHeaders.includes(h) && !allowHeaders.includes('*'));
        if (missing.length > 0) problems.push(`headers not allowed: ${missing.join(', ')}`);
        add(label, problems.length === 0, problems.join('; ') || `status ${response.status}`);
    }

    await preflight('CORS preflight for sign-in (POST challenge)', '/api/v1/auth/google/challenges', 'POST', ['content-type']);
    await preflight('CORS preflight for a signed-in read (GET /me)', '/api/v1/me', 'GET', ['authorization']);
    await preflight('CORS preflight for a create (POST with Idempotency-Key)', '/api/v1/workspaces', 'POST', ['authorization', 'content-type', 'idempotency-key']);
    await preflight('CORS preflight for an update (PATCH with If-Match)', `/api/v1/workspaces/${SAMPLE_ID}`, 'PATCH', ['authorization', 'content-type', 'if-match']);
    await preflight('CORS preflight for a delete (DELETE with If-Match)', `/api/v1/workspaces/${SAMPLE_ID}`, 'DELETE', ['authorization', 'if-match']);

    const foreign = await call(`${apiUrl}/api/v1/me`, {
        method: 'OPTIONS',
        headers: {
            Origin: FOREIGN_ORIGIN,
            'Access-Control-Request-Method': 'GET',
            'Access-Control-Request-Headers': 'authorization',
        },
    });
    if (foreign.failed) {
        add('Gateway refuses an unknown origin', false, foreign.failed);
    } else {
        const allowOrigin = foreign.headers.get('access-control-allow-origin');
        add(
            'Gateway refuses an unknown origin',
            allowOrigin !== FOREIGN_ORIGIN && allowOrigin !== '*' && foreign.status >= 400,
            `status ${foreign.status}, Access-Control-Allow-Origin ${allowOrigin ?? 'absent'}`,
        );
    }

    const me = await call(`${apiUrl}/api/v1/me`, { headers: { Origin: browserOrigin, Accept: 'application/json' } });
    if (me.failed) {
        add('Unauthenticated request is answered with a CORS-readable 401', false, me.failed);
    } else {
        const allowOrigin = me.headers.get('access-control-allow-origin');
        let code;
        try {
            code = (await me.json())?.error?.code;
        } catch {
            code = undefined;
        }
        add(
            'Unauthenticated request is answered with a CORS-readable 401',
            me.status === 401 && allowOrigin === browserOrigin && typeof code === 'string',
            `status ${me.status}, Access-Control-Allow-Origin ${allowOrigin ?? 'missing'}, error code ${code ?? 'missing'}`,
        );
        const exposed = listHeader(me.headers.get('access-control-expose-headers'));
        const has = (h) => exposed.includes(h) || exposed.includes('*');
        add(
            'ETag is exposed to the browser (needed for If-Match updates)',
            has('etag'),
            `Access-Control-Expose-Headers: ${exposed.join(', ') || 'missing'}`,
        );
        add('X-Request-ID is exposed to the browser', has('x-request-id'), 'helps users quote an error', true);
        add('Retry-After is exposed to the browser', has('retry-after'), 'lets the app honor 503 and 429 waits', true);
        add('Responses vary by Origin', listHeader(me.headers.get('vary')).includes('origin'), 'Vary: Origin avoids wrong cached CORS answers', true);
    }
    return results;
}

function parseArgs(argv) {
    const args = { allowInsecure: false };
    for (let i = 2; i < argv.length; i += 1) {
        const flag = argv[i];
        if (flag === '--site') args.site = argv[++i];
        else if (flag === '--api') args.api = argv[++i];
        else if (flag === '--origin') args.origin = argv[++i];
        else if (flag === '--allow-insecure') args.allowInsecure = true;
        else throw new Error(`Unknown option ${flag}`);
    }
    return args;
}

async function main(argv) {
    let args;
    try {
        args = parseArgs(argv);
    } catch (error) {
        console.error(error.message);
        return 2;
    }
    if (!args.site || !args.api) {
        console.error('Usage: node scripts/verifyDeployment.mjs --site <https://site> --api <https://gateway> [--origin <origin>]');
        return 2;
    }
    const results = await verifyDeployment(args);
    const label = { pass: 'PASS', fail: 'FAIL', warn: 'WARN' };
    for (const r of results) console.log(`${label[r.status]}  ${r.name}${r.detail ? ` (${r.detail})` : ''}`);
    const failed = results.filter((r) => r.status === 'fail').length;
    const warned = results.filter((r) => r.status === 'warn').length;
    console.log(`\n${results.length - failed - warned} passed, ${failed} failed, ${warned} warning(s). Checked ${new Date().toISOString()}.`);
    return failed > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await main(process.argv);
}
