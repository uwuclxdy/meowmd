import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Session, difference } from './session.js';
import { TEXT_KINDS } from './pieces.js';

const require = createRequire(import.meta.url);
const marked = require('./vendor/marked.min.js');
marked.use(require('./vendor/marked-footnote.umd.js')());

const documentNamed = (name) => readFileSync(new URL(`./tests/${name}.md`, import.meta.url), 'utf8');
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', copy: '©', nbsp: '\u00a0' };
const decode = (entity) => {
    const number = /^&#(?:x([0-9a-f]+)|(\d+));$/i.exec(entity);
    return number ? String.fromCodePoint(number[1] ? parseInt(number[1], 16) : Number(number[2])) : NAMED[entity.slice(1, -1)] || entity;
};

function open(source, reader = {}) {
    const clock = { now: 0 };
    const session = new Session({ marked, reader: { decode, ...reader }, source, onChange() {}, now: () => clock.now });
    return Object.assign(session, {
        clock,
        text_() { return this.slot.units.map((unit) => unit.ch).join(''); },
        // Puts the caret behind `before` in the piece that has it.
        at(before) {
            const leaf = this.leaves().find((one) => TEXT_KINDS.has(one.kind) && this.open(one) && this.text_().includes(before));
            this.open(leaf);
            this.select(this.text_().indexOf(before) + before.length);
            return this;
        },
        range(text) {
            this.at(text);
            this.select(this.to - text.length, this.to);
            return this;
        },
        keys(text) {
            for (const ch of text) {
                clock.now += 100;
                assert.ok(ch === '\n' ? this.lineBreak() : this.type(ch), `${JSON.stringify(ch)} of ${JSON.stringify(text)}`);
            }
            return this;
        },
    });
}
const line = (session, start) => session.text.split('\n').find((one) => one.startsWith(start));

test('a word in an empty cell and one in the next, undone and done again, touch those cells alone', () => {
    const table = documentNamed('table');
    const session = open(table);
    const row = (better, why) => table.replace('| 2 | `kettle.max` | the most water it takes |  |  |',
        `| 2 | \`kettle.max\` | the most water it takes |${better}|${why}|`);
    session.open(session.leaves().find((leaf) => leaf.row === 2 && leaf.column === 3));
    session.keys('limit');
    const one = row(' limit ', '  ');
    assert.equal(session.text, one);
    session.open(session.beside(session.slot.leaf, 1));
    session.keys('because');
    const two = row(' limit ', ' because ');
    assert.equal(session.text, two);
    const steps = [];
    for (const step of ['undo', 'undo', 'redo', 'redo']) {
        session[step]();
        steps.push(session.text);
    }
    assert.deepEqual(steps, [one, table, one, two]);
});

test('every piece opened and closed, typed into and taken back leaves the source as it was', () => {
    for (const name of ['table', 'everything', 'hostile']) {
        const source = documentNamed(name);
        const session = open(source);
        const count = session.leaves().length;
        let opened = 0;
        for (let n = 0; n < count; n++) {
            const leaf = session.leaves()[n];
            if (!session.open(leaf)) continue;
            opened++;
            const { at, end } = session.slot;
            for (const index of [0, session.slot.units.length >> 1, session.slot.units.length]) {
                session.open(session.leaves()[n], index);
                assert.ok(session.type('Q'), `${name}: ${leaf.text}`);
                const grown = session.text.length - source.length;
                assert.equal(session.text.slice(0, at), source.slice(0, at), leaf.text);
                assert.equal(session.text.slice(end + grown), source.slice(end), leaf.text);
                assert.ok(session.text.slice(at, end + grown).includes('Q'));
                assert.equal(session.leaves().length, count, leaf.text);
                session.erase(session.from - 1, session.from);
                session.close();
                assert.equal(session.text, source, `${name}: ${leaf.text}`);
            }
        }
        assert.ok(opened > 5, name);
    }
});

