// Pure markdown prep used by script.js and covered by node --test.

function stripQuotes(line) {
    let rest = line;
    let depth = 0;
    while (true) {
        const m = /^ {0,3}> ?/.exec(rest);
        if (!m) break;
        rest = rest.slice(m[0].length);
        depth++;
    }
    return { content: rest, depth, indent: /^ */.exec(rest)[0].length };
}

function fenceOpen(content) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    if (!m) return null;
    const marker = m[1];
    if (marker[0] === '`' && m[2].includes('`')) return null;
    return { char: marker[0], len: marker.length };
}

function fenceClose(content, fence) {
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(content);
    return !!(m && m[1][0] === fence.char && m[1].length >= fence.len);
}

// Raw MathML is not supported and a malformed MathML element can make the
// browser parser swallow every heading and paragraph after it. Escape raw HTML
// tags on any line that opens or continues a raw MathML element, outside code
// fences and inline code, so the line shows as text and the rest of the
// document stays.
const MATH_ELEMENT = '(?:math|maction|maligngroup|malignmark|menclose|merror|mfenced|mfrac|mglyph'
    + '|mi|mlabeledtr|mlongdiv|mmultiscripts|mn|mo|mover|mpadded|mphantom|mprescripts|mroot|mrow'
    + '|ms|mscarries|mscarry|msgroup|msline|mspace|msqrt|msrow|mstack|mstyle|msub|msubsup|msup'
    + '|mtable|mtd|mtext|mtr|munder|munderover|none|semantics|annotation|annotation-xml)';
const MATH_TAG = new RegExp(`<\\/?${MATH_ELEMENT}\\b`, 'i');
const MATH_ANY = new RegExp(`<\\/?${MATH_ELEMENT}\\b`, 'i');

function escapeTagsOutsideCode(line) {
    let out = '';
    let i = 0;
    while (i < line.length) {
        if (line[i] === '`') {
            let run = 0;
            while (line[i + run] === '`') run++;
            const ticks = '`'.repeat(run);
            const close = line.indexOf(ticks, i + run);
            if (close !== -1) {
                out += line.slice(i, close + run);
                i = close + run;
                continue;
            }
        }
        if (line[i] === '<' && /[a-zA-Z/!?]/.test(line[i + 1] || '')) out += '&lt;';
        else out += line[i];
        i++;
    }
    return out;
}

function hasRawMathTag(line) {
    let i = 0;
    while (i < line.length) {
        if (line[i] === '`') {
            let run = 0;
            while (line[i + run] === '`') run++;
            const ticks = '`'.repeat(run);
            const close = line.indexOf(ticks, i + run);
            if (close !== -1) {
                i = close + run;
                continue;
            }
        }
        if (line[i] === '<' && MATH_TAG.test(line.slice(i))) return true;
        i++;
    }
    return false;
}

export function neutralizeMathml(markdown) {
    if (!MATH_ANY.test(markdown)) return markdown;
    const lines = markdown.split('\n');
    const out = [];
    let fence = null;
    let inMath = false;
    const listIndents = [];
    const closesMath = (line) => /<\/math\s*>/i.test(line);
    for (const line of lines) {
        const q = stripQuotes(line);
        const relative = relativeContent(q, listIndents);
        if (fence) {
            if (fenceClose(relative, fence)) fence = null;
            out.push(line);
            continue;
        }
        const opened = fenceOpen(relative);
        if (opened) {
            fence = opened;
            out.push(line);
            continue;
        }
        if (!inMath) {
            const marker = /^( {0,3})((?:[-*+]|\d{1,9}[.)]))([ \t]+|$)/.exec(relative);
            if (marker) listIndents.push(listContentIndent(q, marker));
        }
        if (!inMath && hasRawMathTag(line)) inMath = true;
        if (!inMath) {
            out.push(line);
            continue;
        }
        out.push(escapeTagsOutsideCode(line));
        if (closesMath(line) || line.trim() === '') inMath = false;
    }
    return out.join('\n');
}

