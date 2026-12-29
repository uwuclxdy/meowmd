// Changes to the markdown source, each tried and read back before it is made.
// No DOM here.
//
// A change names the leaves it replaces and what must stand there afterwards. It
// is accepted only when the source read again has exactly those leaves, showing
// exactly that, and every leaf around them as before. Otherwise there is no
// patch, and the document stays as it is.

import { readSource, unitsOf } from './pieces.js';
import { emit, look, replaceUnits, sameLook, settle, TRIES, withOpener } from './units.js';

const NOTE = /\[\^[^\]\n]+\](:?)/g;
const place = (leaf, key) => leaf.chunk.start + leaf[key];
const endOf = (leaf) => leaf.chunk.start + ([leaf.end, leaf.to].find((end) => end >= 0) ?? leaf.chunk.text.length);
export const placeOf = (leaf) => leaf.chunk.start + Math.max(leaf.start ?? -1, leaf.from, 0);

function chunkAt({ chunks }, offset) {
    let lo = 0;
    let hi = chunks.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (chunks[mid].start <= offset) lo = mid; else hi = mid - 1;
    }
    return lo;
}

// `reader` everywhere below: see the Session's.

// The whole source, whatever is in it: one the parser throws on is a block without pieces.
function readAll(marked, source) {
    try { return readSource(marked, source); } catch (error) {
        console.error(error);
        // The footnote plugin would take the next source for a part of this one.
        marked.defaults.walkTokens?.call(marked, { type: 'space' });
        return { source, chunks: [{ start: 0, text: source, read: source, defs: '', tokens: [], leaves: [] }], links: {}, notes: null, math: false, unread: true };
    }
}

const noteRefs = (tokens = []) => tokens.flatMap((token) => (token.type === 'footnoteRef' ? [token] : noteRefs(token.tokens)));

// Reads the source again with at..end replaced by `text`: only the blocks it
// touches and one on either side, as long as those two come out as they were.
export function reread(marked, doc, at, end, text) {
    const { chunks } = doc;
    const source = doc.source.slice(0, at) + text + doc.source.slice(end);
    const delta = text.length - (end - at);
    const edit = { at, end, text, source, delta };
    const final = chunks.length - 1;
    const stop = (n) => chunks[n].start + chunks[n].text.length;
    let lo = Math.max(0, chunkAt(doc, at) - 1);
    let hi = Math.min(final, chunkAt(doc, end) + 1);
    while (doc.notes && !doc.math) {
        const old = chunks.slice(lo, hi + 1);
        const start = chunks[lo].start;
        const region = source.slice(start, stop(hi) + delta);
        const notes = (part) => (part.match(NOTE) || []).join('');
        const hadNotes = notes(doc.source.slice(start, stop(hi)));
        const hasNotes = notes(region);
        if (hadNotes !== hasNotes || hasNotes.includes(':')) break;
        let read;
        try { read = readSource(marked, region, { links: doc.links, notes: copyNotes(doc.notes) }); } catch { break; }
        const same = (n, m) => read.chunks.at(n).text === old.at(m).text
            && read.chunks.at(n).tokens[0]?.type === old.at(m).tokens[0]?.type;
        const okLo = lo === 0 || same(0, 0);
        const okHi = hi === final || (read.chunks.length > 1 && same(-1, -1));
        if (!okLo || !okHi) {
            if (!okLo) lo = Math.max(0, lo - 2);
            if (!okHi) hi = Math.min(final, hi + (hi - lo) + 1);
            continue;
        }
        const defs = (list) => list.map((chunk) => chunk.defs).join();
        if (read.math || defs(old) !== defs(read.chunks)) break;
        // The plugin counts a reference it reads again as one more, and names it so.
        if (hasNotes) {
            const [was, now] = [old, read.chunks].map((list) => noteRefs(list.flatMap((chunk) => chunk.leaves)));
            if (now.length !== was.length) break;
            now.forEach((ref, n) => { ref.index = was[n].index; });
        }
        for (const chunk of read.chunks) chunk.start += start;
        return { ...edit, from: lo, to: hi + 1, old, chunks: read.chunks };
    }
    const read = readAll(marked, source);
    return { ...edit, from: 0, to: chunks.length, old: chunks, chunks: read.chunks, whole: read };
}