test('a piece whose place in the source is not certain does not open', () => {
    const first = (source) => {
        const session = open(source);
        return session.open(session.leaves()[0]);
    };
    // marked glues the last line to the first, over a line it leaves out.
    assert.equal(first('- a\n[x]: y\n  b\n'), false);
    assert.equal(first('- a\n  b\n'), true);
    // The code's own space is not shown, so the characters do not add up.
    assert.equal(first('`` a`` b\n'), false);
    assert.equal(first('`` a `` b\n'), true);
    // One half of the element is missing.
    assert.equal(first('a <kbd>b\n'), false);
    assert.equal(first('a <kbd>b</kbd>\n'), true);
});

test('typed characters show as typed when the source is read again', () => {
    const typed = ['* ', '_x_', '`', '|', '# ', '- ', '+ ', '1. ', '1) ', '> ', '[x](y)', '<b>', '&amp;', '\\', '~~x~~', '~',
        '**b**', '![x](y)', 'https://a.example', 'a@b.example', '    x', '&#42;', '\\*', '***'];
    const broken = ['\n===', '\n---', '\n- a', '\n| a |\n|---|'];
    const homes = {
        paragraph: ['before\n\n', 'hello world', '\n\nafter\n', '\\\n'],
        heading: ['# ', 'hello world', '\n\nafter\n'],
        item: ['- one\n- ', 'hello world', '\n  - child\n', '\\\n  '],
        quote: ['> a\n>\n> ', 'hello world', '\n\nafter\n', '\\\n> '],
        cell: ['| a | b |\n|---|---|\n| ', 'hello world', ' | c |\n', '<br>'],
    };
    // Written as numbers, no character can be markdown: that is what must show.
    const asNumbers = (text) => [...text].map((ch) => (/[a-z0-9]/i.test(ch) ? ch : `&#${ch.codePointAt(0)};`)).join('');
    const shows = (source) => marked.parse(source)
        .replace(/&(?:#\d+|\w+);/g, (entity) => ({ '<': '\ue000', '>': '\ue001', '&': '\ue002' }[decode(entity)] || decode(entity)))
        .replace(/ +/g, ' ').replace(/ ?(<\/?(?:p|li|h1|td|br)>) ?/g, '$1');
    for (const [home, [head, text, tail, br]] of Object.entries(homes)) {
        for (const [index, before] of [[0, ''], [6, 'hello '], [11, 'hello world']]) {
            for (const keys of br ? [...typed, ...broken] : typed) {
                const session = open(head + text + tail).at(text);
                session.select(index);
                session.keys(keys);
                const want = keys.split('\n').map(asNumbers).join(br);
                assert.equal(shows(session.text), shows(head + before.replace(/ $/, br && keys[0] === '\n' ? '' : ' ').replace(/^ $/, '') + want + text.slice(index) + tail),
                    `${JSON.stringify(keys)} in a ${home} at ${index}: ${JSON.stringify(session.text)}`);
            }
        }
    }
});

test('text typed at the edges of bold, code and links, and marks set on a selection', () => {
    const source = 'a **bold** `code` [link](https://a.example) [ref] z\n\n[ref]: https://b.example\n';
    const first = (session) => session.text.split('\n')[0];
    const cases = [
        ['a ', 'a X**bold** `code` [link](https://a.example) [ref] z'],
        ['bold', 'a **boldX** `code` [link](https://a.example) [ref] z'],
        ['bold ', 'a **bold** X`code` [link](https://a.example) [ref] z'],
        ['code', 'a **bold** `code`X [link](https://a.example) [ref] z'],
        ['lin', 'a **bold** `code` [linXk](https://a.example) [ref] z'],
        ['link', 'a **bold** `code` [link](https://a.example)X [ref] z'],
        ['re', 'a **bold** `code` [link](https://a.example) [reXf][ref] z'],
    ];
    for (const [before, want] of cases) assert.equal(first(open(source).at(before).keys('X')), want);

    const marking = (text, type) => {
        const session = open(source).range(text);
        session.mark(type);
        return first(session);
    };
    assert.equal(marking('ol', 'em'), 'a **b*ol*d** `code` [link](https://a.example) [ref] z');
    assert.equal(marking('ol', 'strong'), 'a **b**ol**d** `code` [link](https://a.example) [ref] z');
    assert.equal(marking('a bo', 'codespan'), 'a **bold** `code` [link](https://a.example) [ref] z'.replace('a **bold**', '`a `**`bo`ld**'));
    const linked = open(source).range('z');
    linked.link('https://c.example/a b(c)');
    assert.equal(first(linked), 'a **bold** `code` [link](https://a.example) [ref] [z](https://c.example/a%20b%28c%29)');
    const moved = open(source).at('lin');
    moved.link('https://d.example');
    assert.equal(first(moved), 'a **bold** `code` [link](https://d.example) [ref] z');
});

test('pasted text comes in as text, line by line where the piece can hold lines', () => {
    const text = 'x <script>\r\ny | z\n\n- w';
    const cases = [
        ['one two\n', 'one', 'onex \\<script>\\\ny | z\n\n\\- w two\n'],
        ['- one two\n- b\n', 'one', '- onex \\<script>\\\n  y | z\n- \\- w two\n- b\n'],
        ['# one two\n', 'one', '# onex \\<script> y | z - w two\n'],
        ['| a |\n|---|\n| one two |\n', 'one', '| a |\n|---|\n| onex \\<script> y \\| z - w two |\n'],
    ];
    for (const [source, before, want] of cases) {
        const session = open(source).at(before);
        assert.ok(session.paste(text));
        assert.equal(session.text, want);
        session.undo();
        assert.equal(session.text, source);
    }
});

test('Enter and Backspace write the piece they name and nothing beside it', () => {
    const cases = [
        ['Enter in a paragraph', 'one two\nthree\n', 'one', 'enter', 'one\n\ntwo\nthree\n'],
        ['in a quote', '> one two\n> three\n\nx\n', 'one', 'enter', '> one\n>\n> two\n> three\n\nx\n'],
        ['in a heading', '## one two ##\nx\n', 'one', 'enter', '## one ##\n\ntwo\n\nx\n'],
        ['in a heading over a line', 'one two\n---\nx\n', 'one', 'enter', 'one\n---\n\ntwo\n\nx\n'],
        ['in an item', '- one two\n  - child\n- b\n', 'one', 'enter', '- one\n- two\n  - child\n- b\n'],
        ['in a numbered item', '8. one two\n9. b\n', 'one', 'enter', '8. one\n9. two\n9. b\n'],
        ['in the ninth item, whose list would fall out of a tenth', '9. one two\n   - child\n', 'one', 'enter', '9. one\n9. two\n   - child\n'],
        ['in a ticked task', '- [x] one two\n', 'one', 'enter', '- [x] one\n- [ ] two\n'],
        ['in the last row', '| a | b |\n|---|---|\n| c | d |\n\nx\n', 'd', 'enter', '| a | b |\n|---|---|\n| c | d |\n|  |  |\n\nx\n'],
        ['Backspace in a paragraph', '**one**\n\n_two_\n', '', 'joinBefore', '**one**_two_\n', '_two_'],
        ['in an item with a list before it', '- one\n  - child\n- two\n  - other\n', '', 'joinBefore', '- onetwo\n  - child\n  - other\n', 'two'],
        ['behind a list', '- one\n\ntwo\n', '', 'joinBefore', '- one\n\ntwo\n', 'two'],
        ['in a cell', '| a | b |\n|---|---|\n', '', 'joinBefore', '| a | b |\n|---|---|\n', 'b'],
    ];
    for (const [name, source, before, key, want, piece] of cases) {
        const session = open(source).at(before || piece.replaceAll('_', ''));
        if (piece) session.select(0);
        session[key]();
        assert.equal(session.text, want, name);
    }
});

test('a new paragraph, item or cell is written once it has text, and one emptied and left goes', () => {
    const wrote = (source, before) => {
        const session = open(source).at(before);
        session.enter();
        assert.equal(session.text, source);
        return session.keys('new').text;
    };
    assert.equal(wrote('one\n# h\n', 'one'), 'one\n\nnew\n\n# h\n');
    assert.equal(wrote('> [!NOTE]\n> one\n', 'one'), '> [!NOTE]\n> one\n>\n> new\n');
    assert.equal(wrote('- one\n\n- b\n', 'one'), '- one\n\n- new\n\n- b\n');

    const left = (source, text) => {
        const session = open(source).range(text);
        session.erase();
        session.close();
        const { text: result } = session;
        session.undo();
        assert.equal(session.text, source);
        return result;
    };
    assert.equal(left('a\n\nb\n\nc\n', 'b'), 'a\n\nc\n');
    assert.equal(left('> a\n>\n> b\n\nc\n', 'b'), '> a\n\nc\n');
    assert.equal(left('a\n\n> b\n\nc\n', 'b'), 'a\n\nc\n');
    assert.equal(left('- a\n- b\n\nc\n', 'b'), '- a\n\nc\n');
    assert.equal(left('- [x] a\n- [ ] b\n', 'a'), '- [ ] b\n');
    assert.equal(left('- a\n  - child\n', 'a'), '-\n  - child\n');
    assert.equal(left('> [!NOTE]\n> a\n', 'a'), '> [!NOTE]\n');
    assert.equal(left('| a |\n|---|\n| b |\n', 'b'), '| a |\n|---|\n|  |\n');
});

test('one line of undo holds the preview, a task box and the editor, a step per run of typing', () => {
    const session = open('- [ ] task\n\none\n').at('one');
    const texts = [session.text];
    const carets = [];
    session.keys('ab');
    texts.push(session.text);
    session.writeText(3, 4, 'x', 'box', null, null);
    session.catchUp();
    texts.push(session.text);
    const typed = session.text + 'e';
    session.note(typed, 'type', { from: 17, to: 17 }, { from: 18, to: 18 });
    texts.push(typed);
    assert.deepEqual(texts, ['- [ ] task\n\none\n', '- [ ] task\n\noneab\n', '- [x] task\n\noneab\n', '- [x] task\n\noneab\ne']);
    for (const want of [texts[2], texts[1], texts[0]]) {
        carets.push(session.undo().from);
        assert.equal(session.text, want);
    }
    assert.equal(session.undo(), null);
    for (const want of texts.slice(1)) {
        carets.push(session.redo().from);
        assert.equal(session.text, want);
    }
    assert.deepEqual(carets, [17, 4, 15, 17, 4, 18]);

    const runs = open('one\n').at('one');
    runs.keys('ab');
    runs.clock.now += 1500;
    runs.keys('cd');
    runs.select(0);
    runs.keys('e');
    runs.erase(0, 1);
    const seen = [];
    while (runs.history.done.length) {
        runs.undo();
        seen.push(runs.text);
    }
    assert.deepEqual(seen, ['eoneabcd\n', 'oneabcd\n', 'oneab\n', 'one\n']);
});

test('a browser edit replaces whole characters even when one surrogate matches', () => {
    for (const next of ['\u{1f63b}', '\u{1023a}']) {
        assert.deepEqual(difference('a\u{1f63a}c', `a${next}c`), { at: 1, end: 3, text: next });
    }
});

test('a composition before repeated letters stays outside their marks', () => {
    const session = open('x**aa** z').at('x');
    const change = difference(session.text_(), 'xaaa z', session.caret());
    session.replace(change.at, change.end, change.text, 'type');
    session.keys('q');
    assert.equal(session.text, 'xaq**aa** z');
});

test('a phone keyboard correcting a word on either side of the caret changes that word', () => {
    assert.deepEqual(difference('teh cat', 'the cat', { from: 3, to: 3 }), { at: 1, end: 3, text: 'he' });
    assert.deepEqual(difference('cat teh', 'cat the', { from: 4, to: 4 }), { at: 5, end: 7, text: 'he' });
});

test('undoing a selection replacement in the editor keeps the preceding typing', () => {
    const session = open('middle');
    session.note('middlea', 'type', { from: 6, to: 6 }, { from: 7, to: 7 });
    session.note('middleb', 'type', { from: 6, to: 7 }, { from: 7, to: 7 });
    assert.deepEqual(session.undo(), { from: 6, to: 7 });
    assert.equal(session.text, 'middlea');
    session.redo();
    assert.equal(session.text, 'middleb');
});

test('a move inside an opened source starts a new undo step', () => {
    const session = open('```\nmoon\n```');
    const at = (n) => ({ from: n, to: n });
    session.writeText(0, 12, '```\nmoona\n```', 'type', at(8), at(9));
    session.writeText(0, 13, '```\nbmoona\n```', 'type', at(4), at(5));
    session.writeText(0, 14, '```\nbcmoona\n```', 'type', at(5), at(6));
    assert.deepEqual(session.undo(), at(4));
    assert.equal(session.text, '```\nmoona\n```');
    session.undo();
    assert.equal(session.text, '```\nmoon\n```');
});

test('a text the parser throws on is still the document, and undo leads out of it', (t) => {
    t.mock.method(console, 'error', () => {});
    const good = 'see[^1]\n\n[^1]: note\n';
    const deep = `${'>'.repeat(20000)} x\n${good}`;
    const session = open(good);
    session.note(deep, 'step', null, null);
    session.catchUp();
    assert.equal(session.leaves().length, 0);
    assert.ok(session.text === deep);
    session.undo();
    assert.equal(session.text, good);
    assert.deepEqual(session.leaves().map((leaf) => leaf.kind), ['para', 'note']);
    assert.ok(open(deep).text === deep);
});

test('a word lands in the piece that is open, whatever is ticked, split, typed or undone around it', () => {
    let seed = 1;
    const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
    // The pieces of a source as a reader sees them, read from nothing.
    const pieces = (source) => {
        const fresh = open(source);
        return fresh.leaves().flatMap((leaf) => (TEXT_KINDS.has(leaf.kind) && fresh.open(leaf) ? [fresh.text_()] : []));
    };
    const sources = [
        '- [ ] eggs\n- [ ] ham\n\nafter it\n\n- [x] far\n', '# head\n\nmilk tea\n\n1. uno\n2. dos\n   - [ ] in it\n\nend\n',
        '> quoted\n>\n> - [ ] one\n> - two\n\n| a | b |\n|---|---|\n| cc | dd |\n\n- [ ] last\n', 'same\n\n- [ ] same\n- [ ] same\n\nsame\n',
    ];
    for (let run = 0; run < 90; run++) {
        const session = open(sources[run % sources.length]);
        let texts = pieces(session.text);
        const states = [session.text];
        let here = null;        // { n, at }: the caret by the model's own count
        for (let step = 0; step < 14; step++) {
            const what = here ? random(9) : 8;
            if (what < 3) {
                const word = `w${run}x${step}`;
                if (here.draft) texts.splice(here.n, 0, '');
                texts[here.n] = texts[here.n].slice(0, here.at) + word + texts[here.n].slice(here.at);
                here = { n: here.n, at: here.at + word.length };
                assert.ok(session.type(word));
            } else if (what < 5) {
                const boxes = [...session.text.matchAll(/\[[ x]\]/g)];
                const at = boxes[random(boxes.length)]?.index + 1;
                if (!at) continue;
                session.writeText(at, at + 1, session.text[at] === 'x' ? ' ' : 'x', 'box', null, null);
                session.catchUp();
            } else if (what < 7 && !here.draft && here.at && session.slot.kind !== 'cell') {
                const [head, tail] = [texts[here.n].slice(0, here.at), texts[here.n].slice(here.at)];
                // The next item goes below what stands inside this one.
                if (/dos/.test(texts[here.n])) continue;
                session.enter();
                if (tail.trim()) texts.splice(here.n, 1, head.trimEnd(), tail.trimStart());
                here = { n: here.n + 1, at: 0, draft: !tail.trim() };
            } else if (what === 7 && states.length > 1) {
                session.undo();
                assert.ok(states.includes(session.text), session.text);
                texts = pieces(session.text);
                here = null;
            } else if (what === 8) {
                session.close();
                const leaves = session.leaves().filter((leaf) => TEXT_KINDS.has(leaf.kind));
                const n = random(leaves.length);
                here = { n, at: random(texts[n].length + 1) };
                assert.ok(session.open(leaves[n], here.at));
            }
            assert.deepEqual(pieces(session.text), texts, session.text);
            if (here && !here.draft) assert.equal(session.text_(), texts[here.n]);
            states.push(session.text);
        }
    }
});

test('nothing is written that the page would show otherwise, or over a newer text', () => {
    const refusing = open('one\n\ntwo\n', { shows: () => false }).at('one');
    assert.equal(refusing.type('X'), false);
    assert.equal(refusing.text, 'one\n\ntwo\n');
    assert.equal(refusing.refused.units.map((unit) => unit.ch).join(''), 'oneX');

    const behind = open('one\n\ntwo\n').at('two');
    behind.note('zero one\n\ntwo\n', 'type', null, null);
    assert.equal(behind.type('X'), false);
    assert.equal(behind.text, 'zero one\n\ntwo\n');
    behind.catchUp();
    behind.keys('X');
    assert.equal(behind.text, 'zero one\n\ntwoX\n');
    // The open piece itself was changed elsewhere: it is given up.
    behind.note('zero one\n\ntwo and three\n', 'type', null, null);
    behind.catchUp();
    assert.equal(behind.slot, null);
});

test('Enter in an emptied nested item leaves the list without changing the nesting of other items', () => {
    const empty = (source, word, next) => {
        const session = open(source).at(word);
        session.select(0, session.slot.units.length);
        session.erase();
        session.enter();
        session.keys(next);
        return session.text;
    };
    assert.equal(empty('- a\n  - b\n  - c\n- d\n', 'b', 'after'), '- a\n  - c\n- after\n- d\n');
    assert.equal(empty('- a\n  - b\n- d\n', 'b', 'after'), '- a\n- after\n- d\n');
    assert.equal(empty('- a\n  - b\n    - child\n  - c\n- d\n', 'b', 'after'), '- a\n  - &nbsp;\n    - child\n  - c\n- after\n- d\n');
});

test('a piece emptied, undone and redone goes when it is left', () => {
    const run = (source, word) => {
        const session = open(source).at(word);
        session.select(0, session.slot.units.length);
        session.erase();
        const back = session.undo();
        session.open(session.leafAt(back.from));
        session.selectOffsets(back.from, back.to);
        const again = session.redo();
        session.open(session.leafAt(again.from));
        session.selectOffsets(again.from, again.to);
        session.close();
        return session.text;
    };
    assert.equal(run('# Heading\n\nPara.\n', 'Heading'), 'Para.\n');
    assert.equal(run('One.\n\nTwo.\n\nThree.\n', 'Two.'), 'One.\n\nThree.\n');
});

test('a box ticked while an emptied paragraph is open leaves it alone and drops it when left', () => {
    const session = open('- [ ] task\n\nOne.\n\nTwo.\n\nThree.\n').at('Two.');
    session.select(0, session.slot.units.length);
    session.erase();
    session.writeText(3, 4, 'x', 'box', null, null);
    session.catchUp();
    assert.equal(session.text, '- [x] task\n\nOne.\n\n\n\nThree.\n');
    session.close();
    assert.equal(session.text, '- [x] task\n\nOne.\n\nThree.\n');
    session.undo();
    assert.equal(session.text, '- [ ] task\n\nOne.\n\n\n\nThree.\n');
    session.undo();
    assert.equal(session.text, '- [ ] task\n\nOne.\n\nTwo.\n\nThree.\n');
});

test('an emptied callout stays, and its text can be typed again', () => {
    const session = open('> [!NOTE]\n> hello\n\nlast para.\n').at('hello');
    session.select(0, session.slot.units.length);
    session.erase();
    session.close();
    assert.equal(session.text, '> [!NOTE]\n\nlast para.\n');
    assert.equal(session.open(session.leaves()[0]), true);
    assert.ok(session.type('X'));
    assert.equal(session.text, '> [!NOTE]X\n\nlast para.\n');
});
