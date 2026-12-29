import { showToast, initSidebar, initDrawer, initCodeCopy, initTables, initScrollFade, initTabs } from './ui.js';
import {
    resolveTab, saveDocument as persistDocument, touchTabLease, releaseLease, backfillMtimes,
} from './store.js';
import { sourceHeadingOffsets } from './markdown.js';
import { initTyping } from './typing.js';
import { difference } from './session.js';

(() => {
    'use strict';

    const $ = (sel) => document.querySelector(sel);
    const storage = {
        get(k) {
            try { return localStorage.getItem(k); } catch { return null; }
        },
        set(k, v) {
            try { localStorage.setItem(k, v); return true; } catch { return false; }
        },
        remove(k) {
            try { localStorage.removeItem(k); return true; } catch { return false; }
        },
        keys() {
            try {
                const keys = [];
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key !== null) keys.push(key);
                }
                return keys;
            } catch { return []; }
        },
        available() {
            try { void localStorage.length; return true; } catch { return false; }
        },
    };

    /* ---------- app ---------- */
    const input = $('#markdownInput');
    const preview = $('#previewContent');
    const previewBody = $('#previewBody');
    const previewPane = $('#previewPane');
    const inputPane = $('#inputPane');
    const resizer = $('#resizer');
    const editorContainer = $('#editorContainer');
    const modeBtns = Array.from(document.querySelectorAll('.tabs-boxed-wrap[aria-label="view mode"] .tab-box'));
    const widthWrap = $('.width-box');
    const widthBtns = Array.from(widthWrap.querySelectorAll('.tab-box'));
    const scrollSyncBtn = $('#scrollSyncBtn');
    const copyMdBtn = $('#copyMdBtn');
    const downloadMdBtn = $('#downloadMdBtn');
    const tocContent = $('#tocContent');
    const sidebarEl = $('#sidebar');
    const tocTip = $('#tocTip');
    const scrollToTopBtn = $('#scrollToTop');
    const titleInput = $('#titleInput');
    const editorHighlight = $('#editorHighlight');
    const editorHighlightCode = $('#editorHighlightCode');
    const editorHighlightWrap = $('.editor-highlight-wrap');
    const wordCountEl = $('#wordCount');
    const pageIds = new Set(['notSaved', 'notSavedDownload']);
    document.querySelectorAll('[id]').forEach((el) => pageIds.add(el.id));

    const DEFAULT_MARKDOWN = `# markdown goes here~

## some stuff you can do
- **bold** and *italic* text
- [links](https://example.com)
- \`code\` and blocks
- > quotes, tables, lists

\`\`\`js
// syntax highlighting works
const editor = 'pretty neat';
console.log(editor);
\`\`\`

just start typing :3`;

    /* ---------- persistence ---------- */
    const session = {
        get(k) {
            try { return sessionStorage.getItem(k); } catch { return null; }
        },
        set(k, v) {
            try { sessionStorage.setItem(k, v); } catch { /* private mode */ }
        },
    };
    const winStore = {
        get() {
            try { return window.name || ''; } catch { return ''; }
        },
        set(v) {
            try { window.name = v; } catch { /* unavailable */ }
        },
    };
    const tabToken = Math.random().toString(36).slice(2, 11) + Math.random().toString(36).slice(2, 11);
    const makeTabId = () => 'tab_' + Math.random().toString(36).slice(2, 11) + '_' + Date.now();
    const toastStackEl = $('#toast-stack');
    let tab = resolveTab({ storage, session, win: winStore, now: Date.now(), token: tabToken, makeId: makeTabId });
    backfillMtimes(storage, Date.now());
    let dirty = false;
    const leaseTimer = setInterval(() => {
        tab = touchTabLease({ storage, state: tab, now: Date.now(), token: tabToken, makeId: makeTabId });
    }, 20000);

    let notSavedEl = null;
    const SAVE_ERROR = 'storage is full or blocked';
    function showNotSaved() {
        if (!notSavedEl) {
            notSavedEl = document.createElement('div');
            notSavedEl.className = 'toast';
            notSavedEl.id = 'notSaved';
            notSavedEl.setAttribute('role', 'alert');
            notSavedEl.innerHTML = `<div class="toast-icon" style="color:var(--danger)"><svg aria-hidden="true"><use href="#i-error"/></svg></div>
                <div class="toast-body">
                    <div class="toast-title"></div>
                    <div class="toast-msg"></div>
                    <button class="btn btn-sm btn-secondary" type="button" id="notSavedDownload"></button>
                </div>`;
            notSavedEl.querySelector('.toast-title').textContent = 'not saved';
            notSavedEl.querySelector('.toast-msg').textContent = SAVE_ERROR;
            const btn = notSavedEl.querySelector('#notSavedDownload');
            btn.textContent = 'download';
            btn.addEventListener('click', () => downloadMdBtn.click());
            toastStackEl.appendChild(notSavedEl);
        }
        notSavedEl.hidden = false;
    }
    function clearNotSaved() {
        if (!notSavedEl) return;
        notSavedEl.remove();
        notSavedEl = null;
    }
    function setSaveState(ok) {
        if (ok) clearNotSaved(); else showNotSaved();
    }
    function saveDocument() {
        const result = persistDocument({
            storage, session, win: winStore, state: tab,
            text: typing?.text ?? input.value, title: titleInput.value, now: Date.now(),
            token: tabToken, makeId: makeTabId,
        });
        tab = result.state;
        if (result.ok) dirty = false;
        setSaveState(result.ok);
        return result.ok;
    }
    if (!storage.available() || !tab.storageOk || tab.unsaved) setSaveState(false);

    const saved = tab.sourceId ? storage.get(`meowmd_content_${tab.sourceId}`) : null;
    if (saved !== null && saved !== undefined) {
        input.value = saved;
    } else {
        input.value = DEFAULT_MARKDOWN;
    }

    const savedTitle = tab.sourceId ? storage.get(`meowmd_title_${tab.sourceId}`) : null;
    if (savedTitle) titleInput.value = savedTitle;

    titleInput.addEventListener('input', () => {
        dirty = true;
        updateDocumentTitle();
        saveDocument();
    });

    function updateDocumentTitle() {
        const custom = titleInput.value.trim();
        if (custom) {
            document.title = `${custom} - meowmd`;
            return;
        }
        const heading = Array.from(previewBody.querySelectorAll('h1, h2, h3, h4, h5, h6'))
            .find((h) => h.textContent.trim());
        const headingText = heading ? heading.textContent.trim() : '';
        document.title = headingText ? `${headingText} - meowmd` : 'meowmd - a tiny markdown viewer + editor';
    }

    let counted = '';
    let words = 0;
    let countPending = false;
    function scheduleCount(change) {
        if (!wordCountEl || countPending) return;
        const text = typing?.text ?? input.value;
        if (text.length < 512 * 1024) return updateWordCount(change);
        // Only reuse the patch if no other key landed before paint.
        countPending = true;
        requestAnimationFrame(() => setTimeout(() => {
            countPending = false;
            updateWordCount(text === typing?.text ? change : null);
        }));
    }
    function updateWordCount(change) {
        if (!wordCountEl) return;
        const text = typing?.text ?? input.value;
        const { at, end } = change || difference(counted, text);
        // Only runs touching the edit can split or join. One character on each
        // side counts the same cut-off runs before and after the change.
        const start = Math.max(0, at - 1);
        const runs = (part) => part.match(/\S+/g)?.length || 0;
        words += runs(text.slice(start, end + 1 + text.length - counted.length)) - runs(counted.slice(start, end + 1));
        counted = text;
        const chars = text.length;
        wordCountEl.textContent = `${words} ${words === 1 ? 'word' : 'words'} · ${chars} ${chars === 1 ? 'char' : 'chars'}`;
    }

    let typing = null;
    let autosaveTimer = null;
    function flushAutosave(leaving = false) {
        if (leaving) typing?.flush();
        clearTimeout(autosaveTimer);
        autosaveTimer = null;
        if (dirty) saveDocument();
    }
    let renderTimer = null;
    // Colouring the source takes longer than a key press may, so it waits longer
    // while the typing is in the preview.
    function scheduleRender() {
        clearTimeout(renderTimer);
        const delay = typing?.open ? 1000 : input.value.length > 200000 ? 400 : 150;
        renderTimer = setTimeout(() => {
            renderTimer = null;
            renderPreview();
            renderEditorHighlight();
            syncEditorHighlightScroll();
        }, delay);
    }
    function textChanged(change) {
        dirty = true;
        markEditorStale();
        scheduleCount(change);
        scheduleRender();
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => {
            autosaveTimer = null;
            if (dirty) saveDocument();
        }, 800);
    }
    window.addEventListener('beforeunload', (e) => {
        flushAutosave(true);
        if (dirty) e.preventDefault();
    });
    window.addEventListener('pagehide', (e) => {
        flushAutosave(true);
        if (!e.persisted) {
            clearInterval(leaseTimer);
            releaseLease(storage, tab.id, tabToken);
        }
    });
    window.addEventListener('pageshow', (e) => {
        if (e.persisted) tab = touchTabLease({ storage, state: tab, now: Date.now(), token: tabToken, makeId: makeTabId });
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') flushAutosave();
    });

    // What the preview, a shortcut or a dropped file changes, in the editor. Undo
    // is typing.js's: the browser's own knows nothing of these.
    function writeEditor({ at, end, text }) {
        const { scrollTop } = input;
        input.setRangeText(text, at, end, 'preserve');
        input.scrollTop = scrollTop;
        textChanged({ at, end });
    }
    function setInputRange(text, start, end, selStart, selEnd) {
        typing.replace(start, end, text, selStart, selEnd);
        input.setSelectionRange(selStart, selEnd);
        if (editorContainer.dataset.mode !== 'preview') input.focus();
    }

    // An unfinished word is part of the pane only once it is settled.
    function settledSelection() {
        typing.settle();
        const { selectionStart: start, selectionEnd: end, value } = input;
        return { start, end, selected: value.slice(start, end) };
    }

    function wrapSelection(before, after, placeholder) {
        const { start, end, selected } = settledSelection();
        if (selected) {
            setInputRange(before + selected + after, start, end,
                start + before.length, start + before.length + selected.length);
        } else {
            setInputRange(before + placeholder + after, start, end,
                start + before.length, start + before.length + placeholder.length);
        }
    }

    function applyLink() {
        const { start, end, selected } = settledSelection();
        if (selected) {
            setInputRange(`[${selected}](url)`, start, end, start + 1, start + 1 + selected.length);
        } else {
            setInputRange('[text](url)', start, end, start + 7, start + 10);
        }
    }

    function applyInlineCode() {
        const { start, end, selected } = settledSelection();
        if (selected && selected.includes('\n')) {
            setInputRange('```\n' + selected + '\n```', start, end,
                start + 4, start + 4 + selected.length);
        } else if (selected) {
            setInputRange('`' + selected + '`', start, end, start + 1, start + 1 + selected.length);
        } else {
            setInputRange('`code`', start, end, start + 1, start + 5);
        }
    }

    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            if (saveDocument()) {
                showToast('success', 'saved', 'autosaved to this browser');
            } else {
                showToast('danger', 'not saved', SAVE_ERROR);
            }
            return;
        }
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.keyCode === 229 || document.activeElement !== input) return;
        const k = e.key.toLowerCase();
        if (k === 'b') {
            e.preventDefault();
            wrapSelection('**', '**', 'text');
        } else if (k === 'i') {
            e.preventDefault();
            wrapSelection('*', '*', 'text');
        } else if (k === 'k') {
            e.preventDefault();
            applyLink();
        } else if (e.key === '`' || e.code === 'Backquote') {
            e.preventDefault();
            applyInlineCode();
        }
    });

    /* ---------- editor highlight ---------- */
    const HIGHLIGHT_MAX_CHARS = 80000;
    const HIGHLIGHT_MAX_LINE = 2000;
    let highlightPending = false;
    let highlightSkipped = false;
    function highlightAllowed() {
        const value = input.value;
        if (value.length > HIGHLIGHT_MAX_CHARS) return false;
        let start = 0;
        while (start < value.length) {
            const end = value.indexOf('\n', start);
            const lineEnd = end === -1 ? value.length : end;
            if (lineEnd - start > HIGHLIGHT_MAX_LINE) return false;
            if (end === -1) break;
            start = end + 1;
        }
        return true;
    }
    function markEditorStale() {
        highlightPending = true;
        editorHighlightWrap.classList.add('no-highlight');
    }
    function renderEditorHighlight() {
        // The browser's mark on an unfinished word would cover it in a copy that lies behind.
        if (editorContainer.dataset.mode === 'preview' || typing?.composing === input) {
            highlightPending = true;
            return;
        }
        if (!editorHighlightCode || !window.Prism || !Prism.languages.markdown) {
            highlightSkipped = true;
            highlightPending = false;
            editorHighlightWrap.classList.add('no-highlight');
            return;
        }
        if (!highlightAllowed()) {
            highlightSkipped = true;
            highlightPending = false;
            editorHighlightWrap.classList.add('no-highlight');
            editorHighlightCode.textContent = '';
            return;
        }
        highlightSkipped = false;
        highlightPending = false;
        let html;
        try {
            html = Prism.highlight(input.value, Prism.languages.markdown, 'markdown');
        } catch {
            html = escapeHtml(input.value);
        }
        editorHighlightCode.innerHTML = html;
        editorHighlightWrap.classList.remove('no-highlight');
        syncEditorHighlightScroll();
    }

    function syncEditorHighlightScroll() {
        if (!editorHighlight || highlightSkipped) return;
        editorHighlight.scrollTop = input.scrollTop;
        editorHighlight.scrollLeft = input.scrollLeft;
    }

    input.addEventListener('scroll', syncEditorHighlightScroll, { passive: true });
    const themeToggleBtn = document.querySelector('[data-theme-toggle]');
    const themeTip = $('#tip-theme');
    function updateThemeTooltip() {
        if (!themeToggleBtn || !themeTip) return;
        const label = themeToggleBtn.getAttribute('aria-label');
        if (label) themeTip.textContent = label.charAt(0).toLowerCase() + label.slice(1);
    }
    updateThemeTooltip();
    const themeObserver = new MutationObserver(() => {
        renderEditorHighlight();
        renderMermaidOnThemeChange();
        updateThemeTooltip();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    /* ---------- rendering ---------- */
    const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    const collapsedBlocks = new Set();

    const LANGUAGE_ALIASES = {
        'objective-c': 'objectivec',
        'vbnet': 'visual-basic',
        'vb.net': 'visual-basic',
    };
    function normalizeLanguage(lang) {
        if (!lang) return 'text';
        const l = lang.toLowerCase()
            .replace(/^language-/, '')
            .replace(/\b#/g, 'sharp')
            .replace(/\b\+\+/g, 'pp');
        return LANGUAGE_ALIASES[l] || l;
    }
    function aliasLanguage(alias, target) {
        if (window.Prism && Prism.languages[target]) {
            Prism.languages[alias] = Prism.languages[target];
        }
    }

    function processCodeBlocks(html) {
        return html.replace(/<pre( data-piece="[\w:-]+")?><code(?: class="language-([\w+#.-]+)")?>([\s\S]*?)<\/code><\/pre>/g,
            (match, piece, lang, codeHtml) => {
                const language = normalizeLanguage(lang);
                const raw = decodeHtml(codeHtml);
                const text = escapeHtml(raw);
                const collapsed = collapsedBlocks.has(raw);
                return `<div class="code-block"${piece || ''}>
                    <button class="code-head" type="button" aria-expanded="${!collapsed}"
                        aria-label="${collapsed ? 'expand' : 'collapse'} code block (${language})">
                        <svg class="collapse-arrow" aria-hidden="true"><use href="#i-chevron-down"/></svg>
                        <span class="language-label">${language}</span>
                    </button>
                    <div class="code-body code-content" data-raw="${text}"${collapsed ? ' hidden' : ''}>
                        <button class="code-copy" type="button" aria-label="copy code">
                            <svg class="icon-copy" aria-hidden="true"><use href="#i-copy"/></svg>
                            <svg class="icon-check" hidden aria-hidden="true"><use href="#i-check"/></svg>
                        </button>
                        <pre><code class="language-${language}">${text}</code></pre>
                    </div>
                </div>`;
            });
    }

    function decodeHtml(s) {
        const el = document.createElement('span');
        return s.replace(/&(#\d+|#x[\da-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (ent) => {
            el.innerHTML = ent;
            return el.textContent;
        });
    }

    function enableScroll(el) {
        el.dataset.scrollFade = '';
        el.tabIndex = 0;
    }

    function wrapTables(root) {
        root.querySelectorAll('table').forEach((table) => {
            if (table.closest('.table-wrap')) return;
            const wrap = document.createElement('div');
            wrap.className = 'table-wrap';
            table.parentNode.insertBefore(wrap, table);
            wrap.appendChild(table);
        });
    }

    const FORBIDDEN_TAGS = [
        'style', 'form', 'button', 'select', 'textarea', 'option', 'optgroup',
        'fieldset', 'legend', 'label', 'output', 'progress', 'meter', 'dialog',
        'marquee', 'video', 'audio', 'source', 'track',
    ];
    if (window.DOMPurify) {
        DOMPurify.addHook('uponSanitizeElement', (node, data) => {
            if ((data.tagName || '').toLowerCase() !== 'input') return;
            const type = (node.getAttribute('type') || '').toLowerCase();
            const isTaskCheckbox = type === 'checkbox' && node.hasAttribute('disabled') && node.closest && node.closest('li');
            if (!isTaskCheckbox && node.parentNode) node.parentNode.removeChild(node);
        });
    }

    const safeHtml = (html) => processCodeBlocks(DOMPurify.sanitize(html, { FORBID_TAGS: FORBIDDEN_TAGS, FORBID_ATTR: ['style'] }));

    function renderPreview() {
        if (typeof marked === 'undefined' || typeof DOMPurify === 'undefined') {
            previewBody.innerHTML = '<p>editor libraries failed to load. hard refresh?</p>';
            return;
        }
        typing.render();
        syncEmptyNote();
    }

    function syncEmptyNote() {
        $('#emptyPreview').hidden = input.value.trim() !== '';
    }

    // Finishes new blocks before they come into the page.
    function dressBlocks(root) {
        wrapTables(root);
        root.querySelectorAll('.table-wrap, pre').forEach(enableScroll);
        if (window.Prism) {
            root.querySelectorAll('pre code[class*="language-"]').forEach((block) => {
                if (block.classList.contains('language-mermaid')) return;
                Prism.highlightElement(block);
            });
        }
        buildCallouts(root);
    }

    function blocksDrawn(blocks) {
        protectPageIds();
        initTables();
        initScrollFade();
        renderMermaidBlocks(blocks);
        initCodeCopy();
        if (outlined) scheduleOutline(); else drawOutline();
    }

    // The contents follow the typing once it rests: a key press has no time for them.
    let outlineTimer = 0;
    let outlined = false;
    function scheduleOutline() {
        clearTimeout(outlineTimer);
        outlineTimer = setTimeout(drawOutline, typing.open ? 300 : 50);
    }
    function drawOutline() {
        outlined = true;
        outlineTimer = 0;
        buildToc();
        updateDocumentTitle();
    }

    const startTyping = () => initTyping({
        marked: window.marked, input, preview, body: previewBody, safeHtml,
        dress: dressBlocks,
        onDrawn: blocksDrawn,
        onInput: () => textChanged(),
        onText: writeEditor,
        onUnread() { previewBody.innerHTML = '<p>could not parse markdown.</p>'; },
        onTyped(kind) {
            syncEmptyNote();
            if (kind === 'head' || outlineTimer) scheduleOutline();
        },
    });

    function buildCallouts(root) {
        const types = {
            NOTE: ['info', 'Note'],
            TIP: ['success', 'Tip'],
            IMPORTANT: ['info', 'Important'],
            WARNING: ['warning', 'Warning'],
            CAUTION: ['danger', 'Caution'],
        };
        root.querySelectorAll('blockquote').forEach((bq) => {
            const first = bq.firstElementChild;
            if (!first || first.tagName !== 'P') return;
            const own = first.firstElementChild?.matches('[data-piece]') ? first.firstElementChild : first;
            const textNode = own.firstChild;
            if (!textNode || textNode.nodeType !== Node.TEXT_NODE) return;
            const m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]/i.exec(textNode.textContent);
            if (!m) return;
            const [semantic, label] = types[m[1].toUpperCase()];
            const rest = textNode.textContent.slice(m[0].length).replace(/^\s+/, '');
            if (rest) {
                textNode.textContent = rest;
            } else {
                textNode.remove();
            }
            const callout = document.createElement('div');
            callout.className = `callout callout-${semantic}`;
            const glyph = { info: 'i-info', success: 'i-success', warning: 'i-warning', danger: 'i-error' }[semantic] || 'i-info';
            const icon = document.createElement('span');
            icon.className = 'callout-icon';
            icon.innerHTML = `<svg aria-hidden="true"><use href="#${glyph}"/></svg>`;
            const panel = document.createElement('div');
            panel.className = 'callout-text';
            const title = document.createElement('div');
            title.className = 'callout-title';
            title.textContent = label;
            const body = document.createElement('div');
            body.className = 'callout-body';
            while (bq.firstChild) body.appendChild(bq.firstChild);
            panel.appendChild(title);
            panel.appendChild(body);
            callout.appendChild(icon);
            callout.appendChild(panel);
            bq.replaceWith(callout);
        });
    }

    function slugifyHeading(text) {
        return text.toLowerCase().trim()
            .replace(/[^\p{L}\p{N}\s-]/gu, '')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    function addHeadingAnchor(heading) {
        if (heading.querySelector('.heading-anchor')) return;
        const btn = document.createElement('button');
        btn.className = 'btn btn-icon btn-sm heading-anchor';
        btn.type = 'button';
        btn.setAttribute('aria-label', 'copy link to this heading');
        btn.innerHTML = '<svg aria-hidden="true"><use href="#i-copy"/></svg>';
        btn.addEventListener('click', () => {
            const anchor = location.href.split('#')[0] + '#' + heading.id;
            copyText(anchor).then(() => {
                showToast('success', 'link copied', '#' + heading.id);
            }, () => {
                showToast('danger', 'copy failed', 'clipboard access was denied');
            });
        });
        heading.appendChild(btn);
    }

    const fileTools = $('#fileTools');
    const fileToggle = $('#fileToggle');
    const narrow = matchMedia('(max-width: 768px)');
    const title = $('.document-title');
    const actions = $('.file-tools');
    function layoutTools() {
        if (narrow.matches) fileTools.append(title, actions);
        else {
            if (fileToggle.getAttribute('aria-expanded') === 'true') fileToggle.click();
            $('.document-tools').append(title);
            fileTools.after(actions);
        }
    }
    narrow.addEventListener('change', layoutTools);
    layoutTools();
    fileToggle.addEventListener('click', () => {
        if (fileToggle.getAttribute('aria-expanded') === 'true') {
            fileTools.querySelector('[aria-current], input, button')?.focus();
        }
    });
    fileTools.addEventListener('focusout', (event) => {
        if (event.relatedTarget && !fileTools.contains(event.relatedTarget)
            && event.relatedTarget !== fileToggle && fileToggle.getAttribute('aria-expanded') === 'true') fileToggle.click();
    });

    let tocItems = [];

    function editorMirror(cs) {
        const mirror = document.createElement('div');
        mirror.style.cssText = 'position:fixed;top:0;left:-9999px;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;box-sizing:border-box;';
        for (const prop of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight',
            'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
            'tabSize', 'fontVariantLigatures', 'overflowWrap']) mirror.style[prop] = cs[prop];
        mirror.style.width = input.clientWidth + 'px';
        return mirror;
    }
    function scrollEditorToOffset(offset, inset) {
        const cs = getComputedStyle(input);
        const mirror = editorMirror(cs);
        mirror.appendChild(document.createTextNode(input.value.slice(0, offset)));
        const marker = document.createElement('span');
        const ch = input.value.charAt(offset);
        marker.textContent = ch && ch !== '\n' ? ch : '\u200b';
        mirror.appendChild(marker);
        document.body.appendChild(mirror);
        const top = marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
        mirror.remove();
        input.scrollTop = Math.max(0, top - (inset ?? parseFloat(cs.paddingTop)));
    }
    let headingLayout = null;
    function markdownLayout() {
        const text = input.value, width = input.clientWidth;
        if (headingLayout?.text === text && headingLayout.width === width) return headingLayout;
        const cs = getComputedStyle(input), mirror = editorMirror(cs);
        const node = document.createTextNode(text + 'x\nx');
        mirror.appendChild(node);
        document.body.appendChild(mirror);
        const base = mirror.getBoundingClientRect().top, range = document.createRange();
        const topAt = (at) => { range.setStart(node, at); range.setEnd(node, at + 1); return range.getBoundingClientRect().top - base; };
        const offsets = sourceHeadingOffsets(text), tops = offsets.map(topAt);
        const lineHeight = topAt(text.length + 2) - topAt(text.length);
        mirror.remove();
        return (headingLayout = { text, width, offsets, tops, lineHeight });
    }
    function editorTop() {
        if (!input.value) return { offset: 0, y: 0 };
        const cs = getComputedStyle(input);
        const mirror = editorMirror(cs);
        const text = document.createTextNode(input.value);
        mirror.appendChild(text);
        document.body.appendChild(mirror);
        const base = mirror.getBoundingClientRect().top;
        const target = input.scrollTop;
        let lo = 0;
        let hi = input.value.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            const range = document.createRange();
            range.setStart(text, mid);
            range.setEnd(text, mid + 1);
            if (range.getBoundingClientRect().top - base >= target - 1) hi = mid;
            else lo = mid + 1;
        }
        const range = document.createRange();
        range.setStart(text, lo); range.setEnd(text, lo + 1);
        const y = range.getBoundingClientRect().top - base - target;
        mirror.remove();
        return { offset: lo, y };
    }

    function previewPlace() {
        const top = preview.getBoundingClientRect().top;
        const block = [...previewBody.children].find(el => el.getBoundingClientRect().bottom > top);
        return block && { block, inset: block.getBoundingClientRect().top - top };
    }
    function restorePreviewPlace(place) {
        if (!place?.block?.isConnected) return;
        preview.scrollTop += place.block.getBoundingClientRect().top - preview.getBoundingClientRect().top - place.inset;
    }
    function captureReading() {
        return editorContainer.dataset.mode === 'markdown'
            ? { editorTop: editorTop() }
            : previewPlace();
    }
    function restoreReading(place) {
        if (place?.editorTop !== undefined) scrollEditorToOffset(place.editorTop.offset, place.editorTop.y);
        else restorePreviewPlace(place);
    }
    let readingRaf = 0;
    let readingTimer = 0;
    function holdReading(place, ms) {
        if (!place) return;
        cancelAnimationFrame(readingRaf);
        clearTimeout(readingTimer);
        restoreReading(place);
        if (place.editorTop !== undefined && input.value.length > 80000) {
            readingTimer = setTimeout(() => { restoreReading(place); scheduleTocActive(); }, ms);
            return;
        }
        const until = performance.now() + ms;
        const read = () => (place.editorTop !== undefined ? input.scrollTop : preview.scrollTop);
        let expected = read();
        const tick = () => {
            if (Math.abs(read() - expected) > 2) { readingRaf = 0; scheduleTocActive(); return; }
            restoreReading(place);
            expected = read();
            readingRaf = performance.now() < until ? requestAnimationFrame(tick) : 0;
            if (!readingRaf) scheduleTocActive();
        };
        readingRaf = requestAnimationFrame(tick);
    }
    function transitionMs(el) {
        const raw = getComputedStyle(el).transitionDuration.split(',')[0].trim();
        const value = parseFloat(raw) || 0;
        return (raw.endsWith('ms') ? value : value * 1000) + 60;
    }

    function activeTocItem() {
        if (editorContainer.dataset.mode === 'markdown') {
            const layout = markdownLayout();
            const scrollable = input.scrollHeight > input.clientHeight + 2;
            if (scrollable && input.scrollTop + input.clientHeight >= input.scrollHeight - 2) return tocItems[tocItems.length - 1];
            const edge = input.scrollTop - 1 + layout.lineHeight;
            return tocItems.findLast((item) => layout.tops[item.index] !== undefined && layout.tops[item.index] < edge) || tocItems[0];
        }
        const cs = getComputedStyle(preview);
        const top = preview.getBoundingClientRect().top
            + (parseFloat(cs.scrollPaddingTop) || 0)
            + (parseFloat(getComputedStyle(tocItems[0].el).scrollMarginTop) || 0) + 2;
        const scrollable = preview.scrollHeight > preview.clientHeight + 2;
        const atBottom = scrollable
            && preview.scrollTop + preview.clientHeight >= preview.scrollHeight - 2;
        return atBottom
            ? tocItems[tocItems.length - 1]
            : tocItems.findLast(item => item.el.getBoundingClientRect().top <= top) || tocItems[0];
    }
    function keepActiveInView(active) {
        const link = active?.link || tocContent.querySelector('.nav-item.active');
        const box = sidebarEl.querySelector('.sidebar-nav');
        if (!box || !link || box.scrollHeight <= box.clientHeight) return;
        const row = link.getBoundingClientRect(), bound = box.getBoundingClientRect();
        if (row.top < bound.top) box.scrollTop -= bound.top - row.top;
        else if (row.bottom > bound.bottom) box.scrollTop += row.bottom - bound.bottom;
    }
    function updateTocActive() {
        if (!tocItems.length) return;
        const active = activeTocItem();
        const current = tocContent.querySelector('.nav-item.active');
        if (current === active?.link) return;
        if (active) keepActiveInView(active);
        if (current) {
            current.classList.remove('active');
            current.removeAttribute('aria-current');
        }
        if (active) {
            active.link.classList.add('active');
            active.link.setAttribute('aria-current', 'true');
        }
    }
    new ResizeObserver(() => keepActiveInView()).observe(sidebarEl.querySelector('.sidebar-nav'));
    let foldPlace = null;
    let autoFold = false;
    sidebarEl.addEventListener('click', (event) => { if (event.target.closest('.sidebar-collapse')) foldPlace = captureReading(); }, true);
    sidebarEl.addEventListener('click', (event) => {
        if (!event.target.closest('.sidebar-collapse')) return;
        const folded = sidebarEl.classList.contains('rail');
        if (!autoFold) storage.set('meowmd_contents', folded ? 'folded' : 'open');
        document.documentElement.dataset.contents = folded ? 'folded' : 'open';
        updateTocActive();
        if (foldPlace) holdReading(foldPlace, transitionMs(sidebarEl));
        foldPlace = null;
    });
    const foldedRange = matchMedia('(min-width: 769px) and (max-width: 1023px)'), wideRange = matchMedia('(min-width: 1024px)');
    function applyWidthDefault() {
        const stored = storage.get('meowmd_contents');
        if (stored === 'open' || stored === 'folded' || foldedRange.matches === sidebarEl.classList.contains('rail')) return;
        autoFold = true;
        sidebarEl.querySelector('.sidebar-collapse').click();
        autoFold = false;
    }
    for (const range of [foldedRange, wideRange]) range.addEventListener('change', applyWidthDefault);

    let tipRow = null;
    let tipTimer = 0;
    let tipHold = 0;
    let tocPointer = '';
    function hideTocTip() {
        clearTimeout(tipTimer);
        tipRow?.removeAttribute('aria-describedby');
        tipRow = null;
        tipHold = 0;
        if (tocTip) tocTip.hidden = true;
    }
    function tipWanted(row) {
        if (sidebarEl.classList.contains('rail') && !narrow.matches) return true;
        const label = row.querySelector('.truncate');
        return !!label && label.scrollWidth > label.clientWidth + 1;
    }
    function showTocTip() {
        if (!tipRow || !tipRow.isConnected || !tipWanted(tipRow)) return hideTocTip();
        const r = tipRow.getBoundingClientRect();
        const label = tipRow.querySelector('.truncate');
        tocTip.textContent = label ? label.textContent : '';
        tocTip.hidden = false;
        const { offsetWidth: w, offsetHeight: h } = tocTip;
        // Beside the column it covers no other row; a drawer can leave no room there.
        const beside = sidebarEl.getBoundingClientRect().right + 8;
        const fits = beside + w <= innerWidth - 8;
        const below = !fits && r.top - 8 - h < 8;
        tocTip.classList.toggle('below', below);
        const top = fits ? Math.max(8, Math.min(r.top + r.height / 2 - h / 2, innerHeight - 8 - h)) : below ? r.bottom + 8 : r.top - 8 - h;
        const left = fits ? beside : Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - 8 - w));
        tocTip.style.left = Math.round(left) + 'px';
        tocTip.style.top = Math.round(top) + 'px';
        tipRow.setAttribute('aria-describedby', 'tocTip');
    }
    function showTapTip(row) {
        hideTocTip();
        tipRow = row;
        showTocTip();
        tipHold = performance.now() + 2000; tipTimer = setTimeout(hideTocTip, 2000);
    }
    tocContent.addEventListener('pointerover', (event) => {
        tocPointer = event.pointerType;
        const row = event.pointerType === 'mouse' ? event.target.closest('.nav-item') : null;
        if (!row || row === tipRow) return;
        hideTocTip();
        if (tipWanted(row)) { tipRow = row; tipTimer = setTimeout(showTocTip, 300); }
    });
    tocContent.addEventListener('pointerout', (event) => {
        const row = event.target.closest('.nav-item');
        if (!row || row !== tipRow || (event.relatedTarget && row.contains(event.relatedTarget))) return;
        hideTocTip();
    });
    tocContent.addEventListener('focusin', (event) => {
        const row = event.target.closest('.nav-item');
        if (!row || !row.matches(':focus-visible')) return;
        hideTocTip(); tipRow = row; showTocTip();
    });
    tocContent.addEventListener('focusout', (event) => { if (event.target.closest('.nav-item') === tipRow) hideTocTip(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideTocTip(); });
    document.addEventListener('pointerdown', (event) => { if (!sidebarEl.contains(event.target)) hideTocTip(); }, true);
    addEventListener('scroll', () => { if (performance.now() >= tipHold) hideTocTip(); }, true);
    addEventListener('resize', hideTocTip);

    function protectPageIds() {
        const used = new Set(pageIds);
        previewBody.querySelectorAll('[id]').forEach((el) => used.add(el.id));
        const renamed = new Map();
        previewBody.querySelectorAll('[id]').forEach((el) => {
            const old = el.id;
            if (!pageIds.has(old)) return;
            let n = 1;
            let next = `${old}-${n}`;
            while (used.has(next)) next = `${old}-${++n}`;
            used.add(next);
            el.id = next;
            if (!renamed.has(old)) renamed.set(old, next);
        });
        if (renamed.size) {
            previewBody.querySelectorAll('a[href^="#"]').forEach((a) => {
                const target = renamed.get(a.getAttribute('href').slice(1));
                if (target) a.setAttribute('href', '#' + target);
            });
        }
    }

    const slugged = new WeakSet();
    function buildToc() {
        const allHeadings = Array.from(previewBody.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        const headings = allHeadings.filter((h) => !h.closest('section.footnotes'));
        const items = [];
        // A heading that stayed on the page is named anew, as a reload would.
        headings.forEach((h) => { if (slugged.has(h)) h.removeAttribute('id'); });

        tocItems = items;
        if (headings.length === 0) {
            tocContent.innerHTML = '<p class="toc-empty">start typing to see headings...</p>';
            hideTocTip();
            updateTocActive();
            return;
        }

        const usedIds = new Set(pageIds);
        previewBody.querySelectorAll('[id]').forEach((el) => usedIds.add(el.id));
        headings.forEach((heading) => {
            const index = allHeadings.indexOf(heading);
            const text = heading.textContent.trim();
            if (!text) return;
            if (!heading.id) {
                const base = slugifyHeading(text) || 'section';
                let id = base;
                let n = 1;
                while (usedIds.has(id)) id = `${base}-${n++}`;
                heading.id = id;
                slugged.add(heading);
            }
            usedIds.add(heading.id);
            const level = parseInt(heading.tagName.charAt(1), 10);
            addHeadingAnchor(heading);
            const btn = document.createElement('button');
            btn.className = `nav-item toc-level-${level}`;
            btn.type = 'button';
            const span = document.createElement('span');
            span.className = 'truncate';
            span.textContent = text;
            btn.appendChild(span);
            const click = (event) => {
                if (editorContainer.dataset.mode === 'markdown') {
                    const offset = markdownLayout().offsets[index];
                    if (offset === undefined) console.warn(`meowmd: no source heading for "${text}"`);
                    else scrollEditorToOffset(offset);
                    input.focus({ preventScroll: true });
                } else {
                    preview.focus({ preventScroll: true });
                    heading.scrollIntoView({ block: 'start' });
                }
                updateTocActive();
                if ((event.pointerType || tocPointer) === 'touch' && sidebarEl.classList.contains('rail') && !narrow.matches) showTapTip(btn);
            };
            items.push({ el: heading, link: btn, level, index, click });
        });

        tocContent.innerHTML = '';
        items.forEach((it) => tocContent.appendChild(it.link));

        hideTocTip();
        initSidebar();
        initDrawer();
        items.forEach((it) => it.link.addEventListener('click', it.click));
        updateTocActive();
    }

    let tocScrollQueued = false;
    function scheduleTocActive() {
        if (tocScrollQueued) return;
        tocScrollQueued = true;
        requestAnimationFrame(() => {
            tocScrollQueued = false;
            if (tocItems.length) updateTocActive();
        });
    }
    preview.addEventListener('scroll', scheduleTocActive, { passive: true });
    input.addEventListener('scroll', () => { if (editorContainer.dataset.mode === 'markdown' && !readingRaf) scheduleTocActive(); }, { passive: true });
    let inputResizeTimer = 0;
    new ResizeObserver(() => { clearTimeout(inputResizeTimer); inputResizeTimer = setTimeout(scheduleTocActive, 80); }).observe(input);
    const refreshHeadingLayout = () => { headingLayout = null; scheduleTocActive(); };
    document.fonts?.addEventListener('loadingdone', refreshHeadingLayout);
    document.fonts?.ready.then(refreshHeadingLayout);

    /* ---------- code blocks ---------- */
    preview.addEventListener('click', (e) => {
        const header = e.target.closest('.code-head');
        if (header) toggleCodeBlock(header);
    });

    function toggleCodeBlock(header) {
        const content = header.nextElementSibling;
        if (!content?.matches('.code-content')) return;
        const raw = content.dataset.raw;
        content.hidden = !content.hidden;
        if (content.hidden) collapsedBlocks.add(raw);
        else collapsedBlocks.delete(raw);
        header.setAttribute('aria-expanded', String(!content.hidden));
        const language = header.querySelector('.language-label')?.textContent || '';
        header.setAttribute('aria-label', `${content.hidden ? 'expand' : 'collapse'} code block (${language})`);
    }

    const previewMode = modeBtns.find(btn => btn.dataset.mode === 'preview');
    const markdownMode = modeBtns.find(btn => btn.dataset.mode === 'markdown');
    let readingPosition;
    function applyMode(mode) {
        if (editorContainer.dataset.mode !== 'markdown') readingPosition = previewPlace();
        editorContainer.dataset.mode = mode;
        const wasHidden = widthWrap.hidden;
        syncWidthSteps();
        if (wasHidden && !widthWrap.hidden) initTabs(document);
        if (highlightPending && mode !== 'preview') renderEditorHighlight();
        if (mode !== 'markdown') restorePreviewPlace(readingPosition);
        syncEditorHighlightScroll();
        updateTocActive();
        storage.set(narrow.matches ? 'meowmd_mode_narrow' : 'meowmd_mode', mode);
    }
    modeBtns.forEach(btn => btn.addEventListener('click', () => applyMode(btn.dataset.mode)));

    /* ---------- preview text width ---------- */
    const storedWidth = storage.get('meowmd_width');
    let widthStep = storedWidth === '65' || storedWidth === '90' ? storedWidth : 'now';
    let widthStateKey = '';
    function remPx(rem) {
        const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        return rem * root;
    }
    function syncWidthSteps() {
        const limit = remPx(43);
        const pane = previewPane.clientWidth;
        // The document is only as wide as its widest block: ask the room around it.
        const { paddingLeft, paddingRight } = getComputedStyle(preview);
        const room = preview.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
        const normal = Math.min(limit, room);
        const measureOf = (step) => {
            const pct = step === '65' ? 65 : step === '90' ? 90 : 0;
            return Math.min(Math.max(limit, pane * pct / 100), room);
        };
        const shown = new Set(['now']);
        if (measureOf('65') > normal + 0.5) shown.add('65');
        const after65 = shown.has('65') ? measureOf('65') : normal;
        if (measureOf('90') > after65 + 0.5) shown.add('90');
        widthBtns.forEach((btn) => {
            btn.hidden = !shown.has(btn.dataset.width);
        });
        const effective = shown.has(widthStep) ? widthStep : 'now';
        const boxShown = shown.size > 1 && editorContainer.dataset.mode !== 'markdown';
        widthWrap.hidden = !boxShown;
        if (effective === 'now') delete document.documentElement.dataset.width;
        else document.documentElement.dataset.width = effective;
        widthBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.width === effective));
        const key = [...shown].join(',') + '|' + effective + '|' + boxShown;
        if (key !== widthStateKey) {
            widthStateKey = key;
            initTabs(document);
        }
    }
    function setWidth(step, keepPlace) {
        const place = keepPlace && editorContainer.dataset.mode !== 'markdown' ? previewPlace() : null;
        widthStep = step;
        syncWidthSteps();
        restorePreviewPlace(place);
        updateTocActive();
    }
    widthBtns.forEach(btn => btn.addEventListener('click', () => {
        widthStep = btn.dataset.width;
        storage.set('meowmd_width', widthStep);
        setWidth(widthStep, true);
    }));
    (() => {
        const wrap = widthBtns[0].closest('.tabs-boxed-wrap');
        wrap.addEventListener('keydown', (e) => {
            const live = widthBtns.filter((btn) => !btn.hidden);
            const i = live.indexOf(document.activeElement);
            if (i < 0) return;
            const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1, Home: -i, End: live.length - 1 - i }[e.key];
            if (step === undefined) return;
            e.preventDefault();
            e.stopImmediatePropagation();
            const next = live[(i + step + live.length) % live.length];
            next.focus();
            next.click();
        }, { capture: true });
    })();
    let widthSyncFrame = 0;
    new ResizeObserver(() => {
        if (widthSyncFrame) return;
        widthSyncFrame = requestAnimationFrame(() => {
            widthSyncFrame = 0;
            syncWidthSteps();
        });
    }).observe(previewPane);
    $('#startWriting').addEventListener('click', () => {
        if (editorContainer.dataset.mode === 'preview') markdownMode.click();
        input.focus();
    });

    /* ---------- export ---------- */
    function slugifyTitle(s) {
        return s.toLowerCase().trim()
            .replace(/[^\p{L}\p{N}\s-]/gu, '')
            .replace(/[\s_-]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }
    copyMdBtn.addEventListener('click', () => {
        copyText(input.value).then(() => {
            showToast('success', 'copied', 'markdown copied to clipboard');
        }, () => {
            showToast('danger', 'copy failed', 'clipboard access was denied');
        });
    });
    downloadMdBtn.addEventListener('click', () => {
        const name = slugifyTitle(titleInput.value) || 'untitled';
        const blob = new Blob([input.value], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name + '.md';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast('success', 'downloaded', a.download);
    });

    /* ---------- drag-drop .md ---------- */
    const isFileDrag = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    function setDropCue(on) {
        editorContainer.classList.toggle('drop-target', on);
    }
    document.addEventListener('dragover', (e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setDropCue(!!(e.target && e.target.closest && e.target.closest('.editor-shell')));
    });
    document.addEventListener('dragleave', (e) => {
        if (!isFileDrag(e)) return;
        const rect = editorContainer.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) setDropCue(false);
    });
    document.addEventListener('drop', (e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setDropCue(false);
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return;
        if (files.length !== 1) {
            showToast('warning', 'ignored', 'drop one file at a time');
            return;
        }
        const file = files[0];
        if (!/\.(md|markdown)$/i.test(file.name)) {
            showToast('warning', 'ignored', 'only markdown files open here');
            return;
        }
        if (!e.target.closest('.editor-shell')) {
            showToast('warning', 'ignored', 'drop it on the editor');
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result !== 'string') return;
            typing.settle();
            if (input.value.trim() !== '' && !window.confirm('replace the current document with this file?')) return;
            const text = reader.result.replace(/\r\n?/g, '\n');
            setInputRange(text, 0, input.value.length, text.length, text.length);
            titleInput.value = file.name.replace(/\.(md|markdown)$/i, '');
            titleInput.dispatchEvent(new Event('input'));
        };
        reader.readAsText(file);
    });

    /* ---------- scroll sync ---------- */
    let scrollSyncActive = storage.get('meowmd_scrollsync') === 'on';
    const mirrored = new WeakMap();
    scrollSyncBtn.classList.toggle('active', scrollSyncActive);
    scrollSyncBtn.setAttribute('aria-pressed', String(scrollSyncActive));
    scrollSyncBtn.addEventListener('click', () => {
        scrollSyncActive = !scrollSyncActive;
        scrollSyncBtn.classList.toggle('active', scrollSyncActive);
        scrollSyncBtn.setAttribute('aria-pressed', String(scrollSyncActive));
        storage.set('meowmd_scrollsync', scrollSyncActive ? 'on' : 'off');
    });
    function mirrorScroll(source, target) {
        const srcMax = source.scrollHeight - source.clientHeight;
        const tgtMax = target.scrollHeight - target.clientHeight;
        if (srcMax <= 0 || tgtMax <= 0) return;
        target.scrollTop = (source.scrollTop / srcMax) * tgtMax;
        mirrored.set(target, target.scrollTop);
    }
    function handleScrollSync(e) {
        const expected = mirrored.get(e.target);
        mirrored.delete(e.target);
        if (!scrollSyncActive || editorContainer.dataset.mode !== 'split' || expected === e.target.scrollTop) return;
        if (e.target === input) mirrorScroll(input, preview);
        else if (e.target === preview) mirrorScroll(preview, input);
    }
    input.addEventListener('scroll', handleScrollSync, { passive: true });
    preview.addEventListener('scroll', handleScrollSync, { passive: true });

    /* ---------- resizer ---------- */
    function actualSplit() {
        const rect = editorContainer.getBoundingClientRect();
        if (!rect.width) return Number(resizer.getAttribute('aria-valuenow')) || 50;
        const margin = parseFloat(getComputedStyle(inputPane).marginLeft) || 0;
        return (inputPane.offsetWidth + margin) / rect.width * 100;
    }
    function setSplit(percent) {
        const value = Math.max(20, Math.min(80, percent));
        editorContainer.style.setProperty('--split', value + '%');
        editorContainer.dataset.splitCustom = '';
        if (!narrow.matches) resizer.setAttribute('aria-valuenow', String(Math.round(value)));
    }
    function setSplitY(percent) {
        const value = Math.max(20, Math.min(80, percent));
        editorContainer.style.setProperty('--split-y', value + '%');
        if (narrow.matches) resizer.setAttribute('aria-valuenow', String(Math.round(value)));
    }
    const savedSplit = parseFloat(storage.get('meowmd_split'));
    if (Number.isFinite(savedSplit)) setSplit(savedSplit);
    const savedSplitY = parseFloat(storage.get('meowmd_split_y'));
    if (Number.isFinite(savedSplitY)) setSplitY(savedSplitY);
    function syncResizerAxis() {
        const stacked = narrow.matches;
        resizer.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
        const raw = stacked ? editorContainer.style.getPropertyValue('--split-y') : editorContainer.style.getPropertyValue('--split');
        resizer.setAttribute('aria-valuenow', String(Math.round(parseFloat(raw) || 50)));
    }
    narrow.addEventListener('change', syncResizerAxis);
    syncResizerAxis();
    function persistSplit() {
        if (narrow.matches) storage.set('meowmd_split_y', editorContainer.style.getPropertyValue('--split-y'));
        else storage.set('meowmd_split', editorContainer.style.getPropertyValue('--split'));
    }
    resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        resizer.setPointerCapture(e.pointerId);
        document.body.classList.add('resizing');
        e.preventDefault();
    });
    resizer.addEventListener('pointermove', (e) => {
        if (!resizer.hasPointerCapture(e.pointerId)) return;
        const rect = editorContainer.getBoundingClientRect();
        if (narrow.matches) setSplitY((e.clientY - rect.top - resizer.offsetHeight / 2) / rect.height * 100);
        else setSplit((e.clientX - rect.left - resizer.offsetWidth / 2) / rect.width * 100);
    });
    resizer.addEventListener('lostpointercapture', () => {
        document.body.classList.remove('resizing');
        persistSplit();
    });
    resizer.addEventListener('keydown', (e) => {
        const stacked = narrow.matches;
        const back = stacked ? 'ArrowUp' : 'ArrowLeft';
        const forward = stacked ? 'ArrowDown' : 'ArrowRight';
        if (e.key !== back && e.key !== forward) return;
        e.preventDefault();
        const now = actualSplit();
        const next = Math.round(now) + (e.key === forward ? 2 : -2);
        if (stacked) setSplitY(next); else setSplit(next);
        persistSplit();
    });

    /* ---------- scroll-to-top ---------- */
    scrollToTopBtn.addEventListener('click', () => {
        preview.scrollTo({ top: 0, behavior: 'smooth' });
    });
    preview.addEventListener('scroll', () => {
        scrollToTopBtn.classList.toggle('visible', preview.scrollTop > 400);
    }, { passive: true });

    /* ---------- clipboard ---------- */
    function copyText(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text);
        }
        return Promise.reject(new Error('clipboard unavailable'));
    }

    /* ---------- toast ---------- */
    /* showToast and removeToast come from ui.js, the system's own builder */

    /* ---------- footnotes ---------- */
    if (window.marked && window.markedFootnote) {
        marked.use(markedFootnote());
    }

    /* ---------- mermaid ---------- */
    let mermaidLoading = null;
    let mermaidInitializedTheme = null;
    const mermaidCache = new Map();      // theme+source -> sanitized svg
    const mermaidInflight = new Map();   // theme+source -> Promise<sanitized svg>
    const mermaidFailed = new Map();     // source -> error text (one notice, one toast per text)

    function mermaidTheme() {
        return document.documentElement.dataset.theme === 'light' ? 'default' : 'dark';
    }
    function mermaidKey(source) {
        return mermaidTheme() + '\u0000' + source;
    }

    function loadMermaid() {
        if (typeof window.mermaid?.render === 'function') return Promise.resolve(window.mermaid);
        if (mermaidLoading) return mermaidLoading;
        mermaidLoading = new Promise((resolve, reject) => {
            const s = document.createElement('script');
            s.src = 'vendor/mermaid.min.js';
            s.onload = () => resolve(window.mermaid);
            s.onerror = () => {
                reject(new Error('mermaid failed to load'));
            };
            document.head.appendChild(s);
        });
        return mermaidLoading;
    }

    function ensureMermaidInitialized() {
        return loadMermaid().then((m) => {
            const theme = mermaidTheme();
            if (mermaidInitializedTheme !== theme) {
                m.initialize({
                    startOnLoad: false,
                    securityLevel: 'strict',
                    htmlLabels: false,
                    flowchart: { htmlLabels: false },
                    suppressErrorRendering: true,
                    theme,
                    fontFamily: '"Onest", ui-sans-serif, system-ui, sans-serif',
                    themeVariables: { background: 'transparent' },
                });
                mermaidInitializedTheme = theme;
            }
            return m;
        });
    }

    function hashString(s) {
        let h = 0;
        for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
        return (h >>> 0).toString(36);
    }

    function mountMermaid(content, svg) {
        const diagram = document.createElement('div');
        diagram.className = 'mermaid-diagram';
        diagram.innerHTML = svg;
        const drawing = diagram.querySelector('svg');
        if (!drawing) return;
        const width = drawing.viewBox.baseVal.width;
        if (width > 0) drawing.setAttribute('width', String(width));
        // Keep the source available to the copy button, including on a cache hit.
        content.querySelector('pre').hidden = true;
        content.querySelector('.mermaid-diagram')?.remove();
        content.querySelector('.mermaid-error')?.remove();
        content.classList.remove('mermaid-failed');
        content.appendChild(diagram);
        content.classList.add('mermaid-rendered');
        enableScroll(diagram);
        initScrollFade();
    }

    function showMermaidError(content, text, toast) {
        content.querySelector('.mermaid-diagram')?.remove();
        const pre = content.querySelector('pre');
        if (pre) pre.hidden = false;
        content.classList.remove('mermaid-rendered');
        content.classList.add('mermaid-failed');
        let message = content.querySelector('.mermaid-error');
        if (!message) {
            message = document.createElement('div');
            message.className = 'mermaid-error';
            message.setAttribute('role', 'status');
            content.insertBefore(message, pre);
        }
        const label = document.createElement('span');
        label.textContent = 'diagram unavailable';
        const detail = document.createElement('code');
        detail.textContent = text || '';
        message.replaceChildren(label, detail);
        if (toast) {
            showToast('danger', 'diagram unavailable', 'showing the source');
        }
    }

    async function renderMermaidBlock(block) {
        const content = block.querySelector('.code-content');
        if (!content) return;
        const source = content.dataset.raw || '';
        if (!source.trim()) return;
        const key = mermaidKey(source);
        if (mermaidFailed.has(source)) {
            showMermaidError(content, mermaidFailed.get(source), false);
            return;
        }
        if (mermaidCache.has(key)) {
            mountMermaid(content, mermaidCache.get(key));
            return;
        }
        let inflight = mermaidInflight.get(key);
        if (!inflight) {
            const themeKey = key;
            inflight = ensureMermaidInitialized()
                .then((m) => m.render('mmd-' + hashString(source), source))
                .then(({ svg }) => DOMPurify.sanitize(svg, {
                    USE_PROFILES: { svg: true, svgFilters: true },
                    FORBID_TAGS: ['script', 'foreignObject'],
                }))
                .then((clean) => {
                    mermaidCache.set(themeKey, clean);
                    mermaidInflight.delete(themeKey);
                    return clean;
                }, (err) => {
                    mermaidInflight.delete(themeKey);
                    throw err;
                });
            mermaidInflight.set(themeKey, inflight);
        }
        try {
            const svg = await inflight;
            if (!content.isConnected) return;
            if (key !== mermaidKey(source)) {
                renderMermaidBlock(block);
                return;
            }
            mountMermaid(content, svg);
        } catch (err) {
            if (!content.isConnected) return;
            if (key !== mermaidKey(source)) {
                renderMermaidBlock(block);
                return;
            }
            const first = !mermaidFailed.has(source);
            const text = err && err.message ? err.message : '';
            mermaidFailed.set(source, text);
            showMermaidError(content, text, first);
        }
    }

    function renderMermaidBlocks(within = [previewBody]) {
        const blocks = within.flatMap((el) => [...(el.matches('.code-block') ? [el] : []), ...el.querySelectorAll('.code-block')]);
        blocks.forEach((block) => {
            const label = block.querySelector('.language-label');
            if (label?.textContent.trim().toLowerCase() === 'mermaid') renderMermaidBlock(block);
        });
    }

    function renderMermaidOnThemeChange() {
        if (mermaidInitializedTheme === null && !mermaidCache.size && !mermaidInflight.size) return;
        mermaidInitializedTheme = null;
        renderMermaidBlocks();
    }

    /* ---------- init ---------- */
    Object.keys(LANGUAGE_ALIASES).forEach((alias) => aliasLanguage(alias, LANGUAGE_ALIASES[alias]));
    setWidth(widthStep, false);
    initTabs(document);
    const modeKey = () => (narrow.matches ? 'meowmd_mode_narrow' : 'meowmd_mode');
    const savedMode = storage.get(modeKey());
    const initialMode = modeBtns.find(btn => btn.dataset.mode === savedMode)
        || modeBtns.find(btn => btn.dataset.mode === (narrow.matches ? 'preview' : 'split'));
    (initialMode || $('.tab-box.active')).click();
    if (window.marked && window.DOMPurify) typing = startTyping();
    renderPreview();
    renderEditorHighlight();
    updateWordCount();
    input.addEventListener('input', () => {
        if (!typing) textChanged();
        else if (typing.composing === input) markEditorStale();
    });
})();