// Gives every leaf of a block that is read again the one that stands for it
// `later`: those before and behind the change keep their number from that side.
function handOn(old, fresh, { at, end }) {
    const [was, now] = [old, fresh].map((chunks) => chunks.flatMap((chunk) => chunk.leaves));
    const touched = was.findIndex((leaf) => endOf(leaf) > at);
    const before = touched === -1 ? was.length : touched;
    const behind = Math.max(before, was.findLastIndex((leaf) => placeOf(leaf) < end) + 1);
    const grown = now.length - was.length;
    was.forEach((leaf, n) => {
        const to = n < before ? n : n >= behind ? n + grown : Math.min(n, behind + grown - 1);
        leaf.later = now[to >= before || n < before ? to : -1] || null;
    });
}

// Makes the change in `doc`. Blocks that read the same stay the same objects.
export function applyPatch(doc, patch) {
    if (patch.unchanged) return patch;
    const { whole, delta } = patch;
    let { from, to } = patch;
    let fresh = patch.chunks;
    if (whole) {
        const shared = ({ links, notes }) => JSON.stringify([
            Object.entries(links || {}), (notes?.items || []).map((item) => [item.label, item.raw, item.refs.length]),
        ]);
        patch.all = shared(doc) !== shared(whole);
        Object.assign(doc, { links: whole.links, notes: patch.all ? copyNotes(whole.notes) : doc.notes, math: whole.math, unread: whole.unread });
    }
    const kept = new Map();
    if (!patch.all) {
        const keep = (a, b) => a.read === b.read && a.tokens[0]?.type === b.tokens[0]?.type && !!kept.set(a, b);
        while (fresh.length && from < to && keep(fresh[0], doc.chunks[from])) { fresh = fresh.slice(1); from++; }
        while (fresh.length && from < to && keep(fresh.at(-1), doc.chunks[to - 1])) { fresh = fresh.slice(0, -1); to--; }
    }
    handOn(doc.chunks.slice(from, to), fresh, patch);
    doc.chunks = [...doc.chunks.slice(0, from), ...fresh, ...doc.chunks.slice(to)];
    for (let n = from + fresh.length; n < doc.chunks.length; n++) doc.chunks[n].start += delta;
    doc.source = patch.source;
    // The leaves this change made, as they stand in the document now.
    const now = (leaf) => (leaf && kept.has(leaf.chunk) ? kept.get(leaf.chunk).leaves[leaf.chunk.leaves.indexOf(leaf)] : leaf);
    patch.made = patch.made?.map(now);
    if (patch.slot?.leaf) {
        patch.slot.leaf = now(patch.slot.leaf);
        patch.slot.box = patch.slot.leaf.box;
    }
    return patch;
}

// The footnote plugin keeps one object for every source it reads and adds to it
// while reading, so a document holds a copy and hands out copies.
function copyNotes(notes) {
    if (!notes) return null;
    const copies = new Map(notes.rawItems.map((item) => [item, { ...item, refs: [...item.refs] }]));
    return { ...notes, rawItems: [...copies.values()], items: notes.items.map((item) => copies.get(item)) };
}

export function openDoc(marked, source) {
    const doc = readAll(marked, source);
    return { ...doc, notes: copyNotes(doc.notes) };
}

// What a piece stands in, whether the items of that are close or wide.
const around = (box) => (box.chain || '').replace(/[lt]/g, '');
const leafKey = (leaf, strict) => JSON.stringify([
    leaf.kind, strict ? leaf.box.chain : around(leaf.box), leaf.check?.on, leaf.column, leaf.label, leaf.token.depth,
    leaf.text ?? leaf.token.raw.trimEnd(),
]);

