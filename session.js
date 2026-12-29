// One document being edited: its source, the piece that is open, the selection
// in it, and one line of undo for the preview, the editor and the task boxes.
// No DOM here.

import { TEXT_KINDS } from './pieces.js';
import {
    addRow, applyPatch, dropEmpty, follow, indexAt, join, offsetsOf, openDoc, paste, reread, slotOf, split, write, breakUnit,
} from './edits.js';
import { linkAt, look, marksAt, newMark, replaceUnits, setLink, toggleMark } from './units.js';

const PAUSE = 1000;
const KEPT = 1000;

// Equal neighbours can hide which side of a mark the browser typed on.
export function difference(was, now, selection = null) {
    if (selection && (was !== now || selection.from !== selection.to)) {
        const { from, to } = selection;
        const after = to + now.length - was.length;
        if (after >= from && now.startsWith(was.slice(0, from)) && now.endsWith(was.slice(to))) {
            return { at: from, end: to, text: now.slice(from, after) };
        }
    }
    const most = Math.min(was.length, now.length);
    let at = 0;
    while (at < most && was.charCodeAt(at) === now.charCodeAt(at)) at++;
    if (at && was.codePointAt(at - 1) > 0xffff) at--;
    let tail = 0;
    while (tail < most - at && was.charCodeAt(was.length - 1 - tail) === now.charCodeAt(now.length - 1 - tail)) tail++;
    if (tail && was.codePointAt(was.length - tail - 1) > 0xffff) tail--;
    return { at, end: was.length - tail, text: now.slice(at, now.length - tail) };
}

class History {
    done = [];
    undone = [];
    running = false;

    // `was` is the text before the change. Typing goes on in the last step until
    // a pause, a caret move or another kind of change.
    push(was, change, time) {
        const { at, end, text, kind, from, to } = change;
        const last = this.done.at(-1);
        const goesOn = kind === 'type' || kind === 'delete';
        const adjacent = from && from.from === from.to && from.from === last?.to?.to;
        if (this.running && adjacent && goesOn && last.kind === kind && time - last.time < PAUSE) this.merge(was, change, time);
        else this.done.push({ at, removed: was.slice(at, end), added: text, kind, from, to, time });
        if (this.done.length > KEPT) this.done.shift();
        this.undone = [];
        this.running = goesOn;
    }

    merge(was, change, time) {
        const last = this.done.at(-1);
        const at = Math.min(last.at, change.at);
        const lastEnd = last.at + last.added.length;
        const end = Math.max(lastEnd, change.end);
        last.removed = was.slice(at, last.at) + last.removed + was.slice(lastEnd, end);
        last.added = was.slice(at, change.at) + change.text + was.slice(change.end, end);
        Object.assign(last, { at, to: change.to, time });
    }
}

export class Session {
    slot = null;
    from = 0;
    to = 0;
    pending = null;     // marks for the next text, set by a key with nothing selected
    history = new History();

    // `onChange({ at, end, text })` hears every change this makes to the text.
    // `reader.decode(entity)` gives the character of an html entity, and
    // `reader.shows(leaf, units)`, when there is a page, whether it draws those.
    constructor({ marked, reader, source, onChange, now = () => Date.now() }) {
        Object.assign(this, { marked, reader, onChange, now, doc: openDoc(marked, source), text: source });
    }

    /* ---------- text that came from elsewhere ---------- */

    // The editor holds `text` now. The pieces follow with `catchUp`.
    note(text, kind, from, to) {
        const change = difference(this.text, text);
        if (change.at === change.end && !change.text) return;
        this.history.push(this.text, { ...change, kind, from, to }, this.now());
        this.text = text;
    }

    // Writes source as such: an opened source, a task box, a shortcut of the editor.
    writeText(at, end, text, kind, from, to) {
        if (this.text.slice(at, end) === text) return;
        this.history.push(this.text, { at, end, text, kind, from, to }, this.now());
        this.text = this.text.slice(0, at) + text + this.text.slice(end);
        this.onChange({ at, end, text });
    }

