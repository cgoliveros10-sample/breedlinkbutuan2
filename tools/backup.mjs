// Saves a private copy of all BreedLink data and uploaded files on this computer.
//
//     node tools/backup.mjs
//
// It asks for the Supabase secret key (Dashboard > Settings > API Keys > Secret keys).
// The key is not shown, saved or sent anywhere except to your Supabase project.
// For a scheduled run, set it as the environment variable BREEDLINK_SECRET_KEY instead.
//
// Copies go to  <your user folder>/BreedLink-Backups/<date>/ :
//     data/<table>.json    every row of every table
//     auth-users.json      the login accounts (passwords are never included)
//     files/<bucket>/...   every uploaded file
//     summary.json         what was saved
//
// The copy holds personal data. Keep it private and never put it in this repository.
//
// To put a table back, open its .json file and run this in the Supabase SQL Editor:
//     insert into public.posts select * from json_populate_recordset(null::public.posts, '...the file...');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = 1000;

export async function backup({ url, key, dest, log = console.log }) {
    const inside = path.relative(path.resolve(REPO), path.resolve(dest));
    if (!inside.startsWith('..') && !path.isAbsolute(inside)) throw new Error('Choose a folder outside the project. This repository is public.');

    const call = async (route, options = {}) => {
        const response = await fetch(url + route, { ...options, headers: { apikey: key, ...options.headers } });
        if (!response.ok) throw new Error(`${route.split('?')[0]} answered ${response.status}`);
        return response;
    };
    const save = (file, content) => {
        const target = path.resolve(dest, file);
        if (!target.startsWith(path.resolve(dest) + path.sep)) throw new Error('Unsafe file name: ' + file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
    };
    const summary = { started: new Date().toISOString(), tables: {}, accounts: 0, files: {}, problems: [] };
    const attempt = async (what, job) => {
        try { await job(); } catch (e) { summary.problems.push(`${what}: ${e.message}`); log(`  PROBLEM  ${what}: ${e.message}`); }
    };

    // Tables. The list comes from the database, so new tables are included.
    const { definitions } = await (await call('/rest/v1/', { headers: { Accept: 'application/openapi+json' } })).json();
    for (const [table, { properties }] of Object.entries(definitions)) {
        await attempt(`table ${table}`, async () => {
            const keys = Object.keys(properties).filter(c => /<pk\/>/.test(properties[c].description || ''));
            const order = (keys.length ? keys : Object.keys(properties)).map(encodeURIComponent).join(',');
            const rows = [];
            for (let total = Infinity; rows.length < total;) {
                const r = await call(`/rest/v1/${table}?select=*&order=${order}&limit=${PAGE}&offset=${rows.length}`, { headers: { Prefer: 'count=exact' } });
                const page = await r.json();
                total = Number(r.headers.get('content-range').split('/')[1]);
                rows.push(...page);
                if (!page.length && rows.length < total) throw new Error(`only ${rows.length} of ${total} rows arrived`);
            }
            save(`data/${table}.json`, JSON.stringify(rows, null, 1));
            summary.tables[table] = rows.length;
            log(`  ${table}: ${rows.length} rows`);
        });
    }

    await attempt('login accounts', async () => {
        const users = [];
        for (let page = 1; ; page++) {
            const batch = (await (await call(`/auth/v1/admin/users?page=${page}&per_page=${PAGE}`)).json()).users;
            users.push(...batch);
            if (batch.length < PAGE) break;
        }
        save('auth-users.json', JSON.stringify(users, null, 1));
        summary.accounts = users.length;
        log(`  login accounts: ${users.length}`);
    });

    await attempt('file list', async () => {
        for (const bucket of await (await call('/storage/v1/bucket')).json()) {
            summary.files[bucket.id] = 0;
            const folders = [''];
            while (folders.length) {
                const folder = folders.pop();
                for (let offset = 0; ; offset += PAGE) {
                    const list = await (await call(`/storage/v1/object/list/${encodeURIComponent(bucket.id)}`, {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ prefix: folder, limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } }),
                    })).json();
                    for (const item of list) {
                        const name = folder ? `${folder}/${item.name}` : item.name;
                        if (item.id === null) { folders.push(name); continue; }
                        const parts = name.split('/').map(encodeURIComponent).join('/');
                        await attempt(`file ${bucket.id}/${name}`, async () => {
                            const bytes = Buffer.from(await (await call(`/storage/v1/object/${encodeURIComponent(bucket.id)}/${parts}`)).arrayBuffer());
                            if (item.metadata && item.metadata.size !== undefined && item.metadata.size !== bytes.length) throw new Error('arrived incomplete');
                            save(`files/${encodeURIComponent(bucket.id)}/${parts}`, bytes);
                            summary.files[bucket.id]++;
                        });
                    }
                    if (list.length < PAGE) break;
                }
            }
            log(`  files in ${bucket.id}: ${summary.files[bucket.id]}`);
        }
    });

    summary.finished = new Date().toISOString();
    summary.complete = summary.problems.length === 0;
    save('summary.json', JSON.stringify(summary, null, 1));
    return summary;
}

function askHidden(question) {
    return new Promise(resolve => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl.question(question, answer => { rl.close(); process.stdout.write('\n'); resolve(answer.trim()); });
        rl._writeToOutput = () => {};
    });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const host = /connect-src[^;]*https:\/\/([\w.-]+\.supabase\.co)/.exec(fs.readFileSync(path.join(REPO, 'vercel.json'), 'utf8'))[1];
    const key = process.env.BREEDLINK_SECRET_KEY || await askHidden('Supabase secret key (hidden while you paste it): ');
    if (!key.startsWith('sb_secret_')) { console.error('That is not a secret key. It should start with sb_secret_'); process.exit(1); }
    const stamp = new Date().toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    const dest = path.join(os.homedir(), 'BreedLink-Backups', stamp);
    console.log(`Backing up ${host} to ${dest}`);
    try {
        const result = await backup({ url: 'https://' + host, key, dest });
        console.log(result.complete ? 'Backup complete.' : `BACKUP NOT COMPLETE: ${result.problems.length} problem(s), listed in summary.json`);
        process.exitCode = result.complete ? 0 : 1;
    } catch (e) { console.error('BACKUP FAILED: ' + e.message); process.exitCode = 1; }
}