// The patch, when at..end can be `text` with only the leaves `old` turned into
// `parts`: { kind, units }, or a leaf that must come out as it was.
function attempt(marked, doc, { at, end, text, old, parts, strict = true, reader }) {
    const patch = reread(marked, doc, at, end, text);
    const before = patch.old.flatMap((chunk) => chunk.leaves);
    const after = patch.chunks.flatMap((chunk) => chunk.leaves);
    const first = old.length ? before.indexOf(old[0])
        : before.findLastIndex((leaf) => leaf.to >= 0 && place(leaf, 'to') <= at) + 1;
    if (first < 0 || after.length !== before.length - old.length + parts.length) return null;
    const same = (a, b) => leafKey(a, strict) === leafKey(b, strict);
    for (let n = 0; n < first; n++) if (!same(before[n], after[n])) return null;
    for (let n = first + parts.length, m = first + old.length; m < before.length; n++, m++) if (!same(before[m], after[n])) return null;
    patch.made = after.slice(first, first + parts.length);
    for (const [n, part] of parts.entries()) {
        const leaf = patch.made[n];
        if (part.chunk) {
            if (!same(part, leaf)) return null;
        } else {
            if (part.kind !== leaf.kind || (part.box && around(part.box) !== around(leaf.box))) return null;
            if (!part.units) continue;
            const read = unitsOf(leaf, reader.decode);
            if (!read || !sameLook(part.units, read.units)) return null;
            if (reader.shows && !reader.shows(leaf, part.units)) return null;
        }
    }
    return patch;
}

const NOTHING = [];

/* ---------- one piece ---------- */

// A slot is the source range one piece is written into: `lead` and `trail` stand
// around its text, `bare` is all there is when it has none.
export function slotOf(leaf, reader) {
    const read = unitsOf(leaf, reader.decode);
    if (!read) return null;
    const { units, lead, trail } = read;
    const at = place(leaf, 'start');
    const end = place(leaf, 'end');
    const was = leaf.chunk.text.slice(leaf.start, leaf.end);
    const { kind } = leaf;
    const slot = { kind, leaf, units, at, end, lead, trail, bare: '', box: leaf.box, keeps: kind === 'cell' || kind === 'item' || (kind === 'head' && !leaf.setext) };
    if (units.length) return leaf.label ? { ...slot, label: true, bare: lead.trimEnd().replace(/\n[\s>]*$/, '') } : slot;
    if (leaf.missing) {
        const gap = '  |'.repeat(leaf.missing - 1) + ' ';
        return { ...slot, lead: leaf.closed ? gap : ' |' + gap, trail: leaf.closed ? ' |' : '' };
    }
    if (kind === 'cell') return { ...slot, bare: was, lead: was[0] || ' ', trail: was.slice(1) || ' ' };
    return { ...slot, bare: was, lead: was || ' ', trail: '', ...(leaf.label ? { label: true } : null) };
}

const brOf = (slot) => (slot.kind === 'cell' ? '<br>' : '\\\n' + slot.box.cont);
export const breakUnit = (slot, marks) => ({ ch: '\n', br: true, src: brOf(slot), marks, fresh: true });

// Units without a break nothing follows: markdown has no such thing.
function closing(units) {
    let end = units.length;
    while (end && (units[end - 1].br || units[end - 1].ch === ' ')) end--;
    const br = units.findIndex((unit, n) => n >= end && unit.br);
    return br === -1 ? units : units.slice(0, br);
}

// Writes a piece as `units`. `typed` are the units of this change.
export function write(marked, doc, slot, units, typed, reader) {
    const { at, end, kind, leaf, lead, trail, bare } = slot;
    const old = leaf ? [leaf] : NOTHING;
    const now = doc.source.slice(at, end);
    const empty = !look(units).length;
    const tryIt = (text, parts) => {
        if (text === now) return { source: doc.source, slot: { ...slot, units }, unchanged: true };
        const change = { at, end, text, old, parts, reader };
        // A paragraph that comes or goes can make the items of a list closer or wider.
        const patch = attempt(marked, doc, change) || (empty || !leaf ? attempt(marked, doc, { ...change, strict: false }) : null);
        if (!patch) return null;
        patch.slot = { ...slot, units, leaf: patch.made[0] || null, end: at + text.length, isNew: slot.isNew || !leaf };
        return patch;
    };
    if (empty) {
        const patch = tryIt(bare, slot.label ? [{ kind }] : slot.keeps && leaf ? [{ kind, units: NOTHING }] : NOTHING);
        if (patch || !slot.keeps || !leaf) return patch;
        // An item that has more than its own text needs something to stand there.
        return tryIt(lead + '&nbsp;' + trail, [{ kind, units: [{ ch: '\u00a0', marks: [] }] }]);
    }
    const body = closing(units);
    const seen = new Set();
    for (const level of TRIES) {
        const meant = level.near ? withOpener(body, typed) : typed;
        const text = lead + emit(body, level, meant) + trail;
        if (seen.has(text)) continue;
        seen.add(text);
        // Spaces in front of a new paragraph can make it a part of the list above.
        const patch = tryIt(text, [{ kind, units, box: leaf ? null : slot.box }]);
        if (patch) {
            settle(units, level, meant);
            return patch;
        }
    }
    return null;
}