    // Reads the pieces of what changed since. An open piece stays open.
    catchUp() {
        if (this.doc.source === this.text) return false;
        this.read(this.text);
        return true;
    }

    // Everything remembered of the document goes on to where it stands now.
    read(source) {
        const { at, end, text } = difference(this.doc.source, source);
        applyPatch(this.doc, reread(this.marked, this.doc, at, end, text));
        const { slot } = this;
        if (slot?.leaf) {
            const leaf = this.standing(slot.leaf);
            const read = leaf?.kind === slot.kind && leaf.text === slot.leaf.text ? slotOf(leaf, this.reader) : null;
            const now = read && { ...read, units: slot.units };
            this.slot = now;
            if (!now || !read.units.length) return;
            // Spaces typed at the ends of a piece are no part of it as it is read.
            const [own, inner] = [slot.units, read.units].map((units) => units.map((unit) => unit.ch).join(''));
            for (let n = own.search(/[^ ]/) - inner.search(/[^ ]/); n > 0; n--) {
                if (now.lead.endsWith(' ')) now.lead = now.lead.slice(0, -1);
                else if (source[now.at - 1] === ' ') now.at--;
            }
            for (let n = / *$/.exec(own)[0].length - / *$/.exec(inner)[0].length; n > 0; n--) {
                if (now.trail.startsWith(' ')) now.trail = now.trail.slice(1);
                else if (source[now.end] === ' ') now.end++;
            }
        } else if (slot && slot.at >= end) {
            const moved = text.length - (end - at);
            this.slot = { ...slot, at: slot.at + moved, end: slot.end + moved };
        }
    }

    // The leaf that stands today for one seen earlier, or null when it is gone.
    standing(leaf) {
        while (leaf && 'later' in leaf) leaf = leaf.later;
        return leaf || null;
    }

    /* ---------- finding pieces ---------- */

    leaves() { return this.doc.chunks.flatMap((chunk) => chunk.leaves); }

    // The leaf an offset stands in, or the last one before it.
    leafAt(offset) {
        const { chunks } = this.doc;
        const n = chunks.findLastIndex((chunk) => chunk.start <= offset);
        const inside = (leaf) => (leaf.tokens ? leaf.start : leaf.from) + leaf.chunk.start <= offset;
        return chunks[n].leaves.findLast(inside) || chunks[n].leaves[0]
            || chunks.slice(0, n).findLast((chunk) => chunk.leaves.length)?.leaves.at(-1) || null;
    }

    // The next piece that can be opened, `by` leaves away.
    beside(leaf, by) {
        const leaves = this.leaves();
        for (let n = leaves.indexOf(leaf) + by; leaves[n]; n += by) {
            if (!['label', 'box', 'rule'].includes(leaves[n].kind)) return leaves[n];
        }
        return null;
    }

    cellBeside(leaf, rows) {
        return leaf.chunk.leaves.find((other) => other.table === leaf.table && other.row === leaf.row + rows && other.column === leaf.column) || null;
    }

    /* ---------- the open piece ---------- */

    open(leaf, from = 0, to = from) {
        const slot = TEXT_KINDS.has(leaf.kind) ? slotOf(leaf, this.reader) : null;
        const redid = this.redid;
        this.redid = null;
        this.slot = slot;
        this.select(from, to);
        this.history.running = false;
        this.touched = redid?.emptied && slot && !look(slot.units).length ? redid : null;
        this.redoneEmpty = !!this.touched;
        this.wasEmpty = !slot?.units.length;
        return !!slot;
    }

    selectOffsets(from, to = from) {
        this.select(indexAt(this.slot, from), indexAt(this.slot, to));
    }

    select(from, to = from) {
        const most = this.slot?.units.length || 0;
        from = Math.min(from, most);
        to = Math.min(to, most);
        if (from === this.from && to === this.to) return;
        this.pending = null;
        this.history.running = false;
        this.from = from;
        this.to = to;
    }