// Raw html headings inside a line, outside inline code, html comments and
// script/style bodies.
function rawHeadingCount(line, state) {
    let count = 0;
    let i = 0;
    while (i < line.length) {
        if (state.comment) {
            const end = line.indexOf('-->', i);
            if (end === -1) return count;
            state.comment = false;
            i = end + 3;
            continue;
        }
        if (state.raw) {
            const m = new RegExp(`</${state.raw}\\s*>`, 'i').exec(line.slice(i));
            if (!m) return count;
            state.raw = null;
            i += m.index + m[0].length;
            continue;
        }
        if (line[i] === '`') {
            let run = 0;
            while (line[i + run] === '`') run++;
            const ticks = '`'.repeat(run);
            const close = line.indexOf(ticks, i + run);
            if (close !== -1) {
                i = close + run;
                continue;
            }
        }
        if (line.startsWith('<!--', i)) {
            state.comment = true;
            i += 4;
            continue;
        }
        if (line[i] === '<') {
            const raw = /^<(script|style)\b/i.exec(line.slice(i));
            if (raw) {
                state.raw = raw[1].toLowerCase();
                i += raw[0].length;
                continue;
            }
            const h = /^<h[1-6](?=[\s/>])/i.exec(line.slice(i));
            if (h) {
                count++;
                i += h[0].length;
                continue;
            }
        }
        i++;
    }
    return count;
}

const BLOCK_HTML = /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)\b/i;

function htmlBlockKind(content) {
    const s = content.replace(/^ {0,3}/, '');
    if (/^<!--/.test(s)) return { end: /-->/ };
    if (/^<\?/.test(s)) return { end: /\?>/ };
    if (/^<!\[CDATA\[/i.test(s)) return { end: /\]\]>/ };
    if (/^<![A-Za-z]/.test(s)) return { end: />/ };
    const raw = /^<(script|pre|style|textarea)(?:[\s>]|$)/i.exec(s);
    if (raw) return { end: new RegExp(`</${raw[1]}\\s*>`, 'i') };
    if (BLOCK_HTML.test(s)) return { end: null };
    if (/^<\/?[a-zA-Z][\w-]*(?:\s[^<>]*)?\/?>\s*$/.test(s)) return { end: null };
    return null;
}

function headingContent(content) {
    let rest = content;
    const marker = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;
    for (let n = 0; n < 12 && marker.test(rest); n++) rest = rest.replace(marker, '');
    return rest;
}

function listContentIndent(q, marker) {
    const spaces = (marker[3] || '').length;
    const eff = spaces >= 1 && spaces <= 4 ? spaces : 1;
    return q.indent + marker[2].length + eff;
}

function relativeContent(q, listIndents) {
    if (q.content.trim() === '') return q.content;
    while (listIndents.length && q.indent < listIndents[listIndents.length - 1]) listIndents.pop();
    const base = listIndents.length ? listIndents[listIndents.length - 1] : 0;
    return base > 0 && q.indent >= base ? q.content.slice(base) : q.content;
}