// A piece that was a draft is written with the line ends around it until it is left.
// Here it stands alone, like any other.
function alone(slot, reader) {
    const read = slot.isNew && slot.leaf && slotOf(slot.leaf, reader);
    return read ? { ...read, units: slot.units } : slot;
}

// Source offset of the caret at each index of a written slot: behind the unit
// before it, inside that unit's marks.
export function offsetsOf(slot) {
    const { units, at, end, lead } = slot;
    if (!look(units).length) return Array(units.length + 1).fill(Math.min(end, at + lead.length));
    let offset = at + lead.length;
    let open = [];
    const offsets = [offset];
    for (const { marks, src } of units) {
        let keep = 0;
        while (keep < open.length && open[keep] === marks[keep]) keep++;
        for (const mark of open.slice(keep)) offset += mark.close.length;
        for (const mark of marks.slice(keep)) offset += mark.open.length;
        open = marks;
        offset += src.length;
        offsets.push(Math.min(offset, end - slot.trail.length));
    }
    return offsets;
}

export function indexAt(slot, offset) {
    const next = offsetsOf(slot).findIndex((other) => other > offset);
    return next === -1 ? slot.units.length : Math.max(0, next - 1);
}

/* ---------- lines around a piece ---------- */

const lineStart = (source, at) => (at > 0 ? source.lastIndexOf('\n', at - 1) + 1 : 0);
const lineEnd = (source, at) => { const end = source.indexOf('\n', at); return end === -1 ? source.length : end; };
const isBlank = (line) => /^[\s>]*$/.test(line);
const depthOf = (line) => /^[\s>]*/.exec(line)[0].replace(/[^>]/g, '').length;
function blankAfter(source, at) {
    const end = lineEnd(source, at);
    return end === source.length || isBlank(source.slice(end + 1, lineEnd(source, end + 1)));
}
const gapOf = (cont) => '\n' + cont.trimEnd() + '\n';
const tailOf = (source, at, cont) => (blankAfter(source, at) ? '' : '\n' + cont.trimEnd());

const draft = (kind, box, at, lead, trail, index = 0) => ({
    index, slot: { kind, box, at, end: at, lead, trail, bare: '', units: [], leaf: null, keeps: false },
});
function paragraphAfter(source, box, to) {
    const at = lineEnd(source, to);
    return draft('para', box, at, gapOf(box.cont) + box.cont, tailOf(source, at, box.cont));
}

// The lines to take out so that the emptied lines at..end and one of the gaps
// beside them go, and the quote around them when nothing is left in it.
function dropRange(source, at, end) {
    let from = lineStart(source, at);
    let to = lineEnd(source, end);
    for (let depth = depthOf(source.slice(from, lineEnd(source, from))); ; depth--) {
        let up = from;
        let down = to;
        const above = () => source.slice(lineStart(source, up - 1), up - 1);
        const below = () => source.slice(down + 1, lineEnd(source, down + 1));
        while (up > 0 && isBlank(above()) && depthOf(above()) === depth) up = lineStart(source, up - 1);
        while (down < source.length && isBlank(below()) && depthOf(below()) === depth) down = lineEnd(source, down + 1);
        const hasAbove = up > 0 && depthOf(above()) >= depth && !isBlank(above());
        const hasBelow = down < source.length && depthOf(below()) >= depth && !isBlank(below());
        if (!hasAbove && !hasBelow && depth > 0) { from = up; to = down; continue; }
        if (hasBelow) {
            const both = down > to && (up < from || !hasAbove);
            return [from, Math.min((both ? down : to) + 1, source.length)];
        }
        return hasAbove ? [up - 1, to] : [0, source.length];
    }
}

