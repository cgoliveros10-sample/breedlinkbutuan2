// Shared helpers for the tests. No packages to install: run  node --test tests/
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

function list(dir, ext) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(e => {
        const p = `${dir}/${e.name}`;
        return e.isDirectory() ? list(p, ext) : p.endsWith(ext) ? [p] : [];
    });
}
export const PAGES = ['index.html', ...list('pages', '.html')];
export const SCRIPTS = list('scripts', '.js').filter(f => f !== 'scripts/inject-env.js');

// ── actions.js in a tiny fake page ───────────────────────────────────────
export function loadActions(extra = {}) {
    const window = { ...extra };
    const context = {
        window, console: { warn() {}, error() {} }, sessionStorage: { setItem() {} },
        document: { getElementById: () => null, documentElement: { nodeType: 3 } },
        MutationObserver: class { observe() {} },
    };
    vm.runInNewContext(read('scripts/shared/actions.js'), context);
    return window;
}

// Every data-on... attribute in a file, with ${...} replaced by a sample value.
export function handlersIn(file) {
    const text = read(file), found = [];
    for (const m of text.matchAll(/\sdata-on([a-z]+)=\\?"(.*?)\\?"(?=[\s>/]|$)/gs)) {
        const line = text.slice(0, m.index).split('\n').length;
        found.push({ file, line, event: m[1], text: sample(m[2]) });
    }
    return found;
}
function sample(text) {
    let out = '';
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '$' && text[i + 1] === '{') {                 // template value
            const start = i + 2; let depth = 1; i++;
            while (depth) { i++; if (text[i] === '{') depth++; if (text[i] === '}') depth--; }
            const code = text.slice(start, i);
            out += code.startsWith('jsArg(') ? '"x"' : code.includes('JSON.stringify(imgs)') ? '["x"]' : '1';
        } else out += text[i];
    }
    return out.replace(/' \+ [^']+ \+ '/g, '1')                        // 'a' + value + 'b'
              .replace(/\\'/g, "'").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

// ── db.js with a fake browser and a fake server ──────────────────────────
export function loadDb({ session = {}, local = {}, respond = () => ({ status: 200, body: [] }) } = {}, file = 'scripts/shared/db.js') {
    class Storage {
        constructor(data) { Object.defineProperty(this, 'data', { value: { ...data } }); }
        getItem(k) { return k in this.data ? this.data[k] : null; }
        setItem(k, v) { this.data[k] = String(v); }
        removeItem(k) { delete this.data[k]; }
        clear() { for (const k of Object.keys(this.data)) delete this.data[k]; }
    }
    const requests = [];
    const window = { sessionStorage: new Storage(session), localStorage: new Storage(local), addEventListener() {}, location: { origin: 'https://test.local' } };
    const context = {
        window, Storage, sessionStorage: window.sessionStorage, localStorage: window.localStorage,
        location: { reload() {} }, console: { log() {}, warn() {}, error() {} },
        setInterval: () => 0, clearInterval() {}, setTimeout, atob, URL, encodeURIComponent,
        fetch: async (url, options = {}) => {
            const request = { url, method: options.method || 'GET', headers: options.headers || {}, body: options.body ? JSON.parse(options.body) : undefined };
            requests.push(request);
            const { status = 200, body } = respond(request, requests.length);
            return new Response(status === 204 || body === undefined ? null : JSON.stringify(body), { status });
        },
    };
    const source = (path.isAbsolute(file) ? fs.readFileSync(file, 'utf8') : read(file))
        .replaceAll('%%SUPABASE_URL%%', 'https://db.test').replaceAll('%%SUPABASE_ANON_KEY%%', 'sb_publishable_test');
    vm.runInNewContext(source, context);
    return { db: window.supabase, requests, window };
}

export const token = (secondsLeft = 3600) =>
    ['x', btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + secondsLeft })), 'x'].join('.');