// Character offset of each markdown heading line in the same order marked
// renders them: ATX and setext headings (also inside blockquotes and list
// items), and raw <h1>..<h6> tags, skipping fenced code, indented code, html
// comments and html blocks' markdown.
export function sourceHeadingOffsets(markdown) {
    const lines = markdown.split('\n');
    const offsets = [];
    let pos = 0;
    let fence = null;
    let htmlBlock = null;
    let para = null; // { offset, depth, listIndent }
    const listIndents = [];
    const scanState = { comment: false, raw: null };
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const q = stripQuotes(line);
        const relative = relativeContent(q, listIndents);
        if (fence) {
            if (fenceClose(relative, fence)) fence = null;
            pos += line.length + 1;
            para = null;
            continue;
        }
        const opened = fenceOpen(relative);
        if (opened) {
            fence = opened;
            pos += line.length + 1;
            para = null;
            continue;
        }
        const rawCount = rawHeadingCount(line, scanState);
        if (!htmlBlock) htmlBlock = htmlBlockKind(relative);
        if (htmlBlock) {
            for (let n = 0; n < rawCount; n++) offsets.push(pos);
            if (htmlBlock.end ? htmlBlock.end.test(relative) : relative.trim() === '') htmlBlock = null;
            para = null;
            pos += line.length + 1;
            continue;
        }
        const mathLine = MATH_TAG.test(line);
        const marker = /^( {0,3})((?:[-*+]|\d{1,9}[.)]))([ \t]+|$)/.exec(relative);
        const heading = headingContent(relative);
        if (/^ {0,3}#{1,6}(?:[ \t]+|$)/.test(heading)) {
            offsets.push(pos);
            if (!mathLine) for (let n = 0; n < rawCount; n++) offsets.push(pos);
            if (marker) listIndents.push(listContentIndent(q, marker));
            para = null;
            pos += line.length + 1;
            continue;
        }
        if (!mathLine && rawCount > 0) {
            for (let n = 0; n < rawCount; n++) offsets.push(pos);
            if (marker) listIndents.push(listContentIndent(q, marker));
            para = null;
            pos += line.length + 1;
            continue;
        }
        if (relative.trim() === '') {
            para = null;
            pos += line.length + 1;
            continue;
        }
        const setext = /^ {0,3}(?:=+|-+)[ \t]*$/.test(relative);
        if (setext) {
            if (para && q.depth === para.depth
                && (para.listIndent === 0 || q.indent >= para.listIndent)) {
                offsets.push(para.offset);
            }
            para = null;
            pos += line.length + 1;
            continue;
        }
        if (/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})[ \t]*$/.test(relative)) {
            para = null;
            pos += line.length + 1;
            continue;
        }
        if (marker) {
            const contentIndent = listContentIndent(q, marker);
            para = { offset: pos, depth: q.depth, listIndent: contentIndent };
            listIndents.push(contentIndent);
        } else if (para === null) {
            if (/^ */.exec(relative)[0].length < 4) para = { offset: pos, depth: q.depth, listIndent: 0 };
        } else if (q.depth !== para.depth) {
            para = { offset: pos, depth: q.depth, listIndent: 0 };
        }
        pos += line.length + 1;
    }
    return offsets;
}

// Source line indexes of the task list checkboxes marked renders, in render
// order. Skips fenced and indented code, html blocks, and follows list item
// indentation so a nested task is kept while a 4-space indented line outside
// a list is not.
export function taskListLineIndexes(markdown) {
    const lines = markdown.split('\n');
    const indexes = [];
    let fence = null;
    let htmlBlock = null;
    const listIndents = [];
    for (let i = 0; i < lines.length; i++) {
        const q = stripQuotes(lines[i]);
        const relative = relativeContent(q, listIndents);
        if (fence) {
            if (fenceClose(relative, fence)) fence = null;
            continue;
        }
        const opened = fenceOpen(relative);
        if (opened) {
            fence = opened;
            continue;
        }
        if (!htmlBlock) htmlBlock = htmlBlockKind(relative);
        if (htmlBlock) {
            if (htmlBlock.end ? htmlBlock.end.test(relative) : relative.trim() === '') htmlBlock = null;
            continue;
        }
        if (relative.trim() === '') continue;
        const marker = /^( {0,3})((?:[-*+]|\d{1,9}[.)]))([ \t]+|$)/.exec(relative);
        if (!marker) continue;
        const rest = relative.slice(marker[0].length);
        if (/^\[[ xX]\](?:\s|$)/.test(rest)) indexes.push(i);
        listIndents.push(listContentIndent(q, marker));
    }
    return indexes;
}