    caret() {
        if (!this.slot) return null;
        const offsets = offsetsOf(this.slot);
        return { from: offsets[this.from], to: offsets[this.to] };
    }

    // `run` changes the document and returns the piece and index to go on at.
    // Without a result the document is as it was.
    change(kind, run) {
        // Pieces read from an older text must not be written over a newer one.
        if (this.doc.source !== this.text) return false;
        const before = this.caret();
        const was = this.text;
        const had = this.slot;
        const next = run();
        if (!next) {
            if (this.doc.source !== was) this.read(was);
            return false;
        }
        this.slot = next.slot;
        this.from = this.to = Math.min(next.index, next.slot.units.length);
        this.pending = next.marks || null;
        const { source } = this.doc;
        if (source !== was) {
            const change = difference(was, source);
            const step = { ...change, kind, from: before, to: this.caret() };
            if (kind === 'drop') {
                this.history.merge(was, step, this.now());
            } else {
                const emptied = had && look(had.units).length && this.slot && !look(this.slot.units).length;
                this.history.push(was, step, this.now());
                if (emptied) {
                    this.history.done.at(-1).emptied = {
                        kind: this.slot.kind, box: this.slot.box, label: this.slot.label, at: this.slot.at, end: this.slot.end,
                    };
                }
            }
            this.text = source;
            this.touched = this.history.done.at(-1);
            this.onChange(change);
        }
        return true;
    }

    // `refused` keeps what could not be written.
    put(kind, { units, typed, index, marks }) {
        const done = this.change(kind, () => {
            const patch = write(this.marked, this.doc, this.slot, units, typed, this.reader);
            return patch && { slot: applyPatch(this.doc, patch).slot, index, marks };
        });
        this.refused = done ? null : { units, index };
        return done;
    }

    // `caret` counts the letters before the place to go on at, when that is not behind `text`.
    replace(from, to, text, kind, caret = null) {
        const { slot, pending } = this;
        if (/[\r\n]/.test(text)) {
            const done = this.change('paste', () => paste(this.marked, this.doc, slot, from, to, text, this.reader, pending));
            this.refused = done ? null : replaceUnits(slot.units, from, to, text);
            return done;
        }
        const marks = pending || (from === to ? marksAt(slot.units, from) : null);
        const next = replaceUnits(slot.units, from, to, text, { cell: slot.kind === 'cell', marks });
        if (caret !== null) {
            let index = 0;
            for (let left = caret; left > 0 && index < next.units.length;) left -= next.units[index++].ch.length;
            if (index !== next.index) Object.assign(next, { index, marks: null });
        }
        return this.put(kind, next);
    }

    type(text) { return this.replace(this.from, this.to, text, 'type'); }

    paste(text) { return this.replace(this.from, this.to, text, 'paste'); }

    erase(from = this.from, to = this.to) { return from === to || this.replace(from, to, '', 'delete'); }

    lineBreak() {
        const { slot, from, to } = this;
        if (slot.kind === 'head') return true;
        return this.put('break', { ...replaceUnits(slot.units, from, to, '\n', { brOf: (marks) => breakUnit(slot, marks) }), marks: null });
    }

    mark(type) {
        const { slot, from, to } = this;
        if (from === to) {
            const marks = this.pending || marksAt(slot.units, from);
            if (type !== 'codespan' && marks.some((mark) => mark.type === 'codespan')) return true;
            const rest = marks.filter((mark) => mark.type !== type);
            this.pending = rest.length < marks.length ? rest : [...marks, newMark(type)];
            return true;
        }
        const units = toggleMark(slot.units, from, to, type);
        if (units === slot.units) return true;
        const done = this.put('mark', { units, typed: new Set(), index: to });
        if (done) this.from = from;
        return done;
    }

    get readsBreakFirst() {
        const { leaf } = this.slot;
        return !!(leaf && slotOf(leaf, this.reader)?.units[0]?.br);
    }

