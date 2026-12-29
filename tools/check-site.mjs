// Checks that the website and the database are answering. Run by
// .github/workflows/uptime.yml, or by hand:  node tools/check-site.mjs
import fs from 'node:fs';

const SITE = process.env.SITE_URL || 'https://breedlinkbutuan.site/';
const config = fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
const DATABASE = 'https://' + /connect-src[^;]*https:\/\/([\w.-]+\.supabase\.co)/.exec(config)[1] + '/auth/v1/health';

async function answer(url) {
    for (let attempt = 1; ; attempt++) {                 // one slow moment is not an outage
        try {
            const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
            if (r.status < 500 || attempt === 3) return { status: r.status, text: await r.text() };
        } catch (e) { if (attempt === 3) return { status: 0, text: e.message }; }
        await new Promise(r => setTimeout(r, 5000));
    }
}

const [site, database] = await Promise.all([answer(SITE), answer(DATABASE)]);
const problems = [];

if (site.status === 200 && site.text.includes('BreedLink')) console.log('Website: working');
else if (site.status === 429 || site.status === 403) console.log('::warning::Website: Vercel Bot Protection blocked this check, so the page itself was not checked. Set it to Log in Vercel > Firewall.');
else problems.push(`Website: answered ${site.status || 'nothing'}`);

// Without a key the database answers "401", which is enough to know it is running.
if (database.status > 0 && database.status < 500) console.log('Database: working');
else problems.push(`Database: answered ${database.status || 'nothing'}`);

problems.forEach(p => console.log('::error::' + p));
process.exitCode = problems.length ? 1 : 0;
