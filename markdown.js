// Pure markdown prep used by script.js and covered by node --test.

// Raw MathML is not supported and a malformed <math> block can make the browser
// parser swallow every heading and paragraph after it. Escape raw HTML tags on
// any line that opens a <math> element, outside code fences and inline code, so
// the line shows as text and the rest of the document stays.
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
        if (line[i] === '<' && /^<\/?math\b/i.test(line.slice(i))) return true;
        i++;
    }
    return false;
}

export function neutralizeMathml(markdown) {
    if (!/<\/?math\b/i.test(markdown)) return markdown;
    const lines = markdown.split('\n');
    const out = [];
    let fence = null;
    let inMath = false;
    const closesMath = (line) => /<\/math\s*>/i.test(line);
    for (const line of lines) {
        const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fenceMatch) {
            const marker = fenceMatch[1][0];
            if (!fence) fence = marker;
            else if (fence === marker && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null;
            out.push(line);
            continue;
        }
        if (fence) {
            out.push(line);
            continue;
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

// Character offset of each markdown heading line (ATX and setext), skipping
// fenced code blocks, in the same order marked renders them.
export function sourceHeadingOffsets(markdown) {
    const lines = markdown.split('\n');
    const offsets = [];
    let pos = 0;
    let fence = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (fenceMatch) {
            const marker = fenceMatch[1][0];
            if (!fence) fence = marker;
            else if (fence === marker && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null;
            pos += line.length + 1;
            continue;
        }
        if (!fence) {
            if (/^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line)) offsets.push(pos);
            else if (i + 1 < lines.length && line.trim() !== ''
                && !/^ {0,3}(?:[-*+>]|\d+\.)\s/.test(line)
                && /^ {0,3}(?:=+|-+)[ \t]*$/.test(lines[i + 1])) offsets.push(pos);
        }
        pos += line.length + 1;
    }
    return offsets;
}