    get linkHere() { return this.slot && linkAt(this.slot.units, this.from); }

    link(address) {
        const { slot, from, to } = this;
        const old = this.linkHere;
        if (!old && from === to) return true;
        return this.put('mark', { units: setLink(slot.units, from, to, address, old), typed: new Set(), index: to });
    }

    // Enter. True when done, a draft's side ('before' or 'after') when the piece
    // to go on in is not in the document yet.
    enter() {
        const { slot } = this;
        if (this.from !== this.to && !this.erase()) return false;
        this.history.running = false;
        if (slot.kind === 'cell') {
            const below = this.cellBeside(this.slot.leaf, 1);
            return below ? this.open(below) : this.row();
        }
        const next = split(this.marked, this.doc, this.slot, this.from, this.reader);
        if (!next) return false;
        const back = { slot: this.slot, index: this.from };
        this.change('split', () => follow(this.doc, next, this.reader));
        if (!next.slot) return true;
        this.back = next.patch ? null : back;
        return next.before ? 'before' : 'after';
    }

    // Backspace at the start.
    joinBefore() {
        const next = join(this.marked, this.doc, this.slot, this.reader);
        return !!next && this.change('join', () => follow(this.doc, next, this.reader));
    }

    row() {
        const next = addRow(this.marked, this.doc, this.slot.leaf, this.reader);
        return !!next && this.change('row', () => follow(this.doc, next, this.reader));
    }

    // Closes the piece. One that was emptied goes, in the step that emptied it.
    close() {
        const { slot } = this;
        if (slot && this.touched && (this.redoneEmpty || !this.wasEmpty) && !look(slot.units).length) {
            const patch = dropEmpty(this.marked, this.doc, slot, this.reader);
            if (patch) this.change('drop', () => ({ slot: { ...slot, leaf: null, units: [], at: applyPatch(this.doc, patch).at, end: patch.at, lead: '' }, index: 0 }));
        }
        this.slot = null;
        this.pending = null;
        this.redoneEmpty = false;
        this.redid = null;
        this.history.running = false;
    }

    /* ---------- undo ---------- */

    // Both give the caret to go back to, as source offsets, or null.
    undo() {
        const step = this.history.done.pop();
        return step ? this.rewind(this.history.undone, step, step.added, step.removed, step.from, false) : null;
    }

    redo() {
        const step = this.history.undone.pop();
        return step ? this.rewind(this.history.done, step, step.removed, step.added, step.to, true) : null;
    }

    rewind(other, step, now, then, caret, forward) {
        other.push(step);
        this.history.running = false;
        this.slot = null;
        this.redid = null;
        this.redoneEmpty = false;
        const change = { at: step.at, end: step.at + now.length, text: then };
        this.text = this.text.slice(0, change.at) + then + this.text.slice(change.end);
        this.onChange(change);
        this.catchUp();
        let to = caret || { from: change.at + then.length, to: change.at + then.length };
        if (forward && step.emptied) {
            const leaf = this.leafAt(to.from);
            const slot = leaf && TEXT_KINDS.has(leaf.kind) ? slotOf(leaf, this.reader) : null;
            if (slot && !look(slot.units).length) {
                this.redid = step;
            } else if (!this.history.undone.length) {
                const patch = dropEmpty(this.marked, this.doc, { ...step.emptied, units: [], leaf: null }, this.reader);
                if (patch) {
                    const before = this.text;
                    applyPatch(this.doc, patch);
                    const drop = difference(before, this.doc.source);
                    this.history.merge(before, { ...drop, kind: 'drop', from: to, to: { from: patch.at, to: patch.at } }, this.now());
                    this.text = this.doc.source;
                    this.onChange(drop);
                    const at = to.from;
                    const moved = at >= drop.end ? at - (drop.end - drop.at) : at >= drop.at ? drop.at : at;
                    to = { from: moved, to: moved };
                }
            }
        }
        return to;
    }
}
