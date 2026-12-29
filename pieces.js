// Where every piece of the preview stands in the markdown source. No DOM here.
//
// marked names the pieces and their text, never their place, and its text is no
// slice of the source: quote marks, list indents, tabs and cell escapes are gone.
// So the lines of each container are matched against the source lines they came
// from. A line that does not match exactly leaves its pieces without a place,
// and a piece without a place is only ever edited as source.
//
// source > chunks (a top-level block; raw html up to its closing tag) > leaves in
// reading order. A leaf's offsets count from the start of its chunk, so an edit
// in one chunk leaves every other leaf as it is.

import { neutralizeMathml } from './markdown.js';
import { readUnits } from './units.js';

export const TEXT_KINDS = new Set(['para', 'head', 'item', 'cell']);
const CALLOUT = /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i;
const BLOCKS = ['code', 'fences', 'heading', 'hr', 'blockquote', 'list', 'html', 'def', 'table', 'lheading', 'paragraph', 'text'];
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'iframe', 'noembed', 'noframes', 'xmp']);

const expandTabs = (text) => text.replace(/^( *)(\t+)/gm, (_, spaces, tabs) => spaces + '    '.repeat(tabs.length));
const indentOf = (line) => /^[ \t]*/.exec(line)[0].length;
function core(line) {
    let end = line.length;
    while (end && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
    return line.slice(Math.min(indentOf(line), end), end);
}
function countBreaks(text, from = 0, to = text.length) {
    let n = 0;
    for (let i = text.indexOf('\n', from); i !== -1 && i < to; i = text.indexOf('\n', i + 1)) n++;
    return n;
}

// Lexes with each block's first line written on its token. `links` and `notes`
// are the whole document's, for lexing a part of it.
function lex(marked, text, links, notes) {
    const { Lexer, Tokenizer, defaults } = marked;
    const frames = [];
    const defs = [];
    const mark = (src) => {
        const frame = frames.at(-1);
        const at = frame.text.length - src.length;
        frame.line += countBreaks(frame.text, frame.seen, at);
        frame.seen = Math.max(frame.seen, at);
    };
    const tokenizer = new Tokenizer(defaults);
    const space = tokenizer.space;
    tokenizer.space = (src) => {
        mark(src);
        return space.call(tokenizer, src);
    };
    for (const name of BLOCKS) {
        const read = tokenizer[name];
        tokenizer[name] = (src, ...rest) => {
            const line = frames.at(-1).line;
            const token = read.call(tokenizer, src, ...rest);
            if (token) token.line = line;
            if (token?.type === 'def') defs.push({ line: frames[0].line, key: JSON.stringify([token.tag, token.href, token.title]) });
            return token;
        };
    }
    const known = defaults.extensions;
    const extensions = known && {
        ...known,
        block: links ? [] : (known.block || []).map((read) => function (src, tokens) {
            mark(src);
            const line = frames.at(-1).line;
            const token = read.call(this, src, tokens);
            if (token) token.line = line;
            return token;
        }),
    };
    const lexer = new (class extends Lexer {
        blockTokens(src, tokens) {
            frames.push({ text: expandTabs(src), seen: 0, line: 0 });
            try { return super.blockTokens(src, tokens); } finally { frames.pop(); }
        }
    })({ ...defaults, extensions, tokenizer });
    if (links) lexer.tokens.links = links;
    if (notes) lexer.tokens.push(notes);
    lexer.blockTokens(text, lexer.tokens);
    for (const { src, tokens } of lexer.inlineQueue) {
        // An unclosed tag in one piece must not change how the next one reads.
        lexer.state.inLink = false;
        lexer.state.inRawBlock = false;
        lexer.inlineTokens(src, tokens);
    }
    const { tokens } = lexer;
    if (!links && tokens.length) defaults.walkTokens?.call(marked, tokens[0]);
    return { tokens, defs };
}

/* ---------- places ---------- */

// A view is a container's own lines, and where in the source the text of each begins.
function topView(text) {
    const at = [];
    let pos = 0;
    const lines = text.split('\n').map((line) => {
        at.push(pos + indentOf(line));
        pos += line.length + 1;
        return expandTabs(line);
    });
    return { lines, at };
}

// A quote or an item takes text off the front of its lines, never off their ends.
function innerView(view, first, text) {
    const at = [];
    const lines = expandTabs(text).split('\n');
    for (let n = 0; n < lines.length; n++) {
        const outer = view.lines[first + n];
        if (outer === undefined) return null;
        const whole = core(outer);
        const inner = core(lines[n]);
        if (!whole.endsWith(inner)) return null;
        at.push(view.at[first + n] + whole.length - inner.length);
    }
    return { lines, at };
}

function spotsOf(view, first, text) {
    const spots = [];
    for (const [n, line] of text.split('\n').entries()) {
        const outer = view?.lines[first + n];
        if (outer === undefined || core(outer) !== core(line)) return null;
        spots.push({ at: view.at[first + n], indent: indentOf(line), length: line.length });
    }
    return spots;
}

// The cells of a row as marked splits them: at every bar no backslash holds,
// a blank first and last part dropped.
function rowParts(row) {
    const bars = [];
    for (let i = 0; i < row.length; i++) {
        if (row[i] === '\\') i++;
        else if (row[i] === '|') bars.push(i);
    }
    const parts = [...bars, row.length].map((end, n) => ({ start: n ? bars[n - 1] + 1 : 0, end }));
    const blank = (part) => !row.slice(part.start, part.end).trim();
    if (blank(parts[0])) parts.shift();
    if (parts.length && blank(parts.at(-1))) parts.pop();
    return { parts, closed: bars.length > 0 && bars.at(-1) === row.length - 1 };
}

const endOf = (view, line) => view.at[line] + core(view.lines[line]).length;

function walk(tokens, view, box, out) {
    // Lines marked put together one by one have line ends in `raw` twice.
    const lastLine = ({ type, line, raw, text }) => line + countBreaks(type === 'paragraph' || type === 'text' ? text : raw.trimEnd());
    const add = (kind, token, more) => {
        const last = lastLine(token);
        const placed = view && view.lines[last] !== undefined;
        const leaf = {
            kind, token, box, from: placed ? view.at[token.line] : -1, to: placed ? endOf(view, last) : -1, ...more,
        };
        out.leaves.push(leaf);
        return leaf;
    };
    const addText = (kind, token, spots, more) => add(kind, token, {
        text: token.text, tokens: token.tokens, spots,
        start: spots?.[0].at, end: spots && endOf(view, token.line + spots.length - 1), ...more,
    });
    const first = tokens.find((token) => token.type !== 'space');
    for (const token of tokens) {
        const { type, line } = token;
        if (type === 'space') continue;
        if (type === 'paragraph' || type === 'text') {
            const label = box.type === 'quote' && token === first && type === 'paragraph' ? CALLOUT.exec(token.text) : null;
            const own = token === first && box.type === 'item';
            const leaf = addText(own ? 'item' : 'para', token, spotsOf(view, line, token.text), { label: label?.[0].length || 0 });
            if (own && box.task) leaf.check = { on: box.checked, at: box.checkAt };
            // From the bullet on: an empty item must not keep the space behind it.
            if (own && leaf.spots) leaf.start = box.from + box.bullet.length;
        } else if (type === 'heading') {
            const row = view ? core(view.lines[line]) : '';
            const hashes = /^#{1,6}(?=[ \t]|$)[ \t]*/.exec(row)?.[0].length;
            if (hashes) {
                const at = view.at[line] + hashes;
                const spots = row.startsWith(token.text, hashes) ? [{ at, indent: 0, length: token.text.length }] : null;
                addText('head', token, spots, { end: at + token.text.length });
            } else {
                const leaf = addText('head', token, spotsOf(view, line, token.text), { setext: true });
                leaf.end = leaf.to;
            }
        } else if (type === 'table') {
            const last = view && lastLine(token);
            const table = { box, columns: token.header.length, rows: token.rows.length + 1, to: view?.lines[last] === undefined ? -1 : endOf(view, last) };
            out.boxes.push(table);
            [token.header, ...token.rows].forEach((cells, row) => {
                const n = row ? line + row + 1 : line;
                const text = view?.lines[n] === undefined ? '' : core(view.lines[n]);
                const base = text ? view.at[n] : -1;
                const { parts, closed } = rowParts(text);
                cells.forEach((cell, column) => {
                    const part = parts[column];
                    const raw = part ? text.slice(part.start, part.end) : '';
                    const inner = raw.trim();
                    const placed = text && inner.replace(/\\\|/g, '|') === cell.text;
                    const start = part ? base + part.start + (inner ? raw.indexOf(inner) : 0) : base + text.length;
                    out.leaves.push({
                        kind: 'cell', token, box, table, row, column, text: cell.text, tokens: cell.tokens,
                        from: placed ? base : -1, to: placed ? base + text.length : -1,
                        inner: placed ? inner : null, start, end: start + (inner || raw).length,
                        missing: part ? 0 : column - parts.length + 1, closed,
                    });
                });
            });
        } else if (type === 'blockquote') {
            const inner = view && innerView(view, line, token.text);
            walk(token.tokens, inner, { type: 'quote', box, cont: box.cont + '> ', chain: box.chain + 'q' }, out);
        } else if (type === 'list') {
            walkList(token, view, box, out);
        } else {
            add({ code: 'code', html: 'html', hr: 'rule', footnote: 'note' }[type] || 'other', token);
        }
    }
}

function walkList(token, view, box, out) {
    const list = { box, ordered: token.ordered, loose: token.loose };
    let row = token.line;
    list.items = token.items.map((item, index) => {
        const line = view?.lines[row] || '';
        const whole = core(line);
        const bullet = /^([*+-]|\d{1,9}[.)])([ \t]*)/.exec(whole) || ['', '', ''];
        const indent = ' '.repeat(indentOf(line));
        const gap = whole.length > bullet[0].length && bullet[2].length <= 4 ? bullet[2] : ' ';
        const last = row + countBreaks(item.raw.trimEnd());
        const own = {
            type: 'item', box, list, index, token: item, task: item.task, checked: item.checked, bullet: bullet[1], gap, indent,
            inner: bullet[0] ? innerView(view, row, item.text) : null,
            from: bullet[0] ? view.at[row] : -1,
            to: view?.lines[last] === undefined ? -1 : endOf(view, last),
            checkAt: bullet[0] ? view.at[row] + bullet[0].length : -1,
            cont: box.cont + indent + ' '.repeat(bullet[1].length + gap.length),
            chain: box.chain + (token.ordered ? 'o' : 'u') + (token.loose ? 'l' : 't'),
        };
        out.boxes.push(own);
        row += countBreaks(item.raw);
        return own;
    });
    for (const own of list.items) {
        const item = own.token;
        const first = item.tokens.find((inner) => inner.type !== 'space');
        const alone = item.task && !['text', 'paragraph'].includes(first?.type);
        // The box is drawn with the piece beside it, see `htmlOf`.
        item.task = false;
        if (alone || ((!first || first.type === 'list') && !item.text.split('\n', 1)[0].trim())) {
            const blank = { type: 'text', raw: '', text: '', tokens: [], line: 0 };
            const at = own.from + own.bullet.length;
            out.leaves.push({
                kind: alone ? 'box' : 'item', token: blank, box: own, text: '', tokens: blank.tokens, from: own.from, to: at,
                spots: own.inner && [{ at, indent: 0, length: 0 }], start: at, end: at, blank: true, label: 0,
                check: alone && { on: own.checked, at: own.checkAt },
            });
            walk(item.tokens, own.inner, own, out);
            item.tokens.unshift(blank);
        } else {
            walk(item.tokens, own.inner, own, out);
        }
    }
}

