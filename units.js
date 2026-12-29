// A piece as units: one per character on the screen, each with the source it
// was written as and the marks around it, outermost first. Editing moves units;
// a unit nobody touched is written back as the bytes it came from.

const VOID_OR_RAW = /^(?:area|base|col|embed|hr|input|link|meta|param|source|track|wbr|script|style|textarea|title|iframe|noembed|noframes|xmp)$/;
const ENTITY = /^&(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w+);/;

const isSpace = (unit) => !unit.br && !unit.entity && /^[ \t\n\r\f]$/.test(unit.ch);
const isWord = (unit) => !!unit && !unit.atom && /[\p{L}\p{N}]/u.test(unit.ch);
const sameMarks = (a, b) => a.marks.length === b.marks.length && a.marks.every((mark, n) => mark === b.marks[n]);

class Unreadable extends Error {}
const refuse = (why) => { throw new Unreadable(why); };

// `map[n]` is where character n of `text` stands in `source`. `skip` characters
// at the front are not the piece's own. Null when the units do not give back
// the exact source.
export function readUnits({ text, tokens, map, source, start, end, skip = 0 }, decode) {
    if (!map) return null;
    const units = [];
    const slice = (from, to) => source.slice(map[from], map[to]);
    const put = (ch, from, to, marks, more) => units.push({ ch, from: map[from], to: map[to], marks, ...more });
    const putText = (from, to, marks, literal) => {
        for (let i = from; i < to;) {
            const entity = !literal && text[i] === '&' ? ENTITY.exec(text.slice(i, Math.min(to, i + 40)))?.[0] : null;
            const seen = entity ? decode(entity) : null;
            if (seen !== null && seen !== entity) {
                put(seen, i, i + entity.length, marks, { entity: true });
                i += entity.length;
            } else {
                const ch = String.fromCodePoint(text.codePointAt(i));
                put(ch, i, i + ch.length, marks);
                i += ch.length;
            }
        }
    };
    const putAll = (list, from, to, outer) => {
        let t = from;
        for (let n = 0; n < list.length; n++) {
            const token = list[n];
            const { type, raw } = token;
            const next = t + raw.length;
            if (!text.startsWith(raw, t) || next > to) refuse('text');
            const wrap = (mark, head, tail, fill) => {
                const a = t + head;
                const b = next - tail;
                const before = units.length;
                fill(a, b, [...outer, Object.assign(mark, { open: slice(t, a), inner: slice(a, b), close: slice(b, next) })]);
                if (units.length === before) refuse('nothing inside');
            };
            const nested = (a, b, marks) => putAll(token.tokens, a, b, marks);
            if (type === 'text') putText(t, next, outer);
            else if (type === 'escape') put(raw[1], t, next, outer, { entity: raw[1] === ' ' });
            else if (type === 'br') put('\n', t, next, outer, { br: true });
            else if (type === 'strong') wrap({ type }, 2, 2, nested);
            else if (type === 'em') wrap({ type }, 1, 1, nested);
            else if (type === 'del') {
                const tildes = /^~~?/.exec(raw)[0].length;
                wrap({ type }, tildes, tildes, nested);
            } else if (type === 'codespan') {
                const ticks = /^`+/.exec(raw)[0].length;
                const body = raw.slice(ticks, -ticks).replace(/\n/g, ' ');
                const edge = ticks + (/[^ ]/.test(body) && body.length > 1 && body[0] === ' ' && body.at(-1) === ' ' ? 1 : 0);
                wrap({ type }, edge, edge, (a, b, marks) => putText(a, b, marks, true));
            } else if (type === 'link' && raw[0] !== '[') {
                const angle = raw[0] === '<' ? 1 : 0;
                wrap({ type, href: token.href, title: '', auto: true }, angle, angle, (a, b, marks) => putText(a, b, marks));
            } else if (type === 'link') {
                // marked reads the label without the backslashes before brackets.
                const at = [];
                let end = 1;
                for (const ch of token.text) {
                    if (raw[end] === '\\' && '[]'.includes(raw[end + 1]) && raw[end + 1] === ch) end++;
                    at.push(map[t + end - (raw[end - 1] === '\\' && end > 1 && '[]'.includes(ch) ? 1 : 0)]);
                    if (ch.length > 1) at.push(map[t + end + 1]);
                    end += ch.length;
                }
                if (raw[end] !== ']') refuse('label');
                const tail = raw.slice(end);
                const label = tail === ']' || tail === '][]';
                wrap({ type, href: token.href, title: token.title || '', label }, 1, tail.length, (a, b, marks) => {
                    const whole = { text, map };
                    ({ text } = token);
                    map = [...at, whole.map[b]];
                    putAll(token.tokens, 0, text.length, marks);
                    ({ text, map } = whole);
                });
            } else if (type === 'image' || type === 'footnoteRef') put('\ufffc', t, next, outer, { atom: true });
            else if (type === 'html') {
                const tag = /^<([a-zA-Z][\w-]*)/.exec(raw)?.[1].toLowerCase();
                if (!tag || VOID_OR_RAW.test(tag)) refuse('html');
                if (tag === 'br') put('\n', t, next, outer, { br: true });
                else if (tag === 'img') put('\ufffc', t, next, outer, { atom: true });
                else {
                    const opens = new RegExp(`^<${tag}(?=[\\s/>])`, 'i');
                    const closes = new RegExp(`^</${tag}\\s*>`, 'i');
                    let depth = 1;
                    let m = n;
                    let at = next;
                    while (depth) {
                        const other = list[++m];
                        if (!other) refuse('unclosed html');
                        if (other.type === 'html') depth += opens.test(other.raw) ? 1 : closes.test(other.raw) ? -1 : 0;
                        if (depth) at += other.raw.length;
                    }
                    const after = at + list[m].raw.length;
                    const before = units.length;
                    putAll(list.slice(n + 1, m), next, at, [...outer, {
                        type, tag, open: slice(t, next), inner: slice(next, at), close: slice(at, after),
                    }]);
                    if (units.length === before) refuse('nothing inside');
                    t = after;
                    n = m;
                    continue;
                }
            } else refuse(type);
            t = next;
        }
        if (t !== to) refuse('rest');
    };
    try {
        putAll(tokens, 0, text.length, []);
    } catch (error) {
        if (error instanceof Unreadable) return null;
        throw error;
    }
    units.splice(0, skip);
    // Spaces in a row show as one, and none at the ends or beside a break.
    const seen = [];
    for (const unit of units) {
        const last = seen.at(-1);
        if (isSpace(unit)) {
            if (!last) continue;
            if (isSpace(last) || last.br) {
                if (!sameMarks(last, unit)) return null;
                last.to = unit.to;
                continue;
            }
            unit.ch = ' ';
        } else if (unit.br && last && isSpace(last)) {
            if (!sameMarks(last, unit)) return null;
            unit.from = last.from;
            seen.pop();
        }
        seen.push(unit);
    }
    while (seen.length && (isSpace(seen.at(-1)) || seen.at(-1).br)) seen.pop();
    for (const unit of seen) unit.src = source.slice(unit.from, unit.to);
    const length = (unit, side) => unit.marks.reduce((n, mark) => n + mark[side].length, 0);
    const from = seen.length ? seen[0].from - length(seen[0], 'open') : start;
    const to = seen.length ? seen.at(-1).to + length(seen.at(-1), 'close') : start;
    if (from < start || to > end || emit(seen) !== source.slice(from, to)) return null;
    return { units: seen, lead: source.slice(start, from), trail: source.slice(to, end) };
}

/* ---------- changing ---------- */

const typedUnit = (ch, marks, cell) => ({ ch, marks, fresh: true, src: ch === '|' && cell ? '\\|' : ch });
const GOES_ON = /^(?:strong|em|del|b|i|s|u|mark)$/;

// The marks text typed before unit `index` takes: those of the unit before it,
// but plain text at the edge of a link or of code.
export function marksAt(units, index) {
    const marks = units[index - 1]?.marks || [];
    const after = units[index]?.marks || [];
    const edge = marks.findIndex((mark) => !after.includes(mark) && !GOES_ON.test(mark.tag || mark.type));
    return edge === -1 ? marks : marks.slice(0, edge);
}

function sharedMarks(units, from, to) {
    const [a, b] = [units[from].marks, units[to - 1].marks];
    const n = a.findIndex((mark, d) => mark !== b[d]);
    return n === -1 ? a : a.slice(0, n);
}

// `text` for units from..to. `brOf(marks)` makes a line break, where the piece
// can hold one; elsewhere a line end is a space.
export function replaceUnits(units, from, to, text, { cell = false, brOf = null, marks = null } = {}) {
    const inside = marks || (to > from ? sharedMarks(units, from, to) : marksAt(units, from));
    const plain = inside.filter((mark) => mark.type !== 'codespan');
    const typed = [];
    for (const ch of text.replace(/\r\n?/g, '\n').replace(brOf ? /[ \t]*\n[ \t]*/g : /\n+/g, '\n').replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f\ufffc]/g, '')) {
        typed.push(ch === '\n' && brOf ? brOf(plain) : typedUnit(/[\t\n]/.test(ch) ? ' ' : ch, inside, cell));
    }
    const head = units.slice(0, from);
    const tail = units.slice(to);
    // A break takes the spaces beside it: a line end there would be a blank line.
    if (typed[0]?.br) while (head.at(-1)?.ch === ' ') head.pop();
    if (typed.at(-1)?.br) while (tail[0]?.ch === ' ') tail.shift();
    const around = typed.length ? head.at(-1)?.marks.filter((mark) => tail[0]?.marks.includes(mark) && !inside.includes(mark)) : null;
    return {
        units: [...head, ...typed, ...(around?.length ? renewed(tail, around) : tail)],
        typed: new Set(typed),
        index: head.length + typed.length,
        // For the letters that follow: a word stays in what its first one went into.
        marks: typed.length ? inside : null,
    };
}

// What is left of a mark behind a gap in it is a mark of its own.
function renewed(units, marks) {
    const copies = new Map(marks.map((mark) => [mark, { ...mark }]));
    return units.map((unit) => ({ ...unit, marks: unit.marks.map((mark) => copies.get(mark) || mark) }));
}

// Runs of from..to that lie in the same marks reaching out of the range, with
// how many those are: a new mark goes just inside them.
function runsIn(units, from, to) {
    const reachesOut = (mark) => units[from - 1]?.marks.includes(mark) || units[to]?.marks.includes(mark);
    const runs = [];
    for (let n = from; n < to; n++) {
        const outer = units[n].marks.filter(reachesOut);
        const last = runs.at(-1);
        if (last && last.outer.length === outer.length && last.outer.every((mark, d) => mark === outer[d])) last.to = n + 1;
        else runs.push({ from: n, to: n + 1, outer });
    }
    return runs;
}

const without = (units, from, to, type) => [
    ...units.slice(0, from),
    ...units.slice(from, to).map((unit) => {
        const marks = unit.marks.filter((mark) => mark.type !== type);
        // What was literal in code can be markdown outside of it.
        return { ...unit, marks, ...(type === 'codespan' && marks.length < unit.marks.length ? { fresh: true } : null) };
    }),
    ...renewed(units.slice(to), units[to - 1].marks.filter((mark) => mark.type === type)),
];

function withMark(units, from, to, make) {
    const next = [...units];
    for (const run of runsIn(units, from, to)) {
        const mark = make();
        for (let n = run.from; n < run.to; n++) {
            const inner = units[n].marks.slice(run.outer.length);
            const code = mark.type === 'codespan';
            const marks = code ? [...run.outer, ...inner.filter((other) => other.type === 'link'), mark] : [...run.outer, mark, ...inner];
            next[n] = { ...units[n], marks, ...(code ? { src: units[n].src === '\\|' ? '\\|' : units[n].ch, entity: false } : null) };
        }
    }
    return next;
}

const SPELLING = { strong: '**', em: '*', codespan: '`' };
export const newMark = (type) => ({ type, open: SPELLING[type], inner: null, close: SPELLING[type] });

// Nothing can be marked inside code: the range takes in all of it.
function aroundCode(units, from, to) {
    const code = (n) => units[n]?.marks.find((mark) => mark.type === 'codespan');
    while (from && code(from) && code(from) === code(from - 1)) from--;
    while (to < units.length && code(to) && code(to) === code(to - 1)) to++;
    return [from, to];
}

// Puts a mark on from..to, or takes it off when all of it has it.
export function toggleMark(units, from, to, type) {
    if (type === 'codespan' && units.slice(from, to).some((unit) => unit.atom || unit.br)) return units;
    if (type !== 'codespan') [from, to] = aroundCode(units, from, to);
    const range = units.slice(from, to).filter((unit) => !unit.br && unit.ch !== ' ');
    if (!range.length) return units;
    const cleared = without(units, from, to, type);
    if (range.every((unit) => unit.marks.some((mark) => mark.type === type))) return cleared;
    return withMark(cleared, from, to, () => newMark(type));
}

export function linkAt(units, index) {
    const at = (n) => units[n]?.marks.find((mark) => mark.type === 'link');
    return at(index) || at(index - 1) || null;
}

// Links from..to to an address, or gives the link `old` another one. No address
// takes the link off.
export function setLink(units, from, to, address, old = null) {
    const href = address.trim().replace(/[\s()<>"\\|]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    const title = old?.title ? ` "${old.title.replaceAll('&quot;', '\\"')}"` : '';
    const link = { type: 'link', open: '[', inner: null, close: `](${href}${title})`, href, title: old?.title || '' };
    if (old) {
        return units.map((unit) => (unit.marks.includes(old)
            ? { ...unit, marks: unit.marks.flatMap((mark) => (mark !== old ? [mark] : href ? [link] : [])) } : unit));
    }
    [from, to] = aroundCode(units, from, to);
    const cleared = without(units, from, to, 'link');
    return href ? withMark(cleared, from, to, () => ({ ...link })) : cleared;
}

/* ---------- writing ---------- */

// How far a try goes to keep typed text text: which units may get a backslash,
// and whether marks take the spelling that works next to anything.
export const TRIES = [
    {}, { escape: 'typed' }, { escape: 'typed', near: true }, { escape: 'fresh' }, { stars: true }, { escape: 'fresh', stars: true }, { escape: 'fresh', wide: true },
    { sturdy: true }, { escape: 'fresh', sturdy: true }, { escape: 'all', sturdy: true }, { escape: 'all', sturdy: true, wide: true },
];

// Could markdown read the character as its own where it stands?
function isSpecial(units, i) {
    const { ch } = units[i];
    if ('\\`*[]<&~@'.includes(ch)) return true;
    if (ch === '_') return !(isWord(units[i - 1]) && isWord(units[i + 1]));
    if (ch === '!') return units[i + 1]?.ch === '[';
    const textOf = (from, to) => units.slice(Math.max(0, from), to).map((unit) => unit.ch).join('');
    if (ch === ':' && units[i + 1]?.ch === '/') return true;
    if (ch === '.' && /^www$/i.test(textOf(i - 3, i))) return true;
    if (!'#+-=>|:.)'.includes(ch)) return false;
    // Only at the start of a line, behind at most a number.
    let before = '';
    for (let n = i - 1; n >= 0 && !units[n].br && !units[n].src.includes('\n'); n--) {
        if (before.length > 9) return false;
        before = units[n].ch.trim() + before;
    }
    return '.)'.includes(ch) ? /^\d{1,9}$/.test(before) : before === '';
}

// The typed units with the last character before them that could have begun what
// they ended: the `<` of `<b>`, the `&` of `&amp;`, the `-` of a new item.
export function withOpener(units, typed) {
    let i = units.findIndex((unit) => typed.has(unit));
    while (--i >= 0) if (units[i].fresh && units[i].src === units[i].ch && isSpecial(units, i)) return new Set([units[i], ...typed]);
    return typed;
}

function sourceOf(units, i, level, typed) {
    const unit = units[i];
    if (!level.escape || unit.atom || unit.br || unit.src !== unit.ch) return unit.src;
    if (level.escape !== 'all' && !(level.escape === 'fresh' ? unit.fresh : typed?.has(unit))) return unit.src;
    if (unit.marks.some((mark) => mark.type === 'codespan')) return unit.src;
    if (unit.ch === ' ') {
        const bare = (other) => !other || other.br || other.ch === ' ';
        return level.wide && unit.fresh && (bare(units[i - 1]) || bare(units[i + 1])) ? '&#32;' : unit.src;
    }
    // A number can be read as nothing else; marked looks for backticks and
    // brackets even behind a backslash.
    if (level.wide) return /[!-/:-@[-`{-~]/.test(unit.ch) ? `&#${unit.ch.charCodeAt(0)};` : unit.src;
    return isSpecial(units, i) ? '\\' + unit.ch : unit.src;
}

function wrapMark(mark, inner, before, after, level) {
    const { type } = mark;
    if (type === 'codespan') {
        if (inner === mark.inner) return mark.open + inner + mark.close;
        const runs = (inner.match(/`+/g) || []).map((run) => run.length);
        let ticks = /^`+/.exec(mark.open)[0].length;
        while (runs.includes(ticks)) ticks++;
        const pad = mark.open.at(-1) === ' ' || /^`|`$/.test(inner) || (inner[0] === ' ' && inner.at(-1) === ' ' && inner.trim()) ? ' ' : '';
        return '`'.repeat(ticks) + pad + inner + pad + '`'.repeat(ticks);
    }
    if (type === 'link') {
        if (mark.auto && (inner !== mark.inner || level.sturdy)) return `[${inner}](${mark.href.replaceAll('&amp;', '&')})`;
        if (mark.label && inner !== mark.inner) return `[${inner}][${mark.inner}]`;
    }
    const beside = isWord(before) || isWord(after);
    if (level.sturdy && type !== 'link' && type !== 'html' && (beside || inner !== mark.inner)) {
        return `<${type}>${inner}</${type}>`;
    }
    // Beside a letter `_` is an underscore, `*` still a mark.
    if (level.stars && mark.open[0] === '_' && beside) return '*'.repeat(mark.open.length) + inner + '*'.repeat(mark.open.length);
    return mark.open + inner + mark.close;
}

// The source of units from..to, inside `depth` marks already written.
export function emit(units, level = {}, typed = null, depth = 0, from = 0, to = units.length) {
    let out = '';
    for (let i = from; i < to;) {
        const mark = units[i].marks[depth];
        if (!mark) {
            out += sourceOf(units, i++, level, typed);
            continue;
        }
        let end = i;
        while (end < to && units[end].marks[depth] === mark) end++;
        // A mark cannot start or end on a space: those stand outside it. Code
        // can, but a typed space at its end would not show.
        let a = i;
        let b = end;
        if (mark.type !== 'html') {
            const edge = (unit) => unit.br || (isSpace(unit) && (mark.type !== 'codespan' || unit.fresh));
            while (a < b && edge(units[a])) a++;
            while (b > a && edge(units[b - 1])) b--;
        }
        for (let n = i; n < a; n++) out += units[n].src;
        if (a < b) out += wrapMark(mark, emit(units, level, typed, depth + 1, a, b), units[a - 1], units[b], level);
        for (let n = b; n < end; n++) out += units[n].src;
        i = end;
    }
    return out;
}

// Keeps the spelling a try settled on for typed text, so the next key starts
// from it. The document's own text keeps its bytes for when the reason is gone.
export function settle(units, level, typed) {
    const sources = units.map((unit, i) => (unit.fresh ? sourceOf(units, i, level, typed) : unit.src));
    units.forEach((unit, i) => { unit.src = sources[i]; });
}

// The units a reader can tell apart: spaces folded, ends bare.
export function look(units) {
    const out = [];
    for (const unit of units) {
        const last = out.at(-1);
        if (!unit.br && !unit.atom && unit.ch === ' ') {
            if (last && !last.br && last.ch !== ' ') out.push({ ch: ' ', marks: [] });
        } else {
            if (unit.br && last?.ch === ' ') out.pop();
            if (!unit.br || out.length) out.push(unit);
        }
    }
    while (out.length && (out.at(-1).ch === ' ' || out.at(-1).br)) out.pop();
    return out;
}

// The element a mark becomes: `**x**` and `<strong>x</strong>` are one.
const markKey = ({ type, tag, href, title, open }) => (type === 'link' ? JSON.stringify([href.replaceAll('&amp;', '&'), title])
    : type === 'html' && open.toLowerCase() !== `<${tag}>` ? open : tag || type);

// Do two readings show the same? `pairs` ends up holding which mark or atom of
// the first is which of the second.
export function sameLook(mine, theirs, pairs = new Map()) {
    const a = look(mine);
    const b = look(theirs);
    if (a.length !== b.length) return false;
    const taken = new Set();
    for (let i = 0; i < a.length; i++) {
        if (a[i].ch !== b[i].ch || !a[i].br !== !b[i].br || !a[i].atom !== !b[i].atom) return false;
        if (a[i].br) continue;
        if (a[i].atom) {
            if (a[i].src !== b[i].src) return false;
            pairs.set(a[i], b[i]);
        }
        const [m, n] = [a[i].marks, b[i].marks];
        if (m.length !== n.length) return false;
        for (let d = 0; d < m.length; d++) {
            if (pairs.has(m[d]) ? pairs.get(m[d]) !== n[d] : taken.has(n[d]) || markKey(m[d]) !== markKey(n[d])) return false;
            pairs.set(m[d], n[d]);
            taken.add(n[d]);
        }
    }
    return true;
}
