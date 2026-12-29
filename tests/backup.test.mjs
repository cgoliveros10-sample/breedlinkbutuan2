// The backup tool against a small fake Supabase running on this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { backup } from '../tools/backup.mjs';
import { ROOT } from './helpers.mjs';

const posts = Array.from({ length: 2500 }, (_, i) => ({ id: i + 1, text: `post ${i + 1} ñ 🐶` }));
const photo = Buffer.from([0, 255, 13, 10, 200]);
const definitions = { posts: { properties: { id: { description: 'This is a Primary Key.<pk/>' }, text: {} } }, likes: { properties: { user_id: {}, post_id: {} } } };

async function withServer(run, { broken = false } = {}) {
    const seen = [];
    const server = http.createServer(async (req, res) => {
        const u = new URL(req.url, 'http://x'); let body = ''; for await (const c of req) body += c;
        seen.push(req.headers);
        const json = (o, headers = {}) => { res.writeHead(200, headers); res.end(JSON.stringify(o)); };
        if (u.pathname === '/rest/v1/') return json({ definitions });
        if (u.pathname === '/rest/v1/posts') { const from = +u.searchParams.get('offset'); return json(posts.slice(from, from + +u.searchParams.get('limit')), { 'content-range': `${from}-x/${posts.length}` }); }
        if (u.pathname === '/rest/v1/likes') { if (broken) { res.writeHead(500); return res.end(); } return json([], { 'content-range': '*/0' }); }
        if (u.pathname === '/auth/v1/admin/users') return json({ users: [{ id: 'u1' }] });
        if (u.pathname === '/storage/v1/bucket') return json([{ id: 'animals' }]);
        if (u.pathname === '/storage/v1/object/list/animals') return json(JSON.parse(body).prefix === '' ? [{ name: 'u1', id: null }] : [{ name: 'a b.jpg', id: '1', metadata: { size: photo.length } }]);
        if (u.pathname === '/storage/v1/object/animals/u1/a%20b.jpg') { res.writeHead(200); return res.end(photo); }
        res.writeHead(404); res.end();
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'breedlink-backup-test-'));
    try { await run(`http://127.0.0.1:${server.address().port}`, dest, seen); }
    finally { server.close(); fs.rmSync(dest, { recursive: true, force: true }); }
}

test('saves every row, account and file', () => withServer(async (url, dest, seen) => {
    const result = await backup({ url, key: 'sb_secret_test', dest, log() {} });
    assert.equal(result.complete, true);
    assert.deepEqual(result.tables, { posts: 2500, likes: 0 });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dest, 'data/posts.json'))), posts);
    assert.deepEqual(fs.readFileSync(path.join(dest, 'files/animals/u1/a%20b.jpg')), photo);
    assert.equal(result.accounts, 1);
    assert.ok(seen.every(h => h.apikey === 'sb_secret_test' && !h.authorization));
    assert.ok(!fs.readFileSync(path.join(dest, 'summary.json'), 'utf8').includes('sb_secret'));
}));

test('says so when something could not be saved', () => withServer(async (url, dest) => {
    const result = await backup({ url, key: 'k', dest, log() {} });
    assert.equal(result.complete, false);
    assert.match(result.problems[0], /table likes/);
    assert.equal(result.tables.posts, 2500);
}, { broken: true }));

test('refuses to save inside this public repository', async () => {
    await assert.rejects(backup({ url: 'http://127.0.0.1:1', key: 'k', dest: path.join(ROOT, 'copy') }), /outside the project/);
});
