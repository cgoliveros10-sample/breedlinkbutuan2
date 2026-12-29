// Hosting settings: security headers, page links, and no secrets in the code.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PAGES, SCRIPTS, read } from './helpers.mjs';

const headers = file => Object.fromEntries(JSON.parse(read(file)).headers[0].headers.map(h => [h.key, h.value]));
const live = headers('vercel.json');

test('both Vercel files send the same headers', () => assert.deepEqual(headers('vercel.template.json'), live));

test('all six security headers are set', () => {
    for (const h of ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy', 'Content-Security-Policy', 'Strict-Transport-Security']) assert.ok(live[h], h);
});

test('the policy blocks inline scripts', () => {
    const csp = Object.fromEntries(live['Content-Security-Policy'].split(';').map(p => p.trim()).filter(Boolean).map(p => [p.split(' ')[0], p.split(' ').slice(1)]));
    assert.ok(!csp['script-src'].includes("'unsafe-inline'") && !csp['script-src'].includes("'unsafe-eval'"));
    assert.deepEqual(csp['script-src-attr'], ["'none'"]);
    assert.deepEqual(csp['object-src'], ["'none'"]);
    for (const page of PAGES) {
        for (const [, src] of read(page).matchAll(/<script[^>]*src="(https:[^"]+)"/g)) {
            assert.ok(csp['script-src'].some(s => s.startsWith('https:') && src.startsWith(s)), `${page} loads ${src}`);
        }
    }
});

test('every local script and style a page asks for exists', () => {
    const missing = [];
    for (const page of PAGES) {
        for (const [, src] of read(page).matchAll(/<(?:script|link)[^>]*(?:src|href)="((?!https?:|data:|#)[^"]+\.(?:js|css))(?:\?[^"]*)?"/g)) {
            if (!fs.existsSync(path.join(ROOT, path.dirname(page), src))) missing.push(`${page}: ${src}`);
        }
    }
    assert.deepEqual(missing, []);
});

test('no keys are saved in the code', () => {
    for (const file of [...PAGES, ...SCRIPTS]) assert.doesNotMatch(read(file), /eyJ[\w-]{20,}\.|sb_(secret|publishable)_[\w-]{10,}/, file);
});