// Elements a block of raw html leaves open for the blocks after it.
function openAfter(html, open) {
    const tags = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][\w-]*)(?:"[^"]*"|'[^']*'|[^'">])*>/g;
    for (let m = tags.exec(html); m; m = tags.exec(html)) {
        const name = m[2]?.toLowerCase();
        if (!name || VOID.has(name)) continue;
        if (m[1]) {
            const at = open.lastIndexOf(name);
            if (at !== -1) open.length = at;
        } else if (RAW_TEXT.has(name)) {
            const close = new RegExp(`</${name}\\s*>`, 'gi');
            close.lastIndex = tags.lastIndex;
            if (!close.exec(html)) break;
            tags.lastIndex = close.lastIndex;
        } else {
            open.push(name);
        }
    }
    while (open.at(-1) === 'p' || open.at(-1) === 'li') open.pop();
    return open;
}

// Reads a source, or a part of one that starts and ends between two blocks.
export function readSource(marked, source, { links = null, notes = null } = {}) {
    const text = neutralizeMathml(source);
    const { tokens, defs } = lex(marked, text, links, notes);
    const view = topView(text);
    const lineAt = [0];
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineAt.push(i + 1);
    // Every `&lt;` marked reads where the source has `<`, to count offsets back.
    const grown = [];
    if (text !== source) {
        for (let i = 0, j = 0; j < text.length; i++, j++) {
            if (text[j] !== source[i]) { grown.push(j); j += 3; }
        }
    }
    const back = (offset) => {
        let n = 0;
        while (n < grown.length && grown[n] + 4 <= offset) n++;
        return offset - 3 * n;
    };
    const chunks = [];
    let open = [];
    let foot = notes;
    for (const token of tokens) {
        if (token.type === 'footnotes') { foot = token; continue; }
        if (token.type === 'space') continue;
        if (!open.length || !chunks.length) chunks.push({ line: chunks.length ? token.line : 0, tokens: [] });
        chunks.at(-1).tokens.push(token);
        if (token.type === 'html') open = openAfter(token.raw, open);
    }
    // The plugin only starts its count again when a reference is drawn, and a
    // source is also read without that.
    for (const [n, { refs }] of (foot?.items || []).entries()) for (const ref of refs) ref.id = String(n + 1);
    if (!chunks.length) chunks.push({ line: 0, tokens: [] });
    chunks.forEach((chunk, n) => {
        const next = chunks[n + 1]?.line ?? Infinity;
        const end = next === Infinity ? text.length : lineAt[next];
        chunk.start = back(lineAt[chunk.line]);
        chunk.text = source.slice(chunk.start, back(end));
        chunk.read = text.slice(lineAt[chunk.line], end);
        chunk.defs = defs.filter((def) => def.line >= chunk.line && def.line < next).map((def) => def.key).join();
        const out = { leaves: [], boxes: [] };
        walk(chunk.tokens, view, { type: 'top', cont: '', chain: '' }, out);
        chunk.leaves = out.leaves;
        const local = (offset) => (offset >= 0 ? back(offset) - chunk.start : -1);
        for (const part of [...out.leaves, ...out.boxes]) {
            for (const key of ['from', 'to']) part[key] = local(part[key]);
        }
        for (const leaf of out.leaves) {
            leaf.chunk = chunk;
            if (!leaf.tokens) continue;
            leaf.map = mapOf(leaf, local);
            leaf.start = local(leaf.start ?? -1);
            leaf.end = local(leaf.end ?? -1);
            if (leaf.check) leaf.check.at = local(leaf.check.at);
            // An empty piece owns the spaces after its marker.
            if ((leaf.blank || leaf.kind === 'head') && !leaf.text) while (' \t'.includes(chunk.text[leaf.end] || '-')) leaf.end++;
        }
    });
    return { source, chunks, links: links || tokens.links, notes: foot, math: text !== source };
}

