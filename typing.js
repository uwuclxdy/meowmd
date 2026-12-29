// The preview on the page: draws the pieces of a Session and lets one of them be
// open. Every key goes through the Session, which writes the source; the screen
// is then drawn from what was written.

import { htmlOf, pieceHtml, TEXT_KINDS } from './pieces.js';
import { placeOf } from './edits.js';
import { Session, difference } from './session.js';
import { emit, look, marksAt } from './units.js';

const CONTAINER = 'li, blockquote, .callout-body';
const BLOCK = 'p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, .callout, .table-wrap, .code-block';
// What a screen reader calls the open piece.
const NAMES = {
    para: 'paragraph', head: 'heading', item: 'list item', cell: 'table cell',
    code: 'code source', html: 'html source', note: 'footnote source', source: 'markdown source',
};
const ELEMENT = { link: 'A', codespan: 'CODE', strong: 'STRONG', em: 'EM', del: 'DEL' };
const lineStart = (text, at) => (at > 0 ? text.lastIndexOf('\n', at - 1) + 1 : 0);

export function initTyping({ marked, input, preview, body, safeHtml, dress, onInput, onText, onUnread, onDrawn, onTyped }) {
    const secret = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    const leafOf = new WeakMap();
    const chunkOf = new WeakMap();
    const entity = document.createElement('textarea');
    let desk = null;
    let shown = [];
    let shownNotes = null;
    let noteNodes = [];
    let host = null;            // the element of the open piece
    let field = null;           // { area, range, hidden }: a source opened in place
    let draft = null;           // the element of a piece not in the source yet
    let word = null;            // { el, take, text, old }: what an input method is still writing
    let pressing = null;        // where the pointer went down
    let touch = false;
    let busy = false;           // focus moves on our own account

    const reader = {
        decode(text) {
            entity.innerHTML = text;
            return entity.value;
        },
        shows: (leaf, units) => bind(units, fragmentOf(leaf), leaf.label),
    };

    /* ---------- drawing ---------- */

    function fragmentOf(leaf) {
        const box = document.createElement('template');
        box.innerHTML = safeHtml(pieceHtml(marked, leaf));
        return box.content;
    }

    function build(chunks) {
        chunks.forEach((chunk) => {
            // Each block is read alone: a stray closing tag in raw html cannot
            // close the wrapper of the block beside it or hide its text.
            const box = document.createElement('div');
            box.innerHTML = safeHtml(chunk.html);
            for (const el of box.querySelectorAll('[data-piece], [data-box]')) {
                const [of, k] = (el.dataset.piece || el.dataset.box).split(':');
                const leaf = of === secret ? chunk.leaves[k] : null;
                const isBox = !!el.dataset.box;
                delete el.dataset.box;
                delete el.dataset.piece;
                if (!leaf) continue;
                leafOf.set(el, leaf);
                if (isBox) {
                    leaf.boxEl = el;
                    el.disabled = false;
                } else {
                    leaf.el = el;
                    el.dataset.piece = leaf.kind;
                }
            }
            dress(box);
            chunk.nodes = [...box.childNodes];
            for (const node of chunk.nodes) chunkOf.set(node, chunk);
        });
    }

    function changed() {
        const now = desk.doc.chunks;
        let a = 0;
        while (a < shown.length && a < now.length && shown[a] === now[a]) a++;
        let z = 0;
        while (z < shown.length - a && z < now.length - a && shown[shown.length - 1 - z] === now[now.length - 1 - z]) z++;
        return { gone: shown.slice(a, shown.length - z), fresh: now.slice(a, now.length - z), rest: now.slice(now.length - z) };
    }
    function synced() {
        shown = desk.doc.chunks;
    }

    // A change can read all of the document again and leave most of it as it
    // was. What looks the same stays the same elements: one the reader is
    // pressing gets its click, and what they opened stays open.
    function keep(gone, fresh) {
        const places = new Map();
        gone.forEach((chunk, n) => {
            if (chunk.html) places.set(chunk.html, [...(places.get(chunk.html) || []), n]);
        });
        const kept = new Set();
        let from = 0;
        for (const chunk of fresh) {
            chunk.html = htmlOf(marked, chunk.tokens, chunk.leaves, secret);
            const n = places.get(chunk.html)?.find((place) => place >= from);
            if (n === undefined || gone[n].leaves.length !== chunk.leaves.length) continue;
            from = n + 1;
            take(chunk, gone[n]);
            kept.add(gone[n]).add(chunk);
        }
        return kept;
    }
    // `now` goes on with the elements of `was`.
    function take(now, was) {
        now.nodes = was.nodes;
        for (const node of now.nodes) chunkOf.set(node, now);
        now.leaves.forEach((leaf, k) => bindLeaf(leaf, was.leaves[k]));
    }

    // Brings the page to the document. Blocks that did not change keep their elements.
    function show() {
        let { unread } = desk.doc;
        if (!unread) {
            try { paint(); } catch (error) {
                console.error(error);
                unread = true;
            }
        }
        if (!unread) return;
        [shown, shownNotes, noteNodes] = [[], null, []];
        onUnread();
    }
    function paint() {
        if (!shown.length) body.replaceChildren();
        const { gone, fresh, rest } = changed();
        const { notes } = desk.doc;
        if (!gone.length && !fresh.length && notes === shownNotes) return synced();
        const kept = keep(gone, fresh);
        const [old, made] = [gone, fresh].map((chunks) => chunks.filter((chunk) => !kept.has(chunk)));
        build(made);
        keepPictures(old, made);
        keepOpen(old, made);
        let next = rest.find((chunk) => chunk.nodes.length)?.nodes[0] || noteNodes[0] || null;
        // Taking out the element with the focus is not leaving it.
        busy = true;
        for (const chunk of [...fresh].reverse()) {
            if (!kept.has(chunk)) for (const node of chunk.nodes) body.insertBefore(node, next);
            next = chunk.nodes[0] || next;
        }
        for (const chunk of old) for (const node of chunk.nodes) node.remove();
        busy = false;
        if (notes !== shownNotes) showNotes(notes);
        synced();
        onDrawn(made.flatMap((chunk) => chunk.nodes).filter((node) => node.nodeType === 1));
    }

    const within = (chunks, selector) => chunks.flatMap((chunk) => chunk.nodes)
        .flatMap((node) => (node.nodeType === 1 ? [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)] : []));

    function keepOpen(gone, fresh) {
        const old = within(gone, 'details');
        const name = (details) => details.querySelector('summary')?.textContent;
        for (const details of within(fresh, 'details')) {
            const n = old.findIndex((other) => name(other) === name(details));
            if (n !== -1) details.open = old.splice(n, 1)[0].open;
        }
    }

    // A picture drawn again is empty until it has loaded, and the page jumps.
    function keepPictures(gone, fresh) {
        const old = within(gone, 'img');
        for (const img of within(fresh, 'img')) {
            const n = old.findIndex((other) => other.src === img.src && other.alt === img.alt && other.title === img.title);
            if (n === -1) continue;
            const [was] = old.splice(n, 1);
            was.removeAttribute('contenteditable');
            img.replaceWith(was);
        }
    }

    function showNotes(notes) {
        for (const node of noteNodes) node.remove();
        const box = document.createElement('div');
        if (notes?.items.length) box.innerHTML = safeHtml(htmlOf(marked, [notes], [], secret));
        dress(box);
        for (const leaf of desk.leaves()) {
            if (leaf.kind !== 'note') continue;
            leaf.el = [...box.querySelectorAll('li')].find((li) => li.id === 'footnote-' + encodeURIComponent(leaf.token.label));
            if (leaf.el) leafOf.set(leaf.el, leaf);
        }
        noteNodes = [...box.childNodes];
        body.append(...noteNodes);
        shownNotes = notes;
    }

    // After a change of text alone: the same elements stand for the new leaves.
    function adopt() {
        const { gone, fresh } = changed();
        const fits = desk.doc.notes === shownNotes && gone.length === fresh.length
            && gone.every((chunk, n) => chunk.leaves.length === fresh[n].leaves.length);
        // An empty paragraph has no leaf. Keep the layout until it is filled
        // or closed, but bind its neighbours to the current source now.
        if (!fits && host && !draft && !look(desk.slot.units).length) {
            const drawn = shown.flatMap((chunk) => chunk.leaves).filter((leaf) => desk.slot.leaf || leaf.el !== host);
            desk.leaves().forEach((leaf, n) => bindLeaf(leaf, drawn[n]));
            return;
        }
        if (!fits) return show();
        gone.forEach((chunk, n) => take(fresh[n], chunk));
        synced();
    }

    function bindLeaf(leaf, { el, boxEl }) {
        Object.assign(leaf, { el, boxEl });
        if (el) leafOf.set(el, leaf);
        if (boxEl) leafOf.set(boxEl, leaf);
    }

    function redraw(chunk) {
        shown = shown.map((other) => (other === chunk ? { ...chunk, html: null } : other));
        show();
    }

    /* ---------- a piece as elements ---------- */

    // Pairs units with the elements that draw them. False when they differ.
    function bind(units, root, label = 0) {
        const drawn = [];
        const go = (node, marks) => {
            for (const child of node.childNodes) {
                if (child.nodeType === 3) for (const ch of child.data) drawn.push({ ch: /[ \t\n\r\f]/.test(ch) ? ' ' : ch, marks });
                else if (child.nodeType !== 1) continue;
                else if (child.tagName === 'BR') drawn.push({ ch: '\n', br: true, marks });
                else if (child.tagName === 'IMG' || (child.tagName === 'SUP' && child.querySelector('[data-footnote-ref]'))) {
                    drawn.push({ ch: '\ufffc', atom: true, el: child, marks });
                } else go(child, [...marks, child]);
            }
        };
        go(root, []);
        drawn.splice(0, label);
        const a = look(units);
        const b = look(drawn);
        if (a.length !== b.length) return false;
        const pairs = new Map();
        for (let n = 0; n < a.length; n++) {
            if (a[n].ch !== b[n].ch || !a[n].br !== !b[n].br || a[n].marks.length !== b[n].marks.length) return false;
            if (a[n].br) continue;
            for (const [d, mark] of a[n].marks.entries()) {
                const el = b[n].marks[d];
                if ((ELEMENT[mark.type] || mark.tag.toUpperCase()) !== el.tagName) return false;
                if (pairs.has(mark) && pairs.get(mark) !== el) return false;
                pairs.set(mark, el);
            }
        }
        // The first drawing is the page's own: its pictures are loaded. The number
        // of a footnote is the last one's.
        for (const [n, unit] of a.entries()) if (unit.atom && (!unit.el || b[n].el.tagName === 'SUP')) unit.el = b[n].el;
        for (const [mark, el] of pairs) mark.el ||= el.cloneNode(false);
        return true;
    }

    function morph(old, now) {
        const nodes = [...now.childNodes];
        nodes.forEach((node, n) => {
            const was = old.childNodes[n];
            if (!was) old.append(node);
            else if (was.nodeType === 3 && node.nodeType === 3) {
                if (was.data !== node.data) was.data = node.data;
            } else if (was.nodeType === 1 && node.nodeType === 1 && was.cloneNode(false).isEqualNode(node.cloneNode(false))) morph(was, node);
            else was.replaceWith(node);
        });
        while (old.childNodes.length > nodes.length) old.lastChild.remove();
    }

    function draw(el, units, open = true) {
        const root = document.createElement('span');
        let marks = [];
        let nodes = [root];
        let held = '';
        let holder = root;
        const flush = () => {
            if (!held) return;
            holder.append(held);
            held = '';
        };
        for (const unit of units) {
            let keep = 0;
            while (keep < marks.length && marks[keep] === unit.marks[keep]) keep++;
            if (keep < marks.length) flush();
            nodes.length = keep + 1;
            for (const mark of unit.marks.slice(keep)) {
                flush();
                const node = mark.el ? mark.el.cloneNode(false) : document.createElement(ELEMENT[mark.type] || mark.tag);
                nodes.at(-1).append(node);
                nodes.push(node);
            }
            marks = unit.marks;
            const parent = nodes.at(-1);
            holder = parent;
            if (unit.br) {
                flush();
                parent.append(document.createElement('br'));
            } else if (unit.atom) {
                flush();
                if (open) unit.el.contentEditable = 'false';
                else unit.el.removeAttribute('contenteditable');
                // A number can come from another drawing: `morph` would take it apart.
                parent.append(unit.el.tagName === 'SUP' ? unit.el.cloneNode(true) : unit.el);
            } else {
                held += unit.ch;
            }
        }
        flush();
        // An empty line has no height of its own.
        if (open && (!units.length || units.at(-1).br)) root.append(document.createElement('br'));
        morph(el, root);
    }

    const leavesOf = (el) => [...el.childNodes].flatMap((node) => (
        node.nodeType === 3 || node.nodeName === 'BR' || node.contentEditable === 'false' ? [node] : leavesOf(node)));

    // A selection can start or end inside the number of a footnote.
    function noteAt(node) {
        const note = node.parentElement?.closest('sup[contenteditable="false"]');
        return note && host.contains(note) ? note : null;
    }

    // How many units stand before a point of the open piece.
    const indexOfPoint = (node, offset) => unitIndex(lengthTo(node, offset));

    function lengthTo(node, offset) {
        const range = document.createRange();
        range.setStart(host, 0);
        const note = noteAt(node);
        try {
            if (!note) range.setEnd(node, offset);
            else if (offset) range.setEndAfter(note);
            else range.setEndBefore(note);
        } catch { return 0; }
        let length = 0;
        for (const leaf of leavesOf(range.cloneContents())) length += leaf.nodeType === 3 ? leaf.data.length : 1;
        return length;
    }

    function unitIndex(length) {
        let index = 0;
        const { units } = desk.slot;
        while (index < units.length && length > 0) length -= units[index++].ch.length;
        return index;
    }

    function textOffset(index) {
        return desk.slot.units.slice(0, index).reduce((n, unit) => n + unit.ch.length, 0);
    }

    function pointOf(index) {
        const { units } = desk.slot;
        let length = textOffset(index);
        const nodes = leavesOf(host);
        if (!length) return nodes[0]?.nodeType === 3 ? [nodes[0], 0] : [host, 0];
        for (const node of nodes) {
            const size = node.nodeType === 3 ? node.data.length : 1;
            if (length > size) { length -= size; continue; }
            const marks = units[index - 1].marks;
            const out = marks.length - marksAt(units, index).length;
            if (node.nodeType === 3 && (length < size || !out)) return [node, length];
            let edge = node;
            for (let n = 0; n < out; n++) edge = edge.parentNode;
            return [edge.parentNode, [...edge.parentNode.childNodes].indexOf(edge) + 1];
        }
        return [host, host.childNodes.length];
    }

    function readSelection() {
        const selection = getSelection();
        if (!host || !selection.rangeCount || !host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) return false;
        const a = indexOfPoint(selection.anchorNode, selection.anchorOffset);
        const b = selection.isCollapsed ? a : indexOfPoint(selection.focusNode, selection.focusOffset);
        desk.select(Math.min(a, b), Math.max(a, b));
        return true;
    }

    function placeSelection() {
        const a = pointOf(desk.from);
        const b = desk.from === desk.to ? a : pointOf(desk.to);
        getSelection().setBaseAndExtent(...a, ...b);
        reveal();
    }

    function caretBox() {
        const selection = getSelection();
        const range = selection.rangeCount ? selection.getRangeAt(0) : null;
        return range?.getClientRects()[0] || (field?.area || host)?.getBoundingClientRect() || null;
    }

    function reveal() {
        const box = field ? field.area.getBoundingClientRect() : caretBox();
        if (!box) return;
        const view = preview.getBoundingClientRect();
        const screen = window.visualViewport;
        // The keyboard of a phone covers the page without making it smaller.
        const covered = screen ? Math.max(0, innerHeight - screen.height - screen.offsetTop) : 0;
        preview.style.setProperty('--covered', covered > 80 ? covered + 'px' : '0px');
        const bottom = Math.min(view.bottom, innerHeight - covered) - 12;
        if (box.bottom > bottom) preview.scrollTop += Math.min(box.bottom - bottom, box.top - view.top - 12);
        else if (box.top < view.top + 12) preview.scrollTop -= view.top + 12 - box.top;
    }

    /* ---------- an unfinished word ---------- */

    // Until an input method is done, its field is the browser's and the Session
    // knows nothing of the word. Every end of it comes through `finish`: the
    // browser's own, `settle`, and a plain letter or the field left behind, because
    // a field that somebody else rewrites drops its composition without an event.
    function compose(el, take) {
        if (word) finish();
        word = { el, take };
    }
    function finish() {
        noteStanding();
        const ended = word;
        word = null;
        ended.take(ended);
    }
    // A phone's keyboard also takes up a word that stands there, by a tap on it or
    // to correct it: an update that brings no `input` only says which. `old` is that
    // word, and null when it cannot be told what the letters typed so far belong to.
    // Blink selects what it is about to write over (`SelectComposition`) and says so before
    // it writes: then the selection is that word, nothing has moved, and `at` is its place.
    function noteStanding() {
        if (!word.isAhead) return;
        word.old = word.hasInput ? null : word.text;
        const selection = getSelection();
        const range = host && !selection.isCollapsed && selection.getRangeAt(0);
        word.at = range ? lengthTo(range.startContainer, range.startOffset) : -1;
    }
    // Not from the end, which is empty for a field that has just been hidden.
    document.addEventListener('compositionupdate', (e) => {
        if (e.target !== word?.el) return;
        noteStanding();
        word.isAhead = true;
        word.text = e.data;
    }, true);
    document.addEventListener('input', (e) => {
        if (e.target !== word?.el) return;
        if (/Composition/.test(e.inputType)) word.isAhead = false;
        else word.old = null;
        word.hasInput = true;
    }, true);
    // Takes the word as it stands, before the page itself reads or writes its field.
    function settle() {
        if (!word) return;
        const { el } = word;
        finish();
        // The browser goes on with its own composition until the field is left.
        leave(el);
    }
    function leave(el) {
        if (document.activeElement !== el) return;
        // The browser shows a word where it ends it, which would move other text
        // away from under a press.
        const places = [];
        for (let box = el; box; box = box.parentElement) places.push([box, box.scrollLeft, box.scrollTop]);
        busy = true;
        el.blur();
        el.focus({ preventScroll: true });
        busy = false;
        for (const [box, left, top] of places) {
            if (box.scrollLeft !== left) box.scrollLeft = left;
            if (box.scrollTop !== top) box.scrollTop = top;
        }
    }
    // Whether the browser is still at it: then leaving the field ends the word, and it says so.
    function unfinished() {
        const { el } = word;
        let said = false;
        const hear = (e) => {
            said = true;
            e.stopPropagation();
        };
        el.addEventListener('compositionend', hear);
        leave(el);
        el.removeEventListener('compositionend', hear);
        return said;
    }
    // Drawn again in the middle of a press, the pressed element would get no click.
    function ended(e) {
        if (e.target !== word?.el || (busy && e.type === 'focusout')) return;
        if (pressing) word.over = true;
        else finish();
    }
    document.addEventListener('compositionend', ended);
    document.addEventListener('focusout', ended, true);

    /* ---------- open and close ---------- */

    function mount(el) {
        host = el;
        // From here on its block is no longer what its html says, see `keep`.
        let top = el;
        while (top.parentNode && top.parentNode !== body) top = top.parentNode;
        const chunk = chunkOf.get(top);
        if (chunk) chunk.html = null;
        el.contentEditable = 'true';
        el.spellcheck = false;
        el.classList.add('piece-open');
        el.setAttribute('role', 'textbox');
        el.setAttribute('aria-label', NAMES[desk.slot.kind]);
        busy = true;
        el.focus({ preventScroll: true });
        busy = false;
    }

    function unmount() {
        const el = host;
        if (!el) return;
        host = null;
        hideLink();
        for (const key of ['contenteditable', 'spellcheck', 'role', 'aria-label', 'tabindex']) el.removeAttribute(key);
        el.classList.remove('piece-open');
        const units = [...desk.slot.units];
        while (units.length && (units.at(-1).br || units.at(-1).ch === ' ')) units.pop();
        // The line before a break can have been emptied, and markdown has no such break.
        if (units[0]?.br && !desk.readsBreakFirst) while (units[0]?.br) units.shift();
        draw(el, units, false);
        if (!host && !field) preview.style.setProperty('--covered', '0px');
    }

    // Draws the open piece where the Session says it is now.
    function drawOpen() {
        const el = desk.slot.leaf?.el || draft || host;
        if (el !== host) {
            if (host) unmount();
            mount(el);
        }
        if (draft && desk.slot.leaf?.el && draft !== host) dropDraft();
        draw(host, desk.slot.units);
        placeSelection();
    }

    function dropDraft() {
        (draft?.closest('[data-draft]') || draft)?.remove();
        draft = null;
    }

    function close() {
        settle();
        if (field) closeSource();
        if (!host) return;
        const { slot } = desk;
        const empty = !look(slot.units).length;
        unmount();
        desk.close();
        dropDraft();
        if (!empty && slot.leaf) return;
        if (stands(slot.leaf) && slot.kind !== 'cell') redraw(slot.leaf.chunk);
        else show();
        onTyped('all');
    }

    const stands = (leaf) => !!leaf && desk.doc.chunks.includes(leaf.chunk);
    // The leaf that stands today for `leaf`, seen earlier, or where it stood.
    const current = (leaf) => desk.standing(leaf) || desk.leafAt(placeOf(leaf));

    // `where`: a point { x, y }, indexes { from, to }, source offsets { offset, end },
    // or 'start', 'end' or 'all'.
    function openLeaf(leaf, where) {
        resume = null;
        const top = (leaf.el || leaf.chunk.nodes?.find((node) => node.nodeType === 1))?.getBoundingClientRect().top;
        // Closing a piece above the click can move the target out from under it.
        if (where.x !== undefined && !TEXT_KINDS.has(leaf.kind) && stands(leaf)) {
            where = { inside: pointOffset(withLine(rangeOf(leaf)), where) };
        }
        if (where.x !== undefined && TEXT_KINDS.has(leaf.kind)) where = { ...where, text: textAt(leaf.el, where) };
        close();
        if (desk.catchUp()) show();
        leaf = current(leaf);
        if (!leaf) return;
        // What closed above can have moved the piece away from under the press.
        const box = where.y !== undefined && leaf.el?.getBoundingClientRect();
        if (box) {
            preview.scrollTop += box.top - top;
            where = { ...where, y: where.y + leaf.el.getBoundingClientRect().top - top };
        }
        const ready = TEXT_KINDS.has(leaf.kind) && leaf.el && desk.open(leaf) && bind(desk.slot.units, leaf.el);
        if (!ready) {
            desk.slot = null;
            openSource(withLine(rangeOf(leaf)), where);
        } else {
            mount(leaf.el);
            // A caret can stand behind spaces that are no part of the piece as it is read.
            const { slot } = desk;
            for (let at = slot.end - slot.trail.length; slot.units.length && at < where.offset && desk.text[at] === ' '; at++) {
                slot.units.push({ ch: ' ', src: ' ', marks: marksAt(slot.units, slot.units.length) });
                if (slot.trail) slot.trail = slot.trail.slice(1);
                else slot.end++;
            }
            draw(host, slot.units);
        }
        const el = host || field.area;
        if (top !== undefined) preview.scrollTop += el.getBoundingClientRect().top - top;
        if (!ready) return reveal();
        const all = desk.slot.units.length;
        if (where === 'all') desk.select(0, all);
        else if (where === 'end') desk.select(all);
        else if (where.offset !== undefined) desk.selectOffsets(where.offset, where.end);
        else if (where.from !== undefined) desk.select(where.from, where.to);
        else if (where.text) desk.select(indexBehind(where.text));
        else if (where.x !== undefined) selectPoint(where);
        placeSelection();
        showLink();
    }

    // What stands before a place in a piece as it is drawn now, because it can move
    // before the caret is set. Spaces are left out of the count: the page folds
    // them in other places than the units do.
    function textAt(el, { x, y }) {
        const point = document.caretPositionFromPoint?.(x, y);
        return point && el?.contains(point.offsetNode) ? textTo(el, point.offsetNode, point.offset) : null;
    }
    function textTo(el, node, offset) {
        const range = document.createRange();
        range.setStart(el, 0);
        range.setEnd(node, offset);
        const note = node.parentElement?.closest('sup:has([data-footnote-ref])');
        if (note && offset) range.setEndAfter(note);
        else if (note) range.setEndBefore(note);
        const part = range.cloneContents();
        for (const atom of part.querySelectorAll('br, img, sup:has([data-footnote-ref])')) atom.replaceWith('\ufffc');
        // Without the place a word was given to begin in.
        const text = word ? part.textContent.replace('\u200b', '') : part.textContent;
        return { length: text.replace(/[ \t\r\n\f]/g, '').length, isSpace: /[ \t\r\n\f]$/.test(text) };
    }
    function indexBehind({ length, isSpace }) {
        const { units } = desk.slot;
        let index = 0;
        while (index < units.length && length > 0) {
            const { ch } = units[index++];
            if (ch !== ' ') length -= ch.length;
        }
        return isSpace && units[index]?.ch === ' ' ? index + 1 : index;
    }

    function selectPoint({ x, y }) {
        const point = document.caretPositionFromPoint?.(x, y);
        const box = host.getBoundingClientRect();
        if (point && host.contains(point.offsetNode)) desk.select(indexOfPoint(point.offsetNode, point.offset));
        else desk.select(x < box.left || y < box.top ? 0 : desk.slot.units.length);
    }

    function openAt(caret) {
        const leaf = desk.leafAt(caret.from);
        // A closed `<details>` can hold it, and what is not on the screen takes no letters.
        if (leaf && (!leaf.el || leaf.el.checkVisibility())) openLeaf(leaf, { offset: caret.from, end: caret.to, onLine: caret.onLine });
    }

    /* ---------- source in place ---------- */

    // The lines of a leaf without what its containers put in front of them, or
    // its whole block when those lines cannot be put back exactly.
    function rangeOf(leaf) {
        const { chunk } = leaf;
        const { source } = desk.doc;
        const base = { leaf, name: NAMES[leaf.kind] || NAMES.source };
        if (leaf.kind === 'cell' && leaf.map && leaf.el) {
            const [at, end] = [chunk.start + leaf.start, chunk.start + leaf.end];
            return { ...base, name: NAMES.source, at, end, text: source.slice(at, end), pack: (text) => text.replace(/\s*\n\s*/g, ' '), hidden: [leaf.el], after: leaf.el };
        }
        const { cont } = leaf.box;
        const pack = (text) => text.split('\n').map((line, n) => (n && (line || cont.trim()) ? (cont + line).replace(line ? '' : /\s+$/, '') : line)).join('\n');
        let [at, end] = [chunk.start + leaf.from, chunk.start + leaf.to];
        let text = source.slice(at, end).split('\n').map((line, n) => (n && line.startsWith(cont) ? line.slice(cont.length) : n && !line.replace(/[\s>]/g, '') ? '' : line)).join('\n');
        let keep = pack;
        if (leaf.kind === 'code' && leaf.token.codeBlockStyle === 'indented') {
            // The four spaces of an indented block stay in the source, on the
            // first line too, and every line typed gets them back.
            const from = lineStart(chunk.text, leaf.from);
            const lead = chunk.text.startsWith(cont, from) ? cont.length : 0;
            at = chunk.start + from + lead;
            text = source.slice(at, end).split('\n').map((line, n) => (n && line.startsWith(cont) ? line.slice(cont.length) : n && !line.replace(/[\s>]/g, '') ? '' : line)).join('\n');
            keep = (now) => now.split('\n').map((line, n) => {
                if (!line.replace(/[\s>]/g, '')) return n && (line || cont.trim()) ? (cont + line).replace(/\s+$/, '') : line;
                const indented = /^[ \t]{4}/.test(line) || line.startsWith('\t');
                return (n ? cont : '') + (indented ? '' : '    ') + line;
            }).join('\n');
        }
        if (leaf.from >= 0 && leaf.el && leaf.kind !== 'html' && keep(text) === source.slice(at, end)) {
            const inside = leaf.kind === 'note';
            const hidden = inside ? [...leaf.el.childNodes] : [leaf.el];
            return { ...base, at, end, text, pack: keep, hidden, after: inside ? leaf.el.lastChild : leaf.el };
        }
        const whole = chunk.text.replace(/\s+$/, '');
        return {
            ...base, name: NAMES[leaf.kind === 'html' ? 'html' : 'source'], at: chunk.start, end: chunk.start + whole.length,
            text: whole, pack: (now) => now, hidden: chunk.nodes, chunk, after: chunk.nodes.at(-1),
        };
    }

    // A fenced block with nothing between its fences has no line to type on. The
    // field shows one, at `line`, and the document gets it with the first letter:
    // `bare` is the text without it.
    function withLine(range) {
        const { leaf, text, chunk } = range;
        if (leaf.kind !== 'code' || leaf.from < 0 || leaf.token.codeBlockStyle === 'indented' || leaf.token.text) return range;
        const last = chunk ? leaf.to : text.length;
        const found = text.indexOf('\n', chunk ? leaf.from : 0);
        const end = found === -1 || found > last ? last : found;
        if (end < last && !text.slice(end + 1, last).split('\n', 1)[0].replace(/[\s>]/g, '')) return range;
        const added = '\n' + (chunk ? leaf.box.cont : '');
        return { ...range, text: text.slice(0, end) + added + text.slice(end), bare: text, line: end + added.length };
    }

    // The place in the document of a caret in a field. What stands before a line in
    // the source depends on the whole line, not on the part before the caret.
    function placeIn(range, text, caret) {
        const above = range.pack(text.slice(0, lineStart(text, caret))).length;
        const end = (text + '\n').indexOf('\n', caret);
        return range.at + Math.max(above, range.pack(text.slice(0, end)).length - (end - caret));
    }
    function caretAt(range, text, offset) {
        let [low, high] = [0, text.length];
        while (low < high) {
            const middle = (low + high) >> 1;
            if (placeIn(range, text, middle) < offset) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    // Offset in a source field where a point of the drawn piece was clicked.
    function pointOffset(range, { x, y }) {
        const { leaf, text, chunk, hidden } = range;
        let fallback = 0;
        if (leaf.tokens) {
            fallback = caretAt(range, text, leaf.chunk.start + Math.max(leaf.start, leaf.from));
            if (leaf.label) fallback += leaf.label + /^[ \t]*(?:\n[ \t>]*)?/.exec(text.slice(fallback + leaf.label))[0].length;
        }
        if (leaf.kind === 'note') {
            const marker = `[^${leaf.token.label}]:`;
            const at = text.indexOf(marker);
            if (at < 0) return text.length;
            fallback = at + marker.length;
            while (text[fallback] === ' ' || text[fallback] === '\t') fallback++;
        }
        const point = x === undefined ? null : document.caretPositionFromPoint?.(x, y);
        if (leaf.kind === 'code') {
            const pre = leaf.el?.querySelector('pre');
            let prefix = '';
            if (point && pre?.contains(point.offsetNode)) {
                const span = document.createRange();
                span.setStart(pre, 0);
                span.setEnd(point.offsetNode, point.offset);
                prefix = span.toString();
            }
            const line = prefix.split('\n').length - 1;
            const col = prefix.length - prefix.lastIndexOf('\n') - 1;
            const drawn = (pre?.textContent ?? leaf.token.text).split('\n')[line] || '';
            // Fences and container prefixes are in the field, not in the pre.
            let at = chunk ? lineStart(text, leaf.from) : 0;
            const skip = line + (leaf.token.codeBlockStyle === 'indented' ? 0 : 1);
            for (let i = 0; i < skip; i++) {
                const end = text.indexOf('\n', at);
                if (end === -1) return text.length;
                at = end + 1;
            }
            const target = text.slice(at).split('\n', 1)[0];
            const indent = target.endsWith(drawn) ? target.length - drawn.length : /^[ \t]*/.exec(target)[0].length;
            return at + Math.min(target.length, indent + col);
        }
        // Match text runs in reading order. A footnote continuation loses its
        // indentation, and an entity can occupy two UTF-16 positions in the DOM.
        const offsets = [];
        const ends = [];
        let visible = '';
        const tokens = /<!--[^]*?-->|<\/?[a-zA-Z][\w:-]*(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>|&(?:#\d{1,7}|#[Xx][a-fA-F0-9]{1,6}|\w{1,32});|[^]/g;
        if (leaf.kind === 'html') {
            tokens.lastIndex = Math.max(0, leaf.from);
            for (let part; (part = tokens.exec(text));) {
                if (part[0].startsWith('<') && part[0].length > 1) {
                    fallback = tokens.lastIndex;
                    break;
                }
            }
        }
        if (!point) return fallback;
        // A whole block is read from its first word on, wherever the piece is in it.
        tokens.lastIndex = chunk && leaf.tokens ? 0 : fallback;
        for (let part; (part = tokens.exec(text));) {
            const raw = part[0];
            if (raw.length > 1 && raw[0] === '<') continue;
            const seen = raw.length > 1 ? reader.decode(raw) : raw;
            for (let i = 0; i < seen.length; i++) {
                visible += seen[i];
                offsets.push(seen === raw ? part.index + i : part.index);
                ends.push(seen === raw ? part.index + i + 1 : tokens.lastIndex);
            }
        }
        let cursor = 0;
        const isStray = !hidden.some((node) => node.contains(point.offsetNode));
        for (const root of isStray ? leaf.chunk.nodes : hidden) {
            const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
            for (let node = root; node; node = walker.nextNode()) {
                if (node.nodeType !== Node.TEXT_NODE) continue;
                let end = fallback;
                for (const word of node.data.matchAll(/\S+/g)) {
                    const at = visible.indexOf(word[0], cursor);
                    if (at < 0) continue;
                    cursor = at + word[0].length;
                    end = ends[cursor - 1];
                    if (node !== point.offsetNode) continue;
                    const inside = point.offset - word.index;
                    if (inside < word[0].length) return offsets[at + Math.max(0, inside)];
                    if (inside === word[0].length) return end;
                }
                if (node === point.offsetNode) return end;
            }
        }
        return fallback;
    }

    function openSource(range, where, text = range.text) {
        const area = document.createElement('textarea');
        area.className = 'piece-source';
        area.spellcheck = false;
        area.setAttribute('aria-label', range.name);
        area.value = text;
        const clicked = where === 'start' || where === 'all' || where.x !== undefined ? pointOffset(range, where) : null;
        if (range.after) range.after.after(area);
        else {
            const later = desk.doc.chunks.slice(desk.doc.chunks.indexOf(range.chunk) + 1).find((chunk) => chunk.nodes.length);
            body.insertBefore(area, later?.nodes[0] || noteNodes[0] || null);
        }
        const hidden = [];
        const wrapped = [];
        for (const node of range.hidden) {
            if (node.nodeType === 1) hidden.push(node);
            else if (node.nodeType === 3 && node.data.trim()) {
                const span = document.createElement('span');
                node.before(span);
                span.append(node);
                hidden.push(span);
                wrapped.push({ span, node });
            }
        }
        for (const node of hidden) node.classList.add('piece-away');
        field = { area, range, hidden, wrapped };
        const size = () => {
            area.style.height = 'auto';
            area.style.height = area.scrollHeight + area.offsetHeight - area.clientHeight + 'px';
        };
        const offsets = () => {
            const { value, selectionStart, selectionEnd } = area;
            const bare = value === range.text && range.bare !== undefined;
            // The added line is no place in the document yet.
            const most = bare ? range.at + range.pack(range.bare).length : Infinity;
            const at = (n) => Math.min(most, placeIn(range, value, n));
            const onLine = bare && selectionStart === range.line && selectionEnd === range.line;
            return { from: at(selectionStart), to: at(selectionEnd), onLine };
        };
        desk.history.running = false;
        area.addEventListener('input', size);
        trackInput(area, offsets, (kind, before, after) => {
            const packed = range.pack(area.value === range.text ? range.bare ?? range.text : area.value);
            desk.writeText(range.at, range.end, packed, kind, before, after);
            range.end = range.at + packed.length;
        });
        size();
        busy = true;
        area.focus({ preventScroll: true });
        busy = false;
        const { leaf } = range;
        // In a whole block, the end of the piece and not of the block.
        const last = range.chunk && leaf.tokens && leaf.end >= 0 ? caretAt(range, text, leaf.chunk.start + leaf.end) : text.length;
        let caret = clicked !== null ? clicked : where === 'end' ? last : where.inside || 0;
        if (where.offset !== undefined) caret = where.onLine && range.line !== undefined ? range.line : caretAt(range, area.value, where.offset);
        area.setSelectionRange(caret, caret);
        if (text !== range.text) {
            const packed = range.pack(text);
            desk.writeText(range.at, range.end, packed, 'step', range.before, offsets());
            range.end = range.at + packed.length;
        }
    }

    function closeSource() {
        const { area, hidden, wrapped } = field;
        field = null;
        for (const node of hidden) node.classList.remove('piece-away');
        for (const { span, node } of wrapped) {
            span.before(node);
            span.remove();
        }
        area.remove();
        dropDraft();
        if (!host && !field) preview.style.setProperty('--covered', '0px');
        if (desk.catchUp()) show();
    }

    /* ---------- changes ---------- */

    // Runs a change of the open piece. What cannot be written so that it shows
    // the same opens as source, with the text as it was meant.
    function change(run) {
        const { slot } = desk;
        desk.refused = null;
        // A bare bullet would leave the visible checkbox without a task marker.
        if (slot.leaf?.check) slot.bare = slot.lead;
        if (!run()) return refuse(slot);
        if (draft && desk.slot.leaf) show();
        else adopt();
        drawOpen();
        onTyped(desk.slot.kind);
    }

    // Opens the source of the piece with the text as it was meant, when there is
    // no way to write it that shows the same.
    function refuse(slot) {
        if (!desk.refused) return placeSelection();
        const { units, index } = desk.refused;
        // The caret goes along as a character no document can hold.
        const at = { ch: '\0', src: '\0', marks: units[index - 1]?.marks || [] };
        const text = slot.lead + emit([...units.slice(0, index), at, ...units.slice(index)], { escape: 'fresh' }) + slot.trail;
        desk.slot = slot;
        const before = desk.caret();
        unmount();
        desk.slot = null;
        show();
        const leaf = slot.leaf ? current(slot.leaf) : desk.leafAt(slot.at);
        const el = draft || leaf?.el;
        openSource({
            leaf, name: NAMES.source, at: slot.at, end: slot.end, before,
            text: desk.doc.source.slice(slot.at, slot.end),
            pack: (now) => (slot.kind === 'cell' ? now.replace(/\s*\n\s*/g, ' ') : now), hidden: [el], after: el,
        }, { inside: text.indexOf('\0') }, text.replace('\0', ''));
        reveal();
    }

    // Runs a change after which another piece is open.
    function restructure(run) {
        const { slot } = desk;
        const base = slot.leaf || desk.leafAt(slot.at);
        const wasDraft = draft && { el: draft, box: slot.box };
        desk.refused = null;
        const side = run();
        if (side === false) return refuse(slot);
        const next = desk.slot;
        desk.slot = slot;
        unmount();
        desk.slot = next;
        show();
        if (!next.leaf) {
            const near = desk.leafAt(Math.max(0, next.at - 1));
            const from = [wasDraft, base, near].find((one) => one?.el?.isConnected);
            // At the start of the document the nearest piece stands behind it.
            placeDraft(from && from === near && near !== base && placeOf(near) >= next.at ? 'before' : side, from);
        }
        if (wasDraft) (wasDraft.el.closest('[data-draft]') || wasDraft.el).remove();
        if (next.leaf) draft = null;
        if (next.leaf && !(next.leaf.el && bind(next.units, next.leaf.el))) return openLeaf(next.leaf, 'start');
        drawOpen();
        onTyped('all');
    }

    // An element for a piece that is not in the source yet, where it will stand:
    // beside `from`, or beside the container that many levels around it.
    function placeDraft(side, from) {
        const { slot } = desk;
        const depth = (box) => (box && box.type !== 'top' ? depth(box.box) + 1 : 0);
        const isItem = slot.kind === 'item';
        const block = document.createElement(isItem ? 'li' : 'p');
        draft = document.createElement('span');
        block.dataset.draft = '';
        if (isItem && slot.box.task) block.append(Object.assign(document.createElement('input'), { type: 'checkbox', disabled: true }), ' ');
        block.append(draft);
        let up = depth(from?.box) - depth(slot.box);
        let node = from?.el;
        let inner = null;
        while (node && node.parentElement !== body) {
            const isInside = node.parentElement.matches(CONTAINER);
            if (isItem ? node.matches('li') && up-- <= 0 : isInside && up-- <= 0) break;
            // Raw html can stand around it, like `<details>`.
            if (!isItem && !isInside && up <= 0 && node.matches(BLOCK)) break;
            inner = node;
            node = node.parentElement;
        }
        // Out of the middle of a list: between its items.
        if (!isItem && side === 'after' && inner?.matches('li') && inner.nextElementSibling && node.contains(inner)) node = inner;
        if (!node) body.insertBefore(block, noteNodes[0] || null);
        else if (side === 'before') node.before(block);
        else node.after(block);
    }

    const kindOf = (type = '') => (type.startsWith('delete') ? 'delete' : /^insert(?:Text|CompositionText|ReplacementText)$/.test(type) ? 'type' : 'step');

    const shownText = () => leavesOf(host).map((node) => (node.nodeType === 3 ? node.data : node.nodeName === 'BR' ? '\n' : '\ufffc')).join('');

    // What the browser itself put into the piece (an input method, autocorrect).
    function takeTyped(event) {
        const { units } = desk.slot;
        const text = shownText();
        const was = units.map((unit) => unit.ch).join('');
        const now = was.endsWith('\n') || !text.endsWith('\n') ? text : text.slice(0, -1);
        const selection = event ? null : { from: textOffset(desk.from), to: textOffset(desk.to) };
        const { at, end, text: typed } = difference(was, now, selection);
        if (at === end && !typed) return;
        // Beside a picture spaces fold, and Chrome types over or deletes a folded one.
        const removed = was.slice(at, end);
        const pictures = host.querySelector('img');
        const isSelected = desk.from !== desk.to && end <= textOffset(desk.to);
        const folded = pictures && !isSelected && removed.endsWith(' ') && (removed.length > 1 || typed.trim());
        const over = folded ? end - 1 : end;
        let from = unitIndex(at);
        if (pictures && event?.inputType === 'deleteContentBackward' && desk.from === desk.to
            && removed.startsWith(' ') && units[from - 1]?.atom && from < desk.from - 1) from++;
        change(() => desk.replace(from, unitIndex(over), typed.replace(/\u00a0/g, ' '), typed ? 'type' : 'delete'));
    }

    // What an input method made of the word `old` that stood at `place`. The browser can
    // fold or drop the spaces around it, so only the word is taken from the page.
    function takeStanding(old, place, text) {
        const plain = (string) => string.replace(/\u00a0/g, ' ');
        const bare = (string) => string.replace(/\s/g, '');
        const [was, now, typed] = [desk.slot.units.map((unit) => unit.ch).join(''), shownText(), text].map(plain);
        const start = textOffset(desk.from);
        const made = was.slice(0, place) + typed + was.slice(place + old.length);
        // When more than the word has changed, the page tells what.
        if (place < 0 || !was.startsWith(plain(old), place) || bare(made) !== bare(now)) return takeTyped();
        // The space a picked suggestion ends in is a change of its own: with it the
        // marks between the two would be typed over.
        const space = /\s$/.test(typed) && !/\s$/.test(old);
        const next = space ? typed.slice(0, -1) : typed;
        const inside = start - place;
        const { at, end, text: letters } = difference(old, next, inside >= 0 && inside <= old.length ? { from: inside, to: inside } : null);
        // The caret can stand inside the word, or behind letters it had before.
        const { focusNode, focusOffset } = getSelection();
        const shown = place && !now.startsWith(typed, place) ? place - 1 : place;
        const caret = host.contains(focusNode) ? lengthTo(focusNode, focusOffset) - shown : -1;
        const goOn = place + (caret >= 0 && caret < next.length ? caret : next.length);
        // As the browser draws it: new letters look like the first of those they replace.
        if (at !== end) desk.pending = desk.slot.units[unitIndex(place + at)].marks;
        else if (place + at !== start) desk.pending = null;
        if (at !== end || letters) change(() => desk.replace(unitIndex(place + at), unitIndex(place + end), letters, letters || space ? 'type' : 'delete', goOn));
        if (!host) return;
        desk.select(unitIndex(goOn));
        if (space) change(() => desk.type(' '));
        else drawOpen();
    }

    /* ---------- keys ---------- */

    function backAtStart() {
        if (draft && !desk.slot.leaf) return leaveDraft();
        restructure(() => desk.joinBefore());
    }
    function leaveDraft() {
        const { back, slot } = desk;
        close();
        const leaf = desk.standing(back?.slot.leaf);
        const above = desk.leafAt(Math.max(0, slot.at - 1));
        if (leaf) openLeaf(leaf, { from: back.index });
        // The item that Enter was pressed in is gone.
        else if (above && TEXT_KINDS.has(above.kind) && placeOf(above) < slot.at && above.el?.checkVisibility()) openLeaf(above, 'end');
        else preview.focus({ preventScroll: true });
    }

    // What a reader takes for one character, before or behind the caret.
    function characterAt(back) {
        const { units } = desk.slot;
        const at = desk.from;
        const near = units.slice(...(back ? [Math.max(0, at - 20), at] : [at, at + 20])).map((unit) => unit.ch);
        const parts = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(near.join(''))];
        let length = (back ? parts.at(-1) : parts[0])?.segment.length || 0;
        let n = 0;
        while (length > 0) length -= near.at(back ? -1 - n++ : n++).length;
        return back ? [at - n, at] : [at, at + n];
    }

    body.addEventListener('beforeinput', (e) => {
        if (e.target !== host) return;
        const type = e.inputType;
        if (!e.cancelable || type === 'insertCompositionText') return;
        if (word || e.isComposing) {
            // Letters are the input method's. A new line, a style or undo ends its word,
            // and so does Backspace before a word it only took up.
            const isBefore = word && !word.hasInput && /^delete(?!Composition)/.test(type);
            if (!isBefore && !/^(?:insert(?:Paragraph|LineBreak|From(?!Composition))|format|history)/.test(type)) return;
            settle();
            if (e.target !== host) return e.preventDefault();
        }
        e.preventDefault();
        if (!readSelection()) return;
        const [target] = e.getTargetRanges();
        const range = target ? [indexOfPoint(target.startContainer, target.startOffset), indexOfPoint(target.endContainer, target.endOffset)] : [desk.from, desk.to];
        if (type === 'insertText') change(() => desk.type(e.data || ''));
        else if (type === 'insertReplacementText') change(() => desk.replace(...range, e.data ?? e.dataTransfer?.getData('text/plain') ?? '', 'step'));
        else if (type === 'insertParagraph') enter();
        else if (type === 'insertLineBreak') change(() => desk.lineBreak());
        else if (type === 'formatBold') change(() => desk.mark('strong'));
        else if (type === 'formatItalic') change(() => desk.mark('em'));
        else if (type === 'historyUndo' || type === 'historyRedo') rewind(type === 'historyRedo');
        else if (type.startsWith('delete') && type !== 'deleteByDrag') {
            const back = type === 'deleteContentBackward';
            if (desk.from !== desk.to) change(() => desk.erase());
            else if (back && desk.from === 0) backAtStart();
            // The browser's own range can take a space beside the character too.
            else if (back || type === 'deleteContentForward') change(() => desk.erase(...characterAt(back)));
            else if (range[0] !== range[1]) change(() => desk.erase(...range));
        }
    });
    body.addEventListener('compositionstart', (e) => {
        if (e.target !== host) return;
        readSelection();
        const piece = host;
        // A word that replaces nothing goes where the caret was, not where Chrome
        // puts it: beside a picture that is the other side of a space.
        const isPlain = !e.data && desk.from === desk.to;
        const { anchorNode, anchorOffset } = getSelection();
        const next = anchorNode?.childNodes[anchorOffset];
        // And with no letter on either side it loses the word it has begun.
        const spot = isPlain && next?.contentEditable === 'false' ? document.createTextNode('\u200b') : null;
        if (spot) {
            next.before(spot);
            getSelection().collapse(spot, 1);
        }
        compose(piece, ({ text, old, at, hasInput }) => {
            if (host !== piece) return;
            if (spot) spot.data = spot.data.replace('\u200b', '');
            // Taken up and let go again.
            if (old && !hasInput) return;
            if (!isPlain || old === null || typeof text !== 'string') takeTyped();
            else if (old) takeStanding(old, at, text);
            else if (text) change(() => desk.replace(desk.from, desk.to, text, 'type'));
            else drawOpen();
        });
    });
    body.addEventListener('input', (e) => {
        if (e.target !== host) return;
        if (!word) return takeTyped(e);
        if (e.isComposing) return;
        // The letter stands on the page beside the word.
        word.text = null;
        finish();
    });
    body.addEventListener('paste', (e) => {
        if (e.target !== host && !host?.contains(e.target)) return;
        e.preventDefault();
        settle();
        const text = e.clipboardData.getData('text/plain');
        if (!text || !readSelection()) return;
        if (/\n[ \t]*\r?\n/.test(text.trim())) restructure(() => desk.paste(text));
        else change(() => desk.paste(text));
    });
    body.addEventListener('dragstart', (e) => {
        if (!host?.contains(e.target)) return;
        e.preventDefault();
        if (pressing) pressing.onSelected = true;
    });

    function enter() {
        const { slot } = desk;
        if (slot.kind === 'cell') {
            const below = desk.cellBeside(slot.leaf, 1);
            if (below) openLeaf(below, 'end');
            else restructure(() => desk.row());
            return;
        }
        // Without its text a paragraph has nothing to split: it stands empty.
        if (desk.from !== desk.to) change(() => desk.erase());
        if (host) restructure(() => desk.enter());
    }

    // What a closed `<details>` holds is not on the screen and takes no letters.
    function beside(leaf, by) {
        let next = desk.beside(leaf, by);
        while (next?.el && !next.el.checkVisibility()) next = desk.beside(next, by);
        return next;
    }

    // To the piece `by` places on. A block that opens as source is only stopped at.
    function go(by, where, from) {
        const here = from || desk.slot?.leaf || desk.leafAt(desk.slot.at);
        const next = here && beside(here, by);
        if (!next) return false;
        if (TEXT_KINDS.has(next.kind)) {
            openLeaf(next, where);
            return true;
        }
        close();
        const now = desk.standing(next);
        if (now) rest(now, now.el || now.chunk.nodes.find((node) => node.nodeType === 1));
        return true;
    }

    // Closed, but still where the keyboard is.
    function rest(leaf, el = leaf?.el) {
        if (!el?.isConnected) return preview.focus({ preventScroll: true });
        el.tabIndex = -1;
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', NAMES[leaf.kind] || NAMES.source);
        resting = { leaf, el };
        el.focus({ preventScroll: true });
        const box = el.getBoundingClientRect();
        const view = preview.getBoundingClientRect();
        if (box.top < view.top || box.bottom > view.bottom) el.scrollIntoView({ block: 'nearest' });
        el.addEventListener('blur', () => {
            if (el !== host) for (const key of ['tabindex', 'role', 'aria-label']) el.removeAttribute(key);
            if (resting?.el === el) resting = null;
        }, { once: true });
    }
    let resting = null;
    let resume = null;

    function edgeKey(e) {
        const { slot, from, to } = desk;
        const forward = e.key === 'ArrowRight' || e.key === 'ArrowDown';
        if (from !== to || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return false;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            if (from !== (forward ? slot.units.length : 0)) return false;
            go(forward ? 1 : -1, forward ? 'start' : 'end');
            return true;
        }
        const caret = caretBox();
        const lines = [...host.getClientRects()];
        const edge = forward ? Math.max(...lines.map((box) => box.bottom)) : Math.min(...lines.map((box) => box.top));
        if (Math.abs((forward ? caret.bottom : caret.top) - edge) > caret.height * 0.7) return false;
        const { left } = caret;
        const was = host;
        const cell = slot.kind === 'cell' && desk.cellBeside(slot.leaf, forward ? 1 : -1);
        if (cell) openLeaf(cell, forward ? 'start' : 'end');
        else go(forward ? 1 : -1, forward ? 'start' : 'end');
        if (!host || host === was) return true;
        const rows = [...host.getClientRects()];
        const row = forward ? rows[0] : rows.at(-1);
        const point = row && document.caretPositionFromPoint?.(left, forward ? row.top + 4 : row.bottom - 4);
        if (point && host.contains(point.offsetNode)) {
            desk.select(indexOfPoint(point.offsetNode, point.offset));
            placeSelection();
        }
        return true;
    }

    body.addEventListener('keydown', (e) => {
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        const shortcut = mod && !e.altKey && !e.shiftKey && (e.code === 'Backquote' ? '`' : ['b', 'i', '`', 'k'].find((one) => one === key));
        if (e.isComposing) {
            // 229: the input method took the key itself.
            if (!shortcut || e.keyCode === 229 || e.target !== host) return;
            settle();
        }
        if (field && e.target === field.area) {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            const { leaf } = field.range;
            close();
            const now = current(leaf);
            if (now) rest(now, now.el || now.chunk.nodes.find((node) => node.nodeType === 1));
            return;
        }
        if (!host || e.target !== host || !readSelection()) return;
        const { slot, from, to } = desk;
        let mine = true;
        if (e.key === 'Escape') {
            const at = slot.leaf ? null : slot.at;
            const { leaf } = slot;
            close();
            rest(leaf ? current(leaf) : desk.leafAt(at));
        } else if (e.key === 'Tab') {
            const next = slot.leaf && beside(slot.leaf, e.shiftKey ? -1 : 1);
            if (slot.kind !== 'cell') go(e.shiftKey ? -1 : 1, e.shiftKey ? 'end' : 'start');
            else if (next?.table === slot.leaf.table) openLeaf(next, 'all');
            else if (!e.shiftKey) restructure(() => desk.row());
        } else if (e.key === 'Backspace' && from === to && from === 0) backAtStart();
        else if (mod && e.key === 'Enter') openLink(desk.linkHere?.el);
        else if (e.key.startsWith('Arrow')) mine = edgeKey(e);
        else if (shortcut === 'k') askAddress();
        else if (shortcut) change(() => desk.mark({ b: 'strong', i: 'em', '`': 'codespan' }[shortcut]));
        else mine = false;
        if (mine) e.preventDefault();
    });

    // The keyboard's way in: Enter on the document, or on the piece left with Escape.
    preview.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || host || field || e.ctrlKey || e.metaKey || e.altKey) return;
        const here = resting && e.target === resting.el ? current(resting.leaf) : null;
        if (here && e.key.startsWith('Arrow')) {
            const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight';
            go(forward ? 1 : -1, forward ? 'start' : 'end', here);
            e.preventDefault();
            return;
        }
        if (here && e.key === 'Tab') {
            const next = beside(here, e.shiftKey ? -1 : 1);
            if (!next) return;
            go(e.shiftKey ? -1 : 1, e.shiftKey ? 'end' : next.kind === 'cell' ? 'all' : 'start', here);
            e.preventDefault();
            return;
        }
        if (e.key === 'Escape' && here) {
            resume = TEXT_KINDS.has(here.kind) ? null : here;
            resting = null;
            preview.focus({ preventScroll: true });
        } else if (e.key === 'Enter' && (here || (e.target === preview && getSelection().isCollapsed))) {
            if (!here && resume) {
                const after = desk.standing(resume);
                resume = null;
                if (after && beside(after, 1)) {
                    go(1, 'start', after);
                    e.preventDefault();
                    return;
                }
            }
            const { top, bottom } = preview.getBoundingClientRect();
            const leaf = here || desk.leaves().find((one) => {
                const box = one.el?.getBoundingClientRect();
                return TEXT_KINDS.has(one.kind) && !!box && box.bottom > top && box.top < bottom;
            });
            if (leaf) openLeaf(leaf, 'start');
            else if (!desk.text.trim()) startFirst();
        } else return;
        e.preventDefault();
    });

    /* ---------- undo ---------- */

    function rewind(forward) {
        settle();
        if (draft && host && !desk.slot.leaf && !desk.slot.units.length) return leaveDraft();
        const inEditor = document.activeElement === input || !preview.checkVisibility();
        const { history } = desk;
        if (!(forward ? history.undone : history.done).length) return;
        if (field) closeSource();
        if (host) unmount();
        dropDraft();
        desk.catchUp();
        const caret = forward ? desk.redo() : desk.undo();
        show();
        onTyped('all');
        if (!inEditor) {
            if (desk.leafAt(caret.from)) openAt(caret);
            else desk.redid = null;
            return;
        }
        input.setSelectionRange(caret.from, caret.to);
        // Only a fresh focus scrolls a text field to its caret.
        input.blur();
        input.focus();
    }
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.altKey || e.keyCode === 229) return;
        const key = e.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        const { target } = e;
        if (target !== input && target !== document.body && !preview.contains(target)) return;
        e.preventDefault();
        rewind(key === 'y' || e.shiftKey);
    });
    function trackInput(area, offsets, record) {
        let before;
        const composing = () => word?.el === area;
        const moved = () => {
            if (area !== document.activeElement || composing() || !desk.history.running) return;
            const { from, to } = offsets();
            if (from !== to || from !== desk.history.done.at(-1).to.to) desk.history.running = false;
        };
        area.addEventListener('selectionchange', moved);
        area.addEventListener('keydown', moved);
        area.addEventListener('beforeinput', (e) => {
            if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
                e.preventDefault();
                return rewind(e.inputType === 'historyRedo');
            }
            // A word only taken up has no part in a key like Enter.
            if (composing() && !word.hasInput && !/Composition/.test(e.inputType)) finish();
            if (!composing()) before = offsets();
        });
        area.addEventListener('compositionstart', () => {
            before = offsets();
            compose(area, () => { if (area.isConnected) record('type', before, offsets()); });
        });
        area.addEventListener('input', (e) => {
            if (!composing()) record(kindOf(e.inputType), before, offsets());
            else if (!e.isComposing) finish();
        });
    }
    trackInput(input, () => ({ from: input.selectionStart, to: input.selectionEnd }), (kind, before, after) => {
        desk.note(input.value, kind, before, after);
        onInput();
    });

    /* ---------- pointer ---------- */

    const control = (target) => target.closest('button, summary, input, select, .piece-source, .code-head');

    function leafFrom(target) {
        for (let node = target; node && node !== body; node = node.parentElement) {
            if (leafOf.has(node)) return leafOf.get(node);
            if (node.matches('p, h1, h2, h3, h4, h5, h6, td, th') || (node === target && node.matches('li'))) {
                const inside = [...node.querySelectorAll('[data-piece]')].find((el) => leafOf.has(el) && (!node.matches('li') || el.closest('li') === node));
                if (inside) return leafOf.get(inside);
            }
        }
        let top = target;
        while (top.parentNode && top.parentNode !== body) top = top.parentNode;
        const chunk = chunkOf.get(top);
        return chunk?.leaves.find((leaf) => leaf.kind === 'html')
            || chunk?.leaves.find((leaf) => leaf.label && leaf.el && !leaf.el.textContent) || null;
    }

    function leafFromPoint(e) {
        const point = document.caretPositionFromPoint?.(e.clientX, e.clientY);
        if (!point) return null;
        for (let node = point.offsetNode; node && node !== document; node = node.parentNode) {
            const chunk = chunkOf.get(node);
            if (chunk) return chunk.leaves.find((leaf) => leaf.kind === 'html') || strayFrom(chunk, e.target, point.offsetNode);
        }
        return null;
    }
    // A tag like `<p>` in a paragraph ends it for the browser, and the text behind
    // it stands beside the piece that it belongs to.
    function strayFrom(chunk, target, text) {
        if (text.parentNode !== target || target.closest('.callout-title')) return null;
        return chunk.leaves.findLast(({ el }) => el && el.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING) || null;
    }

    // On the window, because cursor.js moves the focus to a pressed link there.
    window.addEventListener('pointerdown', (e) => {
        const isInside = preview.contains(e.target);
        if (isInside) touch = e.pointerType === 'touch';
        pressing = isInside && e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
        if (pressing && word && host?.contains(e.target)) pressing.text = textAt(host, pressing);
        if (e.pointerType !== 'touch') endWord(e);
        if (!isInside || e.button !== 0) return;
        if (touch || !host?.contains(e.target)) return;
        // The word itself waits for the click, like one the press leaves.
        if (word) leave(word.el);
        // A selection that starts in an editable element cannot leave it.
        host.tabIndex = -1;
        host.removeAttribute('contenteditable');
    }, true);
    // A word is taken before the browser aims the press: one taken in the middle of
    // it writes the pane anew, and a press there finds no text to set a caret in.
    // A finger that comes down can also be there to scroll, so its lift counts.
    function endWord(e) {
        if (word && !word.over && !word.el.contains(e.target)) leave(word.el);
    }
    // Ticking a box takes the focus from nothing.
    preview.addEventListener('mousedown', (e) => {
        if (host && leafOf.has(e.target) && e.target.matches('input')) e.preventDefault();
    });

    // A drag that ends elsewhere sends no click.
    document.addEventListener('pointerup', (e) => {
        endWord(e);
        const press = pressing;
        // A finger's click can come later than this; without one it is a `pointercancel`.
        if (!touch) setTimeout(() => { if (press && pressing === press) released(null); });
    });
    document.addEventListener('pointercancel', () => {
        pressing = null;
        if (word?.over) finish();
    });
    document.addEventListener('click', (e) => {
        const mine = preview.contains(e.target);
        if (pressing || mine) released(e);
    });

    const isIn = (el) => !!el && (el === host || el === field?.area);

    function released(e) {
        // A control does its own work after this event, on the element it is.
        if (pressed(e) === 'control') {
            setTimeout(() => {
                if (isIn(document.activeElement)) settle();
                else close();
            });
        } else if (e || word?.over) settle();
    }
    // What a press means for the open piece; 'control' when it is not for the text.
    function pressed(e) {
        // A press on a link leaves the selection of before where it was.
        const press = pressing;
        const moved = !e || !press || Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4;
        const isSeries = !moved && e.detail > 1;
        const dragged = moved || isSeries;
        pressing = null;
        const target = e?.target;
        const selection = getSelection();
        const ends = selection.isCollapsed ? [] : [selection.anchorNode, selection.focusNode];
        // Editable again, unless the selection reaches out of it: Chrome would cut it.
        if (host && !host.isContentEditable) {
            if (!dragged || ends.every((node) => host.contains(node))) host.contentEditable = 'true';
        }
        const inside = target && body.contains(target);
        const link = inside ? target.closest('a[href]') : null;
        if (link && (e.ctrlKey || e.metaKey || e.detail === 0)) {
            e.preventDefault();
            openLink(link);
            return 'control';
        }
        if (link?.matches('[data-footnote-ref], [data-footnote-backref]')) return close();
        if (inside && control(target)) {
            if (leafOf.has(target)) return tick(e, target);
            return 'control';
        }
        if (link) e.preventDefault();
        if (e?.shiftKey && host) return;
        // What the first of two clicks opened can have moved away from under the second.
        if (isSeries && field) return field.area.focus({ preventScroll: true });
        if (isSeries && host && !host.contains(target) && leafFrom(target)?.el !== host) {
            host.focus({ preventScroll: true });
            return placeSelection();
        }
        if (dragged && ends.length) {
            const [a, b] = ends.map((node) => leafFrom(node.nodeType === 1 ? node : node.parentElement));
            if (!body.contains(selection.anchorNode)) return;
            if (host?.contains(selection.anchorNode) && host.contains(selection.focusNode)) {
                const texts = [textTo(host, selection.anchorNode, selection.anchorOffset), textTo(host, selection.focusNode, selection.focusOffset)];
                host.focus({ preventScroll: true });
                // Over a selection that ends inside a footnote's number no key does anything.
                const isStuck = ends.some((node) => noteAt(node));
                if (!word && !isStuck && !isSeries) return;
                settle();
                if (host) selectTexts(texts, isSeries);
                return;
            }
            // Three clicks, and two behind the last word, reach up to the start of
            // the next line, which is no part of what they take.
            if (!a || (a !== b && !isSeries) || !TEXT_KINDS.has(a.kind)) return close();
            // A selection from the first letter of a task can start beside its box.
            const points = [[selection.anchorNode, selection.anchorOffset], [selection.focusNode, selection.focusOffset]].map((point) => clip(a.el, ...point));
            if (a.el !== host) return openSelected(a, points);
            host.contentEditable = 'true';
            host.focus({ preventScroll: true });
            return selectTexts(points.map((point) => textTo(host, ...point)), isSeries);
        }
        if (host?.contains(target)) {
            settle();
            if (!host) return;
            // Pressing a link moves no caret by itself.
            if (!dragged && press.text) desk.select(indexBehind(press.text));
            else selectPoint({ x: e.clientX, y: e.clientY });
            // Chrome draws no selection that starts right behind a box.
            if (dragged && press && !press.onSelected && e.detail < 2) {
                const { from } = desk;
                selectPoint(press);
                desk.select(Math.min(from, desk.from), Math.max(from, desk.from));
            }
            host.focus({ preventScroll: true });
            placeSelection();
            return showLink();
        }
        if (field?.area === target) return;
        const leaf = inside ? leafFrom(target) || leafFromPoint(e) : null;
        if (leaf) return openLeaf(leaf, { x: e.clientX, y: e.clientY });
        const active = document.activeElement;
        if (host && !host.contains(active) && !linkUi?.contains(active)) return close();
        close();
        if (target && !desk.text.trim() && preview.contains(target) && !target.closest('button')) startFirst();
    }

    function clip(el, node, offset) {
        if (el.contains(node)) return [node, offset];
        const all = document.createRange();
        all.selectNodeContents(el);
        return all.comparePoint(node, offset) < 0 ? [el, 0] : [el, el.childNodes.length];
    }

    function openSelected(leaf, points) {
        const ends = points.map((point) => textTo(leaf.el, ...point));
        openLeaf(leaf, 'start');
        if (host) selectTexts(ends);
    }
    function selectTexts(texts, isSeries = false) {
        const [from, to] = texts.map(indexBehind).sort((a, b) => a - b);
        desk.select(from, isSeries && desk.slot.units[to - 1]?.br ? Math.max(from, to - 1) : to);
        placeSelection();
    }

    function tick(e, box) {
        settle();
        if (field) closeSource();
        if (desk.catchUp()) show();
        const leaf = desk.standing(leafOf.get(box));
        const at = leaf?.check ? leaf.chunk.start + leaf.check.at + 1 : -1;
        const there = at > 0 && /^\[[ xX]\]$/.test(desk.text.slice(at - 1, at + 2));
        if (!there) return e.preventDefault();
        const target = !/^[xX]$/.test(desk.text[at]);
        desk.writeText(at, at + 1, target ? 'x' : ' ', 'box', null, null);
        desk.catchUp();
        adopt();
        if (leaf.boxEl) leaf.boxEl.checked = target;
        onTyped('box');
    }

    body.addEventListener('focusout', (e) => {
        if (busy || pressing || !(host || field) || (e.target !== host && e.target !== field?.area)) return;
        if (linkUi?.contains(e.relatedTarget) || !document.hasFocus()) return;
        close();
    });

    // The first paragraph of an empty document.
    function startFirst() {
        const box = { type: 'top', cont: '', chain: '' };
        desk.slot = { kind: 'para', box, leaf: null, units: [], at: 0, end: desk.text.length, lead: '', trail: '\n', bare: desk.text, keeps: false };
        desk.back = null;
        desk.select(0);
        placeDraft('after', null);
        drawOpen();
        onTyped('all');
    }

    /* ---------- links ---------- */

    let linkUi = null;
    function openLink(link) {
        const href = link?.getAttribute('href');
        if (!href) return;
        if (href[0] === '#') {
            close();
            document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: 'start' });
        } else window.open(link.href, '_blank', 'noopener');
    }

    function hideLink() {
        // Removing the field blurs it, which asks to hide it again.
        const el = linkUi;
        linkUi = null;
        el?.remove();
    }
    function placeLink(el) {
        hideLink();
        const caret = caretBox();
        linkUi = el;
        document.body.append(el);
        const { width, height } = el.getBoundingClientRect();
        const top = caret.top - height - 8;
        el.style.left = Math.max(8, Math.min(caret.left - 12, innerWidth - width - 8)) + 'px';
        el.style.top = (top > 8 ? top : caret.bottom + 8) + 'px';
    }

    // On a touch screen, the address of the link the caret is in.
    function showLink() {
        const link = touch && host && desk.from === desk.to ? desk.linkHere : null;
        const href = link?.el?.getAttribute('href');
        if (!href) return linkUi?.matches('a') ? hideLink() : undefined;
        if (linkUi?.getAttribute('href') === href) return;
        const bubble = link.el.cloneNode(false);
        bubble.className = 'popover link-bubble';
        bubble.textContent = href;
        bubble.addEventListener('pointerdown', (e) => e.preventDefault());
        bubble.addEventListener('click', (e) => {
            e.preventDefault();
            openLink(bubble);
        });
        placeLink(bubble);
    }
    document.addEventListener('selectionchange', () => {
        if (host && touch && !word && !pressing && readSelection()) showLink();
    });

    function askAddress() {
        const old = desk.linkHere;
        if (!old && desk.from === desk.to) return;
        const [from, to] = [desk.from, desk.to];
        const form = document.createElement('form');
        form.className = 'popover link-field';
        const address = Object.assign(document.createElement('input'), { type: 'text', className: 'input', spellcheck: false, autocomplete: 'off' });
        address.setAttribute('aria-label', 'link address');
        address.placeholder = 'https://';
        address.value = old ? old.href.replaceAll('&amp;', '&') : '';
        form.append(address);
        const done = (take) => {
            if (linkUi !== form) return;
            hideLink();
            busy = true;
            host.focus({ preventScroll: true });
            busy = false;
            desk.select(from, to);
            if (take) change(() => desk.link(address.value));
            else placeSelection();
        };
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            done(true);
        });
        address.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            done(false);
        });
        address.addEventListener('blur', () => {
            if (linkUi !== form || !document.hasFocus()) return;
            hideLink();
            if (host && !pressing) close();
        });
        placeLink(form);
        address.focus();
        address.select();
    }

    window.visualViewport?.addEventListener('resize', () => {
        if (host || field) reveal();
        else preview.style.setProperty('--covered', '0px');
    });

    /* ---------- for the page ---------- */

    return {
        // Draws the document of the editor, as far as it changed.
        render() {
            if (!desk) desk = new Session({ marked, reader, source: input.value, onChange: (change) => onText(change) });
            if (field || (host && desk.doc.source === desk.text)) return;
            if (host) close();
            desk.catchUp();
            show();
        },
        // Replaces source from the page's own controls, as one step of undo.
        replace(at, end, text, from, to) {
            close();
            desk.writeText(at, end, text, 'step', { from: at, to: end }, { from, to });
        },
        // On the way out: an unfinished word goes with the page.
        flush() {
            if (word && !word.given) {
                word.given = unfinished();
                if (!word.given) finish();
            }
            if (!host || look(desk.slot.units).length) return;
            word = null;
            close();
        },
        settle,
        get composing() { return word?.el || null; },
        get text() { return desk?.text ?? input.value; },
        get open() { return !!(host || field || desk?.slot); },
    };
}
