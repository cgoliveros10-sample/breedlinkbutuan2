// The database client (scripts/shared/db.js) against a fake server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDb, token } from './helpers.mjs';

const query = url => { const u = new URL(url); return [u.pathname, ...[...u.searchParams].map(([k, v]) => `${k}=${v}`)]; };

test('select builds filters, order and limit', async () => {
    const { db, requests } = loadDb();
    await db.from('animals').select('id, name, owner:user_id(name)').eq('type', 'dog').neq('status', 'sold')
        .in('id', [1, 2]).or('a.eq.1,b.eq.2').order('created_at', { ascending: false }).limit(5);
    assert.deepEqual(query(requests[0].url), ['/rest/v1/animals', 'select=id,name,owner:user_id(name)', 'type=eq.dog', 'status=neq.sold',
        'id=in.(1,2)', 'or=(a.eq.1,b.eq.2)', 'order=created_at.desc', 'limit=5']);
});

test('special characters in values are encoded', async () => {
    const { db, requests } = loadDb();
    await db.from('profiles').select().eq('name', "O'Brien & Sons").filter('contact->>email', 'eq', 'a+b@test');
    assert.deepEqual(query(requests[0].url).slice(2), ["name=eq.O'Brien & Sons", 'contact->>email=eq.a+b@test']);
});

test('a query can be reused without mixing filters', async () => {
    const { db, requests } = loadDb();
    const base = db.from('posts').select('id');
    await base.eq('id', 1); await base.eq('id', 2);
    assert.deepEqual(requests.map(r => query(r.url)[2]), ['id=eq.1', 'id=eq.2']);
});

test('single and maybeSingle', async () => {
    const none = loadDb({ respond: r => r.headers.Accept ? { status: 406, body: {} } : { body: [] } });
    assert.equal((await none.db.from('profiles').select().eq('id', 1).single()).error.code, 'PGRST116');
    assert.deepEqual({ ...(await none.db.from('profiles').select().eq('id', 1).maybeSingle()) }, { data: null, error: null });
    const one = loadDb({ respond: () => ({ body: [{ id: 7 }] }) });
    assert.equal((await one.db.from('profiles').select().maybeSingle()).data.id, 7);
});

test('insert, update, upsert and delete send the right request', async () => {
    const { db, requests } = loadDb({ respond: r => r.method === 'DELETE' ? { status: 204 } : { status: 201, body: [{ id: 1 }] } });
    assert.equal((await db.from('posts').insert({ text: 'hi' }).select()).data[0].id, 1);
    await db.from('posts').update({ text: 'yo' }).eq('id', 1);
    await db.from('saved_posts').upsert({ a: 1 }, { onConflict: 'user_id, post_id' });
    assert.deepEqual({ ...(await db.from('posts').delete().eq('id', 1).neq('user_id', 2)) }, { data: null, error: null });
    assert.deepEqual(requests.map(r => r.method), ['POST', 'PATCH', 'POST', 'DELETE']);
    assert.equal(requests[0].headers.Prefer, 'return=representation');
    assert.deepEqual(requests[0].body, { text: 'hi' });
    assert.deepEqual(query(requests[2].url), ['/rest/v1/saved_posts', 'on_conflict=user_id,post_id']);
    assert.deepEqual(query(requests[3].url), ['/rest/v1/posts', 'id=eq.1', 'user_id=neq.2']);
});

test('errors from the server are reported, also for delete', async () => {
    const { db } = loadDb({ respond: () => ({ status: 403, body: { message: 'not allowed' } }) });
    for (const q of [db.from('posts').select(), db.from('posts').insert({}), db.from('posts').update({}).eq('id', 1), db.from('posts').delete().eq('id', 1), db.rpc('x')]) {
        const { data, error } = await q;
        assert.equal(data, null); assert.equal(error.message, 'not allowed');
    }
});

test('the project key is never sent as a login token', async () => {
    const out = loadDb();
    await out.db.from('posts').select();
    assert.equal(out.requests[0].headers.apikey, 'sb_publishable_test');
    assert.equal(out.requests[0].headers.Authorization, undefined);
    const t = token(), inside = loadDb({ session: { breedlink_token: t } });
    await inside.db.from('posts').select();
    assert.equal(inside.requests[0].headers.Authorization, `Bearer ${t}`);
});

test('an expired login is refreshed once, then the request continues', async () => {
    const fresh = token();
    const { db, requests } = loadDb({
        session: { breedlink_token: token(-10), breedlink_refresh_token: 'r1' },
        respond: r => r.url.includes('/auth/v1/token') ? { body: { access_token: fresh, refresh_token: 'r2' } } : { body: [] },
    });
    await Promise.all([db.from('posts').select(), db.from('animals').select()]);
    assert.equal(requests.filter(r => r.url.includes('/auth/v1/token')).length, 1);
    assert.ok(requests.filter(r => r.url.includes('/rest/')).every(r => r.headers.Authorization === `Bearer ${fresh}`));
});