// Takes a piece that was emptied and left out of the source.
export function dropEmpty(marked, doc, slot, reader) {
    const { leaf, box, kind } = slot;
    if (kind === 'cell' || slot.label || look(slot.units).length) return null;
    if (kind === 'item' && leaf && box.token.tokens.some((token) => token.type !== 'space' && token.tokens !== leaf.tokens)) return null;
    const [at, end] = dropRange(doc.source, slot.at, slot.end);
    const old = leaf ? [leaf] : NOTHING;
    const change = { at, end, text: '', old, parts: NOTHING, reader };
    return attempt(marked, doc, change) || attempt(marked, doc, { ...change, strict: false });
}

/* ---------- Enter, Backspace, rows ---------- */

// Tries a change in every spelling: `textAt(level)` is its source.
function attemptAll(marked, doc, textAt, change) {
    for (const strict of [true, false]) {
        const seen = new Set();
        for (const level of TRIES) {
            const text = textAt(level);
            if (seen.has(text)) continue;
            seen.add(text);
            const patch = attempt(marked, doc, { ...change, text, strict });
            if (patch) return patch;
        }
    }
    return null;
}

function bulletAfter({ bullet, list, index }) {
    const number = parseInt(bullet, 10);
    if (Number.isNaN(number)) return bullet;
    const beside = list.items[index + 1] || list.items[index - 1];
    return (beside && parseInt(beside.bullet, 10) === number ? number : number + 1) + bullet.at(-1);
}
const isLoose = (source, { list, index }) => {
    const other = list.items[index + 1] ? index : index - 1;
    const [a, b] = [list.items[other], list.items[other + 1]];
    return a && b ? /\n[ \t]*\n[ \t]*$/.test(a.token.raw) : list.loose;
};

function itemAfter(source, chunk, box) {
    const outer = box.box.cont;
    const lead = (isLoose(source, box) ? gapOf(outer) : '\n') + outer + box.indent + bulletAfter(box) + box.gap + (box.task ? '[ ] ' : '');
    return draft('item', box, lineEnd(source, chunk.start + box.to), lead, '');
}

// Enter with the caret before unit `index`. Gives a patch and the piece to go on
// in, or a draft: a piece on the screen that is written once it has text.
export function split(marked, doc, slot, index, reader) {
    const { source } = doc;
    const { leaf, box, kind } = slot;
    let left = index;
    let right = index;
    while (left && (slot.units[left - 1].br || slot.units[left - 1].ch === ' ')) left--;
    while (right < slot.units.length && (slot.units[right].br || slot.units[right].ch === ' ')) right++;
    const here = slot.units.slice(0, left);
    const rest = slot.units.slice(right);
    const { cont } = box;
    if (kind === 'item' && !look(slot.units).length) return leaveList(marked, doc, slot, reader);
    if (!leaf) return null;
    const { chunk } = leaf;
    if (kind === 'item') {
        const after = itemAfter(source, chunk, box);
        if (!look(rest).length) return after;
        if (!look(here).length) {
            const { bullet, gap, indent, task } = box;
            const sep = after.slot.lead.startsWith('\n' + box.box.cont.trimEnd() + '\n') ? gapOf(box.box.cont) : '\n';
            const next = draft('item', box, chunk.start + box.from, bullet + gap + (task ? '[ ] ' : ''), sep + box.box.cont + indent);
            next.slot.before = true;
            return { ...next, before: true };
        }
        return spread(marked, doc, slot, [here, rest], reader);
    }
    if (!look(rest).length) return paragraphAfter(source, box, chunk.start + leaf.to);
    if (!look(here).length) {
        if (slot.label) return spread(marked, doc, slot, [here, rest], reader, 0);
        // Before the spaces the paragraph is indented by, which are its own.
        const line = lineStart(source, chunk.start + leaf.from) + cont.length;
        const at = source.slice(line, chunk.start + leaf.from).trim() ? chunk.start + leaf.from : Math.min(line, chunk.start + leaf.from);
        return { ...draft('para', box, at, '', gapOf(cont) + cont), before: true };
    }
    return spread(marked, doc, slot, [here, rest], reader);
}