// Place in the chunk of every character of the piece's text, and of its end.
function mapOf(leaf, local) {
    const map = [];
    if (leaf.kind === 'cell') {
        if (leaf.inner === null) return null;
        for (let i = 0; i < leaf.inner.length; i++) {
            map.push(local(leaf.start + i));
            if (leaf.inner[i] === '\\' && leaf.inner[i + 1] === '|') i++;
        }
        map.push(local(leaf.start + leaf.inner.length));
        return map;
    }
    if (!leaf.spots) return null;
    for (const { at, indent, length } of leaf.spots) {
        for (let i = 0; i <= length; i++) map.push(local(at + Math.max(0, i - indent)));
    }
    return map;
}

export function unitsOf(leaf, decode) {
    if (!TEXT_KINDS.has(leaf.kind)) return null;
    return readUnits({
        text: leaf.text, tokens: leaf.tokens, map: leaf.map, source: leaf.chunk.text, start: leaf.start, end: leaf.end, skip: leaf.label,
    }, decode);
}

/* ---------- html ---------- */

export const pieceHtml = (marked, leaf) => new marked.Parser({ ...marked.defaults, renderer: null }).parseInline(leaf.tokens);

// The html of some blocks, every leaf's element carrying `data-piece="<name>:<n>"`
// and every task box `data-box`. The name must be one no document can guess.
export function htmlOf(marked, tokens, leaves, name) {
    const { Parser, defaults } = marked;
    const names = new Map(leaves.map((leaf, n) => [leaf.tokens || leaf.token, n]));
    const extensions = {
        ...defaults.extensions,
        renderers: {
            ...defaults.extensions?.renderers,
            code(token) {
                const html = this.parser.renderer.code(token.text, token.lang, false);
                return names.has(token) ? html.replace('<pre>', `<pre data-piece="${name}:${names.get(token)}">`) : html;
            },
        },
    };
    return new (class extends Parser {
        parseInline(inner, renderer) {
            const html = super.parseInline(inner, renderer);
            const n = renderer ? undefined : names.get(inner);
            if (n === undefined) return html;
            const { check } = leaves[n];
            return (check ? `<input ${check.on ? 'checked="" ' : ''}disabled="" type="checkbox" data-box="${name}:${n}"> ` : '')
                + `<span data-piece="${name}:${n}">${html}</span>`;
        }
    })({ ...defaults, extensions, renderer: null }).parse(tokens);
}
