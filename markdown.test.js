import test from 'node:test';
import assert from 'node:assert/strict';
import { neutralizeMathml, sourceHeadingOffsets } from './markdown.js';

test('a bare mathml line is shown as text and nothing after it is dropped', () => {
    const line = '<math><mtext><table><mglyph><style><!--</style><img title="--></mglyph><img src=1 onerror=alert(1)>">';
    const md = `# top\n\n${line}\n\nMARKER AFTER MATH\n\n## after\n\nTail text.\n`;
    const out = neutralizeMathml(md);
    assert.match(out, /&lt;math>/);
    assert.doesNotMatch(out, /<math/);
    assert.match(out, /MARKER AFTER MATH/);
    assert.match(out, /\n## after\n/);
    assert.match(out, /Tail text\./);
    assert.equal(out.split('\n').length, md.split('\n').length);
});

test('a multi-line math element is escaped up to its closing tag or blank line', () => {
    const md = '<math>\n<mi>x</mi>\n</math>\n\n<div>after</div>\n';
    const out = neutralizeMathml(md);
    assert.ok(out.includes('&lt;math>'));
    assert.ok(out.includes('&lt;mi>x&lt;/mi>'));
    assert.ok(out.includes('&lt;/math>'));
    assert.ok(out.includes('<div>after</div>'));
});

test('math inside code fences and inline code stays untouched', () => {
    const md = '```html\n<math><mtext></math>\n```\n\ninline `<math><mtext>` here and <kbd>key</kbd>\n';
    assert.equal(neutralizeMathml(md), md);
});

test('ordinary raw html and documents without math are unchanged', () => {
    const md = '# title\n\n<details><summary>more</summary>body</details>\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    assert.equal(neutralizeMathml(md), md);
});

test('heading offsets skip fenced code and include setext and bare headings', () => {
    const md = '# a\n\ntext\n---\n\n```\n# not a heading\n```\n\n## b ##\n\n#\n';
    const out = sourceHeadingOffsets(md);
    assert.deepEqual(out, [
        md.indexOf('# a'),
        md.indexOf('text'),
        md.indexOf('## b'),
        md.lastIndexOf('#'),
    ]);
});