// Writes several pieces where one was: items of its list, or paragraphs.
// `focus` is the piece to go on in; the last comes by default.
function spread(marked, doc, open, pieces, reader, focus = pieces.length - 1) {
    const { source } = doc;
    const slot = alone(open, reader);
    const { leaf, box, kind } = slot;
    const made = focus;
    const parts = pieces.map((units, n) => ({ kind: n && kind !== 'item' ? 'para' : kind, units }));
    const tryWith = (end, leadOf, tail) => {
        const textAt = (level) => pieces.map((units, n) => leadOf(n) + emit(units, level)).join('') + tail;
        const patch = attemptAll(marked, doc, textAt, { at: slot.at, end, old: [leaf], parts, reader });
        return patch && { patch, made, index: 0 };
    };
    const own = (n) => (n === 0 && slot.label && !look(pieces[0]).length ? slot.bare : slot.lead);
    if (kind === 'item') {
        const next = itemAfter(source, leaf.chunk, box).slot.lead;
        const [, before, number, after] = /^([^\d]*)(\d+)(.*)$/s.exec(next) || [];
        const step = number - parseInt(box.bullet, 10);
        const counted = (n) => (number ? before + (Number(number) + (n - 1) * step) + after : next);
        // A longer number moves the text, which can lose the item its nested list.
        const alike = (n) => (n ? next.replace(/\d+(?=[.)])/, parseInt(box.bullet, 10)) : own(n));
        return tryWith(slot.end, (n) => (n ? counted(n) : own(n)), slot.trail) || tryWith(slot.end, alike, slot.trail);
    }
    const to = Math.max(slot.end, leaf.chunk.start + leaf.to);
    const gap = gapOf(box.cont) + box.cont;
    const first = slot.trail + source.slice(slot.end, to) + gap;
    return tryWith(to, (n) => (n > 1 ? gap : n ? first : own(n)), tailOf(source, to, box.cont));
}

// Enter in an empty item: the next item of the list around it, or a paragraph.
function leaveList(marked, doc, slot, reader) {
    const { box, leaf } = slot;
    let patch = null;
    let { source } = doc;
    if (leaf) {
        patch = dropEmpty(marked, doc, slot, reader);
        if (patch) source = patch.source;
    }
    const outer = box.list.box;
    const itemLead = () => (outer.list.loose ? gapOf(outer.box.cont) : '\n') + outer.box.cont + outer.indent + bulletAfter(outer) + outer.gap + (outer.task ? '[ ] ' : '');
    const mapEnd = (end) => {
        const old = leaf.chunk.start + end;
        if (!patch) return old;
        return old <= patch.at ? old : old >= patch.end ? old - (patch.end - patch.at) : patch.at;
    };
    if (outer.type === 'item') {
        let at;
        // Below all of the item it leaves, the lists in that included.
        if (!leaf) at = lineEnd(source, doc.chunks[chunkAt(doc, slot.at)].start + outer.to);
        else {
            const end = leaf.chunk.start + outer.to;
            if (patch && end >= patch.at && end < patch.end) at = patch.at > 0 && source[patch.at - 1] === '\n' ? patch.at - 1 : patch.at;
            else at = lineEnd(source, mapEnd(outer.to));
        }
        return { patch, ...draft('item', outer, at, itemLead(), '') };
    }
    if (leaf) {
        if (!patch) return { patch, ...paragraphAfter(source, outer, mapEnd(box.to)) };
        // Where the item stood: behind the last text above it.
        const at = source.slice(0, patch.at).replace(/[\s>]*$/, '').length;
        if (!at) return { patch, ...draft('para', { type: 'top', cont: '' }, 0, '', source.trim() ? '\n\n' : '') };
        return { patch, ...paragraphAfter(source, outer, at) };
    }
    if (!slot.before) return { patch, ...paragraphAfter(source, outer, slot.at) };
    // The item it stands before stays below it.
    if (!box.index) return { patch, ...draft('para', outer, slot.at, '', gapOf(outer.cont) + outer.cont) };
    return { patch, ...paragraphAfter(source, outer, source.slice(0, lineStart(source, slot.at)).replace(/[\s>]*$/, '').length) };
}

