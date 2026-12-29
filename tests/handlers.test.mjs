// Buttons and forms: every handler must be readable by actions.js and must point
// to a function that exists. Also guards against inline JavaScript coming back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGES, SCRIPTS, read, handlersIn, loadActions } from './helpers.mjs';

const actions = loadActions();
const { parse, ALLOWED, HELPERS } = actions.__actions;
const all = [...PAGES, ...SCRIPTS].filter(f => !f.endsWith('actions.js')).flatMap(handlersIn);

test('there are handlers to check', () => assert.ok(all.length > 450, `found ${all.length}`));

test('every handler can be read', () => {
    const bad = [];
    for (const h of all) { try { parse(h.text); } catch (e) { bad.push(`${h.file}:${h.line} ${e.message}`); } }
    assert.deepEqual(bad, []);
});

test('every allowed function exists in the scripts', () => {
    const code = SCRIPTS.map(read).join('\n');
    const missing = [...ALLOWED].filter(name =>
        !new RegExp(`(^|\\n)\\s*(async\\s+)?function\\s+${name}\\s*\\(|window\\.${name}\\s*=`).test(code));
    assert.deepEqual(missing, []);
});

test('no inline JavaScript in pages or templates', () => {
    const bad = [];
    for (const file of [...PAGES, ...SCRIPTS]) {
        const text = read(file);
        for (const m of text.matchAll(/[\s"']on(click|change|input|submit|key\w+|error|load|focus|blur|mouse\w+|touch\w+|paste|drop)=\\?["']/g)) bad.push(`${file}: ${m[0].trim()}`);
        if (/href=\\?["']javascript:/i.test(text)) bad.push(`${file}: javascript: link`);
    }
    for (const page of PAGES) {
        for (const m of read(page).matchAll(/<script(?![^>]*\ssrc=)[^>]*>/g)) bad.push(`${page}: ${m[0]}`);
    }
    assert.deepEqual(bad, []);
});

test('actions.js loads first on every page', () => {
    for (const page of PAGES) {
        const first = /<script[^>]*src="([^"]+)"/.exec(read(page));
        assert.match(first[1], /scripts\/shared\/actions\.js$/, page);
    }
});

test('text that tries to run code is refused', () => {
    const attacks = [
        "alert(1)", "eval('1')", "fetch('https://evil.test')", "saveBio();alert(document.cookie)",
        "openConversation('x');alert(1);//')", "window.location='https://evil.test'", "constructor('x')", "__proto__()",
        "saveBio(document.cookie)", "saveBio(alert(1))", "this.innerHTML='<img>'", "this.style.x=alert(1)", "saveBio`1`", "()=>1",
    ];
    for (const text of attacks) assert.throws(() => parse(text), undefined, text);
});

test('names with quotes and symbols arrive unchanged', () => {
    const decode = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    for (const name of ["O'Brien", 'Say "hi"', "x');alert(1);//", '<b>&amp;</b>', 'back\\slash', 'ñ 🐶', '']) {
        let got;
        const page = loadActions({ shareAnimal: (id, value) => { got = [id, value]; } });
        const attribute = page.jsArg(name);
        assert.doesNotMatch(attribute, /["'<>]/);
        page.__actions.parse(`shareAnimal(5, ${decode(attribute)})`)[0].run({}, {});
        assert.deepEqual(got, [5, name]);
    }
});

test('go() only opens pages of this site', () => {
    const page = loadActions({ location: { href: 'start' } });
    for (const bad of ['https://evil.test', '//evil.test', 'javascript:alert(1)', '../../x.html']) HELPERS.go.call(null, bad), page.__actions.HELPERS.go(bad);
    assert.equal(page.location.href, 'start');
    page.__actions.HELPERS.go('../index.html');
    assert.equal(page.location.href, '../index.html');
});
