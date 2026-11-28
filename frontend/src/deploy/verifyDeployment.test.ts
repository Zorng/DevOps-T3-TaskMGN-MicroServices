// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { verifyDeployment, type VerifyOptions } from '../../scripts/verifyDeployment.mjs';

const SITE = 'https://taskmgn.netlify.app';
const API = 'https://gateway.example';
// Like the real gateway, a preflight lists only the methods of the route it was sent to.
function methodsFor(pathname: string): string {
    if (pathname === '/api/v1/auth/google/challenges') return 'POST';
    if (pathname === '/api/v1/me') return 'GET';
    if (pathname === '/api/v1/workspaces') return 'GET, POST';
    if (/^\/api\/v1\/workspaces\/[^/]+$/.test(pathname)) return 'GET, PATCH, DELETE';
    return 'GET';
}

const INDEX = '<!doctype html><div id="root"></div><script type="module" src="/assets/index-abc.js"></script>';

interface Behavior {
    allowedOrigin: string | null; // the one origin the fake gateway allows
    expose: string;
    deepLinksWork: boolean;
    allowedHeaders: string;
    meStatus: number;
}

const GOOD: Behavior = {
    allowedOrigin: SITE,
    expose: 'ETag, X-Request-ID, Retry-After',
    deepLinksWork: true,
    allowedHeaders: 'Authorization, Content-Type, Idempotency-Key, If-Match, X-Request-ID',
    meStatus: 401,
};

function fakeFetch(overrides: Partial<Behavior> = {}): typeof fetch {
    const b = { ...GOOD, ...overrides };
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const headers = new Headers(init?.headers);
        const origin = headers.get('origin');
        if (url.origin === SITE) {
            if (url.pathname === '/assets/index-abc.js') {
                return new Response('console.log(1)', { status: 200, headers: { 'content-type': 'text/javascript' } });
            }
            if (url.pathname === '/' || b.deepLinksWork) {
                return new Response(INDEX, { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
            }
            return new Response('Not Found', { status: 404 });
        }
        if (url.origin === API) {
            const allowed = origin !== null && origin === b.allowedOrigin;
            const cors: Record<string, string> = allowed
                ? {
                      'access-control-allow-origin': origin ?? '',
                      'access-control-expose-headers': b.expose,
                      vary: 'Origin',
                  }
                : {};
            if (init?.method === 'OPTIONS') {
                return new Response(allowed ? null : '{"error":{"code":"ORIGIN_NOT_ALLOWED"}}', {
                    status: allowed ? 204 : 403,
                    headers: allowed
                        ? { ...cors, 'access-control-allow-methods': methodsFor(url.pathname), 'access-control-allow-headers': b.allowedHeaders }
                        : {},
                });
            }
            return Response.json(
                { error: { code: 'UNAUTHENTICATED', message: 'Sign in', request_id: 'r' } },
                { status: b.meStatus, headers: cors },
            );
        }
        throw new Error(`unexpected request to ${url.origin}`);
    }) as typeof fetch;
}

async function run(overrides: Partial<Behavior> = {}, options: Partial<VerifyOptions> = {}) {
    return verifyDeployment({ site: `${SITE}/`, api: `${API}/`, fetchImpl: fakeFetch(overrides), ...options });
}

describe('verifyDeployment', () => {
    it('passes a correctly configured site and gateway', async () => {
        const results = await run();
        expect(results.filter((r) => r.status !== 'pass')).toEqual([]);
        expect(results.map((r) => r.name)).toEqual(
            expect.arrayContaining([
                'Site is served over HTTPS',
                'Site home page loads',
                'CORS preflight for sign-in (POST challenge)',
                'CORS preflight for a create (POST with Idempotency-Key)',
                'CORS preflight for an update (PATCH with If-Match)',
                'CORS preflight for a delete (DELETE with If-Match)',
                'Gateway refuses an unknown origin',
            ]),
        );
    });

    it('fails deep links when the single-page-app rewrite is missing', async () => {
        const failed = (await run({ deepLinksWork: false })).filter((r) => r.status === 'fail');
        expect(failed.length).toBeGreaterThanOrEqual(4);
        expect(failed.every((r) => r.name.startsWith('Deep link'))).toBe(true);
    });

    it('fails every CORS check when the gateway does not allow the Netlify origin', async () => {
        const failed = (await run({ allowedOrigin: 'https://other.netlify.app' })).filter((r) => r.status === 'fail');
        const names = failed.map((r) => r.name);
        expect(names).toContain('CORS preflight for a create (POST with Idempotency-Key)');
        expect(names).toContain('Unauthenticated request is answered with a CORS-readable 401');
        expect(failed.find((r) => r.name.startsWith('CORS preflight for a create'))?.detail).toMatch(/Access-Control-Allow-Origin is missing/);
    });

    it('fails when the gateway allows any origin', async () => {
        const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.origin === API && init?.method === 'OPTIONS') {
                return new Response(null, {
                    status: 204,
                    headers: {
                        'access-control-allow-origin': '*',
                        'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
                        'access-control-allow-headers': GOOD.allowedHeaders,
                    },
                });
            }
            return fakeFetch()(input, init);
        }) as typeof fetch;
        const results = await verifyDeployment({ site: SITE, api: API, fetchImpl });
        expect(results.find((r) => r.name === 'Gateway refuses an unknown origin')?.status).toBe('fail');
    });

    it('fails a preflight that does not allow If-Match', async () => {
        const failed = (await run({ allowedHeaders: 'Authorization, Content-Type, Idempotency-Key' })).filter((r) => r.status === 'fail');
        expect(failed.map((r) => r.name)).toEqual([
            'CORS preflight for an update (PATCH with If-Match)',
            'CORS preflight for a delete (DELETE with If-Match)',
        ]);
        expect(failed[0]?.detail).toMatch(/if-match/);
    });

    it('fails when ETag is not exposed but only warns for the other exposed headers', async () => {
        const results = await run({ expose: '' });
        expect(results.find((r) => r.name.startsWith('ETag is exposed'))?.status).toBe('fail');
        expect(results.find((r) => r.name.startsWith('X-Request-ID'))?.status).toBe('warn');
        expect(results.find((r) => r.name.startsWith('Retry-After'))?.status).toBe('warn');
    });

    it('fails an unauthenticated request that is not a 401', async () => {
        const results = await run({ meStatus: 200 });
        expect(results.find((r) => r.name.startsWith('Unauthenticated request'))?.status).toBe('fail');
    });

    it('requires HTTPS unless told otherwise', async () => {
        const fetchImpl = fakeFetch();
        const insecure = await verifyDeployment({ site: 'http://taskmgn.netlify.app', api: API, fetchImpl: async (u, i) => fetchImpl(String(u).replace('http://', 'https://'), i) });
        expect(insecure.find((r) => r.name === 'Site is served over HTTPS')?.status).toBe('fail');
        const allowed = await verifyDeployment({ site: 'http://taskmgn.netlify.app', api: API, allowInsecure: true, fetchImpl: async (u, i) => fetchImpl(String(u).replace('http://', 'https://'), i) });
        expect(allowed.find((r) => r.name === 'Site is served over HTTPS')?.status).toBe('pass');
    });

    it('reports a network failure as a failed check instead of throwing', async () => {
        const results = await verifyDeployment({
            site: SITE,
            api: API,
            fetchImpl: (async () => {
                throw new TypeError('fetch failed');
            }) as typeof fetch,
        });
        expect(results.find((r) => r.name === 'Site home page loads')).toEqual({ name: 'Site home page loads', status: 'fail', detail: 'fetch failed' });
    });
});