// Backspace at the start: the piece joins the one before it.
export function join(marked, doc, open, reader) {
    const slot = alone(open, reader);
    const { leaf, kind, box } = slot;
    if (!leaf || kind === 'cell' || kind === 'head') return null;
    const { leaves, start } = leaf.chunk;
    const n = leaves.indexOf(leaf);
    let into;
    let between = [];
    if (kind === 'item') {
        const before = box.list.items[box.index - 1];
        const m = leaves.findIndex((other) => other.kind === 'item' && other.box === before);
        if (!before || m === -1) return null;
        into = leaves[m];
        between = leaves.slice(m + 1, n);
    } else {
        const chunks = doc.chunks;
        into = n ? leaves[n - 1] : chunks[chunks.indexOf(leaf.chunk) - 1]?.leaves.at(-1);
        if (!into || (into.kind !== 'para' && into.kind !== 'item') || (into.box !== box && box.type !== 'top') || into.box.type !== box.type) return null;
    }
    const first = slotOf(into, reader);
    if (!first) return null;
    const units = [...first.units, ...slot.units];
    const kept = kind === 'item' ? doc.source.slice(first.end, lineStart(doc.source, start + box.from)).replace(/[\s>]*$/, '') : '';
    const empty = !look(units).length;
    const textAt = (level) => (empty ? first.bare : first.lead + emit(units, level) + first.trail) + kept;
    const patch = attemptAll(marked, doc, textAt, {
        at: first.at, end: slot.end, old: [into, ...between, leaf], parts: [{ kind: into.kind, units }, ...between], reader,
    });
    return patch && { patch, made: 0, index: first.units.length };
}

export function addRow(marked, doc, leaf, reader) {
    const { table, chunk } = leaf;
    const at = chunk.start + table.to;
    const text = '\n' + table.box.cont + '|' + '  |'.repeat(table.columns);
    const parts = Array.from({ length: table.columns }, () => ({ kind: 'cell', units: NOTHING }));
    const patch = attempt(marked, doc, { at, end: at, text, old: NOTHING, parts, reader });
    return patch && { patch, made: 0, index: 0 };
}

// Makes what `split`, `join` and `addRow` found, and gives the piece to go on in.
export function follow(doc, { patch, slot, made, index }, reader) {
    if (patch) applyPatch(doc, patch);
    return { slot: slot || slotOf(patch.made[made], reader), index };
}

// Puts `text` where from..to was: a blank line starts a new paragraph or item, any
// other line end is a break, a space in a cell or a heading. Changes `doc` as it
// goes and gives the slot and index behind the text, or null with `doc` unusable.
export function paste(marked, doc, slot, from, to, text, reader, marks = null) {
    const splits = slot.kind === 'para' || slot.kind === 'item';
    const parts = splits ? text.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '').split(/\n[ \t]*\n\s*/) : [text];
    const typing = { cell: slot.kind === 'cell', brOf: splits ? (outer) => breakUnit(slot, outer) : null };
    const first = replaceUnits(slot.units, from, to, parts[0], { ...typing, marks });
    const patch = write(marked, doc, slot, first.units, first.typed, reader);
    if (!patch) return null;
    const now = { slot: applyPatch(doc, patch).slot, index: first.index };
    if (parts.length === 1) return now;
    const others = parts.slice(1).map((part) => replaceUnits([], 0, 0, part, typing).units);
    const index = others.at(-1).length;
    others.push([...others.pop(), ...first.units.slice(first.index)]);
    const next = spread(marked, doc, now.slot, [first.units.slice(0, first.index), ...others], reader);
    return next && { ...follow(doc, next, reader), index };
}
