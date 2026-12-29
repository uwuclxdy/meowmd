# [meowmd](https://uwuclxdy.github.io/meowmd)

**a tiny markdown viewer + editor that autosaves in your browser.**

nothing to install. open the page, type, and it stays.

## what it does
- type right in the preview: click into the text and write, and only that bit of the markdown changes
- live preview as you type, with syntax highlighting in the editor and code blocks
- callouts, footnotes, mermaid diagrams, task lists
- split, markdown, preview view modes
- one undo for the markdown, the preview and the checkboxes
- links in the preview open with ctrl+click
- copy markdown or download a .md
- a table of contents that follows the preview
- per-tab autosave to localstorage; nothing leaves your browser
- dark and light themes
- a drawer layout that works on a phone

## why
no account, no server, no build step. it is a page and a few files, so it stays fast and private.

## development
plain html/css/js served from github pages. the page is `index.html`, `style.css` and `script.js`. typing in the preview lives in `typing.js`, `session.js`, `edits.js`, `pieces.js` and `units.js`, saving in `store.js`, markdown prep in `markdown.js`. the other stylesheets and modules at the root are copied in and ship frozen. `node --test` runs the tests, any static server shows the page.
