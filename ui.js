/* controllers. Every component that needs script, in one module.
   Load as `<script type="module" src="ui.js"></script>`. It wires itself on load
   against whatever markup is present and does nothing where a component is absent,
   so one script tag is correct for every page in the system.

   Contract, and the reason this file exists rather than a set of paste-in blocks:
   - NOTHING here throws on a page that lacks a component. The pasted controllers
     this replaces crashed on a null `#navbar-nav`, a null `#modal-btn` and three
     null table ids, and the cursor's `window.onerror` handler reads any thrown
     error as a bail: one missing modal took the page's ring down with it.
   - `init()` is idempotent. Every element it wires carries a `data-ui-*` mark, so
     calling it again after rendering new markup wires only what is new. The one
     step outside that is the header label, which re-runs on every call by design
     (a table may re-render its head) and is idempotent because the span it builds
     is the thing it looks for.
   - The data half of a table is the page's. This file owns sort cycling, selection
     sync, paging clicks and the filter menu, and announces each as an event.

   Named exports let a page wire one piece by hand; the auto-init at the bottom is
   the default and covers every page in this system. */

import { collectPropSelectors } from './cursor-rules.js';

/* ============================ helpers ============================ */

// a component is wired once, whatever calls init(). The mark is on the element the
// listener is attached to, never on an ancestor, or a re-render silently skips it.
const once = (el, key) => {
  if (!el || el.dataset[key]) return false;
  el.dataset[key] = '1';
  return true;
};

/* EVERY STRING THIS FILE WRITES IS THE PAGE'S TO SET. The controller's host element
   carries `data-label-<name>`, read where the string is written, so an attribute a
   page re-renders lands on the next write; today's English is the fallback. A
   `{slot}` takes its whole value, which is never read back as a pattern or a slot. */
const labelKey = name => 'label' + name.replace(/(^|-)([a-z])/g, (_, dash, letter) => letter.toUpperCase());
const label = (host, name, english, slots = {}) => (host?.dataset[labelKey(name)] ?? english)
  .replace(/\{(\w+)\}/g, (whole, slot) => (Object.hasOwn(slots, slot) ? String(slots[slot]) : whole));

/* A CONTROL WHOSE OWN `aria-expanded` OR `aria-pressed` CARRIES THE STATE KEEPS A
   LABEL THE PAGE WROTE ON IT: the state attribute already says which way it stands,
   so a fixed name is what the pattern wants. A label equal to one of the control's
   own lines, its English or its `data-label-*`, compared case-insensitively, is this
   file's and keeps following the state; a page write of one of those lines, or a
   removal of the attribute, drops the remembered label so nothing stale is written
   back. Neither is a line this helper wrote itself, so a page that drops a
   `data-label-*` pair the last write came from goes back to the state's line instead
   of freezing on that text. `data-label-<state>` wins over both. The page's label is
   remembered once seen, and every state change keeps it in place of the state's line. */
const pageLabels = new WeakMap();
const wroteLabels = new WeakMap();
const stateLabel = (el, lines, state) => {
  const now = el.getAttribute('aria-label');
  const ours = Object.entries(lines).flatMap(([name, english]) => [english, el.dataset[labelKey(name)]]);
  const mine = now === wroteLabels.get(el)
    || (!!now?.trim() && ours.some(line => line?.toLowerCase() === now.trim().toLowerCase()));
  if (now?.trim() && !mine) pageLabels.set(el, now);
  else pageLabels.delete(el);
  const next = el.dataset[labelKey(state)] ?? pageLabels.get(el) ?? lines[state];
  if (now !== next) {
    el.setAttribute('aria-label', next);
    wroteLabels.set(el, next);
  }
};

// an exit costume's own clock, read off the element, so a token change or reduced
// motion retimes every hide without a number in this file
const animMs = el => (parseFloat(getComputedStyle(el).animationDuration) || 0) * 1000 + 20;
const transMs = el => Math.max(...getComputedStyle(el).transitionDuration.split(',').map(parseFloat)) * 1000;

// the control a row-level click must not answer for, because its own handler already will
const isControl = t => t.closest?.('button, a, input, select, textarea, label');

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// keeps a row inside its own scroll box without scrollIntoView, which would also scroll
// the page when the box sits near a viewport edge
const scrollIntoBox = (box, top, bottom) => {
  if (top < box.scrollTop) box.scrollTop = top;
  else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
};

/* The query rule both filtering lists run on: every word has to land. The tokenizer is
   its own step because the palette's empty message names the fix from the COUNT:
   another word for a one-word query, fewer for the rest. */
const queryWords = typed => typed.toLowerCase().split(/\s+/).filter(Boolean);
const matchesQuery = (hay, words) => words.every(w => hay.includes(w));

/* A SWAP OF MOTION DIRECTION CARRIES ON FROM THE POSE ON SCREEN. An exit's keyframes
   declare only `to`, so its implicit start is the element at rest, and an entrance
   declaring `from` restarts there: left alone, a close mid-entrance flashes to full and
   a reopen mid-exit jumps back to nothing. The class change stays the whole state
   change, so the costume keeps its name, duration and curve, and the animation it
   starts takes the pose read just before the swap as its first frame.

   The rewrite lives on the animation and dies with it, so nothing lands in the style
   attribute: `commitStyles()` would leave an inline pose for the next open to start
   from, and it cannot reach an entrance declaring `from` at all. An element with no
   running animation has no pose to carry and its costume plays whole.

   A property counts as moved when the animation's own first and last frames differ,
   read by seeking it, because `getKeyframes()` leaves `--scrim-blur` out of the list
   `setKeyframes()` would be handed back (measured 2026-11-06, Chrome 157; Firefox 155
   lists it). The seek also reads where the animation lands with no last frame at all, a
   read in the animation's own serialization, so the swap needs no word on which way it
   runs or on which element the costume's class sits: a property that lands on its rest
   stays implicit, where a theme change can still move it. */
const POSE_PROPERTIES = ['opacity', 'transform', 'backgroundColor', '--scrim-blur'];

const readPose = el => {
  const style = getComputedStyle(el);
  return Object.fromEntries(POSE_PROPERTIES.map(name => [name, style[name] ?? style.getPropertyValue(name)]));
};
const runningCssAnimation = el => el.getAnimations().find(a => a.animationName && a.playState === 'running');

const startFromPose = (animation, pose) => {
  const { effect } = animation;
  const { endTime } = effect.getComputedTiming();
  // a loop has no end to seek, and the throw would land after the class change
  if (endTime === Infinity) return;
  const el = effect.target;
  const first = readPose(el);
  const { easing } = effect.getKeyframes()[0];
  animation.currentTime = endTime;
  const last = readPose(el);
  const moved = POSE_PROPERTIES.filter(name => first[name] !== last[name]);
  const frameOf = (names, source) => Object.fromEntries(names.map(name => [name, source[name]]));
  const firstFrame = { offset: 0, easing, ...frameOf(moved, pose) };
  effect.setKeyframes([firstFrame]);
  const atRest = readPose(el);
  animation.currentTime = 0;
  effect.setKeyframes([
    firstFrame,
    { offset: 1, ...frameOf(moved.filter(name => last[name] !== atRest[name]), last) },
  ]);
};

export function swapFromPose(els, change) {
  const carried = [els].flat().map(el => {
    const running = runningCssAnimation(el);
    return { el, running, pose: running && readPose(el) };
  });
  change();
  carried.forEach(({ el, running, pose }) => {
    const next = running && runningCssAnimation(el);
    if (next && next !== running) startFromPose(next, pose);
  });
}

/* The exit every overlay in this file runs: the `.closing` costume, held for `clock`,
   then hidden with the costume dropped on the same frame. `clock` is a function because
   the duration belongs to the costume, so it can only be read once the class is on: a
   modal panel's own exit is declared at `.modal-backdrop.closing .modal`, which needs
   the class on the BACKDROP too. An exit from a pose near its end still runs that whole
   duration, the distance left spread across it, so the clock's only hold is the margin
   past the end, with nothing left to see. The timer comes back to the caller, since a
   reopen mid-exit has to clear it. */
const runExit = (el, panel, clock) => {
  const parts = [el, panel].filter(Boolean);
  swapFromPose(parts, () => parts.forEach(part => part.classList.add('closing')));
  return setTimeout(() => {
    el.hidden = true;
    parts.forEach(part => part.classList.remove('closing'));
  }, clock());
};

// a first open finds nothing running here; a reopen mid-exit carries on from the pose
const dropExit = (el, panel) => {
  const parts = [el, panel].filter(Boolean);
  swapFromPose(parts, () => parts.forEach(part => part.classList.remove('closing')));
};

/* A BACKDROP SEATS ON THE VIEWPORT, NOT ON THE SECTION ITS MARKUP SITS IN. A `[data-reveal]`
   section holds a 16px translate until its reveal lands, and a transformed ancestor
   makes `position: fixed` resolve against that ancestor: the dialog paints wherever the
   section sits in the page, and focusing its field scrolls the reader down to it.
   Measured on a full component page: the palette backdrop landed at 12487 with the page at
   3000, and Control+K took the page to 15141 before any wheel. The rect is the test
   rather than the mechanism, since a filter or `contain` seats it the same way: only a
   backdrop answering the viewport is left where the page put it. */
const seatOnViewport = el => {
  // the page moved it only when it left the seat it was given; a reopen with no move
  // keeps the record, or the source region's swap would strand the backdrop
  const held = seats.get(el);
  if (held && el.parentElement !== held.seat) seats.delete(el);
  const r = el.getBoundingClientRect();
  const view = document.documentElement;
  if (Math.abs(r.top) <= 1 && Math.abs(r.left) <= 1 && Math.abs(r.width - view.clientWidth) <= 1) return;
  /* A backdrop inside a form stays inside it: moving it to the body takes every
     field it holds out of `form.elements` and out of the submitted `FormData`.
     The form is as far as it travels, and a transform above the form leaves it
     painting where the form sits, which is the less costly of the two. */
  const form = el.parentElement?.closest('form');
  const from = el.parentElement;
  const seat = form || document.body;
  seat.appendChild(el);
  seats.set(el, { from, seat });
  watchSwaps();
};

/* A BACKDROP THIS FILE RE-SEATED BELONGS TO THE REGION IT CAME FROM. A swap of that
   region would have taken it out with the rest, so once the region leaves the document
   the backdrop goes too, open or shut, rather than stranding a scrim and a second copy
   of its ids on the body. Once the page moves it anywhere else it is the page's again. */
const seats = new Map();   // backdrop -> { from, seat }
const strandedSeat = el => {
  const s = seats.get(el);
  if (s && el.parentElement !== s.seat) seats.delete(el);
  return !!seats.get(el) && !s.from.isConnected;
};

/* One page lock for every overlay that owns the viewport, so a palette over a dialog
   (or a dialog opened from a palette row) never unlocks the page under the other. The
   class is on the root and names a state, not a layout: `overflow` clips the viewport's
   scrolling, and it takes no width back because the root carries no native bar by the
   time a lock can exist. `initScrollbars` writes `has-drawn-scrollbars` on the root in
   the same `init()` run that wires every overlay, and that rule zeroes the root's own
   bar (`scrollbar-width: none` and a 0x0 `::-webkit-scrollbar`, each engine honouring
   one of the two), so `--vp-w`, `clientWidth` and the drawn bar's thumb read the same
   before, during and after it. Measured in Chrome with classic bars (2026-10-31): the
   root's bar is 15px without the class, and the lock then takes those 15px back; with
   the class the root has no bar and opening the palette shifts nothing.

   THE KEYS NEED THEIR OWN GUARD, because `overflow` does not reach them: a focused
   control inside a fixed dialog leaves the root as its nearest scrollable ancestor, and
   Chrome scrolls a hidden root for a key. A key that a scroller inside the overlay can
   still use stays the browser's, and every other press is the lock's. Space is a key
   first and a scroll second, so a control that activates on it keeps its own, and a
   widget that moves by the arrows, Home or End keeps them: the guard cancels the page's
   scroll and leaves the press to the widget, which would otherwise move twice.

   A DIALOG'S DEFAULT FOCUS SITS OUTSIDE THE BOX THE READER SCROLLS: the first close
   control is in the head or the actions, and the palette focuses its query field, a
   sibling of the list. The ancestor walk finds no scroller for either, so a key the
   page must not take pages the topmost overlay's own panel instead, and does nothing
   when that panel has no room in the same direction. */
const pageLock = new Set();
const SCROLL_STEP = { PageDown: 1, ArrowDown: 1, PageUp: -1, ArrowUp: -1, Home: 'start', End: 'end' };
// Space activates the focused control before it scrolls anything
const OWNS_SPACE = 'button, a[href], summary, input, textarea, select, [contenteditable],'
  + ' [role="button"], [role="checkbox"], [role="link"], [role="menuitem"], [role="option"], [role="switch"], [role="tab"], [role="radio"]';
// and the caret's own keys belong to the field the caret is in
const CARET_KEYS = new Set(['Home', 'End', 'ArrowUp', 'ArrowDown']);
const EDITABLE = 'input, textarea, [contenteditable]';
/* and a widget that moves by these keys keeps them: a menu, a row of tabs, a
   radio group, a slider, a listbox, a tree and a grid all answer the press
   themselves, and so does the trigger that opens a menu on the arrow, so the
   guard cancels the page's scroll and never the widget's move. The roles are
   read off the element, which is why the check walks to the nearest owner
   rather than testing the pressed control alone. */
const KEY_OWNERS = '[role="menu"], [role="menubar"], [role="tablist"], [role="radiogroup"],'
  + ' [role="slider"], [role="listbox"], [role="tree"], [role="grid"], .select,'
  + ' [aria-haspopup="menu"], [aria-haspopup="true"]';
const PAGE_KEYS = new Set(['PageUp', 'PageDown']);
const PAGE_OWNERS = '[role="listbox"], .select';
// the panel a locked overlay scrolls itself, never the page behind it
const OVERLAY_PANEL = '.modal-body, .palette-list';
const ARROW_STEP = 40;   // px per arrow press, the platform's own line scroll
// the innermost box the key could scroll, whether or not it is inside the overlay
const pageScrollerOf = node => {
  for (let el = node; el instanceof Element; el = el.parentElement) {
    const overflow = getComputedStyle(el).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
};
const canMove = (box, step) => step === 'start' ? box.scrollTop > 0
  : step === 'end' ? box.scrollTop + box.clientHeight < box.scrollHeight - 1
    : step > 0 ? box.scrollTop + box.clientHeight < box.scrollHeight - 1
      : box.scrollTop > 0;
// the last overlay locked is the one on top, so its panel is the one a key pages
const topPanel = () => {
  let top = null;
  for (const overlay of pageLock) top = overlay;
  return top?.querySelector(OVERLAY_PANEL) || null;
};
const guardScrollKeys = e => {
  if (!pageLock.size || e.ctrlKey || e.metaKey || e.altKey) return;
  const target = e.target;
  if (e.key === ' ' && target.closest?.(OWNS_SPACE)) return;
  if (CARET_KEYS.has(e.key) && target.closest?.(EDITABLE)) return;
  const step = e.key === ' ' ? (e.shiftKey ? -1 : 1) : SCROLL_STEP[e.key];
  if (!step) return;
  const box = pageScrollerOf(target);
  if (box && canMove(box, step)) return;
  e.preventDefault();
  // the page is stopped above; a widget that answers these keys itself takes
  // the press from here, the guard's own paging never running under it
  // PageUp/PageDown belong to a widget only where it pages its own list;
  // everywhere else they page the overlay's panel
  const owner = target.closest?.(KEY_OWNERS);
  if (owner && (!PAGE_KEYS.has(e.key) || owner.matches(PAGE_OWNERS))) return;
  const panel = topPanel();
  if (!panel || !canMove(panel, step)) return;
  const page = e.key === 'PageDown' || e.key === 'PageUp' || e.key === ' ' ? panel.clientHeight : ARROW_STEP;
  panel.scrollTop = step === 'start' ? 0
    : step === 'end' ? panel.scrollHeight
      : panel.scrollTop + step * page;
};
const lockPage = overlay => {
  if (!pageLock.size) addEventListener('keydown', guardScrollKeys, true);
  pageLock.add(overlay);
  document.documentElement.classList.add('ui-scroll-lock');
};
const unlockPage = overlay => {
  pageLock.delete(overlay);
  if (pageLock.size) return;
  removeEventListener('keydown', guardScrollKeys, true);
  document.documentElement.classList.remove('ui-scroll-lock');
};

/* THE TRAP'S OWN SET: everything beside the overlay's ancestor chain, at every
   level from the overlay up to body, so `inert` is the focus trap with no key
   handling and no tabbable-list arithmetic. A backdrop seated inside its form
   keeps that form live while the form's siblings go dead. `keep` is what the
   overlay itself still needs reachable.

   The ring, the toast stack and the drawn scrollbar stay out of the trap: the
   ring paints, the stack still announces, and the bar keeps taking a drag.
   `inert` on that bar would leave the overlay's own scroller with no bar to
   grab, since the platform's is hidden by then. */
function siblings(node, keep = []) {
  const out = [];
  // a shadow root has no parentElement: the walk stops at a null parent instead
  // of throwing, which would drop the press's own handler and the cursor ring
  for (let cur = node; cur; cur = cur.parentElement) {
    const parent = cur.parentElement;
    if (!parent || cur === document.body) break;
    for (const el of parent.children) {
      if (el === cur || keep.includes(el) || el.id === 'cursor'
        || el.id === 'toast-stack' || el.classList.contains('ui-scrollbar')) continue;
      out.push(el);
    }
  }
  return out;
}

/* AN OVERLAY HOLDING THE PAGE IS READ OFF THE DOCUMENT, NEVER OFF ITS OWN FLAG. Every
   open overlay that takes the lock is listed here, oldest first, and one that has left
   the document (an htmx or framework swap replaced its region) counts as closed: it is
   released on the swap itself, and nothing a later handler reads still holds it.

   THE TRAP IS DERIVED FROM THAT LIST, never kept per overlay. Everything beside the
   topmost trapping overlay's ancestor chain is `inert`, and nothing else this file made
   inert stays so, which is what lets a dialog close, leave or open under another in
   any order and leave the one on top whole. An element the page made inert before an
   overlay opened is never this file's to clear. */
const holders = [];        // { node, trap, keep, release, drawer }
const trapInert = new Set();
const liveHolder = node => node.isConnected && !strandedSeat(node);

const syncTrap = () => {
  const top = holders.filter(h => h.trap).at(-1);
  const want = new Set(top ? siblings(top.node, top.keep) : []);
  trapInert.forEach(el => {
    if (want.has(el)) return;
    el.inert = false;
    trapInert.delete(el);
  });
  want.forEach(el => {
    if (el.inert) return;
    el.inert = true;
    trapInert.add(el);
  });
};
const holdPage = (node, { trap = false, keep = [], release, drawer = false }) => {
  if (holders.some(h => h.node === node)) return;
  holders.push({ node, trap, keep, release, drawer });
  lockPage(node);
  syncTrap();
  watchSwaps();
};
const freePage = node => {
  const at = holders.findIndex(h => h.node === node);
  if (at < 0) return;
  holders.splice(at, 1);
  unlockPage(node);
  syncTrap();
};
// focus that sat inside a node that left fell to the body; hand it to `back` instead
const refocus = (node, back) => {
  const at = document.activeElement;
  if (at && at !== document.body && at.isConnected && !node.contains(at)) return;
  if (back?.isConnected) back.focus({ preventScroll: true });
  else at?.blur?.();
};

/* ONE WATCH ON THE DOCUMENT'S CHILD LISTS serves every controller whose state hangs off
   where a node sits: a removal releases each overlay that left and a backdrop whose
   region left; an insertion re-seats the drawer. A record is the move itself, so a node
   taken out and put back in one task, which no box observer sees change, is read here
   as well. */
let swapWatch = null;
const releaseLeft = () => {
  holders.filter(h => !liveHolder(h.node)).forEach(h => h.release());
  seats.forEach((s, el) => {
    if (!strandedSeat(el)) return;
    seats.delete(el);
    el.remove();
  });
  releaseDrawerLeft();
};
const watchSwaps = () => {
  if (swapWatch) return;
  swapWatch = new MutationObserver(records => {
    const added = [];
    let removed = false;
    for (const r of records) {
      if (r.removedNodes.length) removed = true;
      r.addedNodes.forEach(n => { if (n.nodeType === 1) added.push(n); });
    }
    if (removed) releaseLeft();
    if (added.length) syncDrawerLanded();
  });
  swapWatch.observe(document.documentElement, { childList: true, subtree: true });
};

// a press inside a controller belongs to that controller, so only the others close.
// Controllers are dropped when their root leaves the DOM: a re-render that replaces
// a tip or a select leaves a dead entry here, and every outside press then walks it.
const closeOnOutside = controllers => document.addEventListener('pointerdown', e => {
  for (let i = controllers.length - 1; i >= 0; i--) {
    if (!controllers[i].root.isConnected) { controllers.splice(i, 1); continue; }
    if (!controllers[i].root.contains(e.target)) controllers[i].close();
  }
});

/* ====================== sliding inks (tabs, navbar) ====================== */

/* First placement lands in place: with the transform transition live, an ink
   fading in would slide from x=0 behind its own fade, reading as a teleport.
   Kill every transition on the ink for one frame, flush, restore.

   An ink declaring --ink-base (.tab-ink, .navbar-ink) is laid out at that width
   and scaled, so its length rides the same transform as its travel and cannot
   snap to the target while the bar is still moving. The boxed pill declares it
   too and takes its length as its own width, stretched by --ink-stretch on the
   same spring as its transform: a scaled radius is the one thing a scaled pill
   cannot hide.

   Both ride translate3d: the z holds the ink's layer for the life of the page,
   so the sub-pixel geometry painted during the slide is the same geometry
   painted after it. A layer dropped at transitionend re-rasterizes the
   fractional size and position at whole pixels, which is the visible snap
   after landing. */
export function placeInk(inkEl, width, x) {
  // a placement on no geometry (a wrap hidden in a shut popover or panel) is not the
  // first: the first one on a real box still lands in place instead of growing from 0
  const first = !inkEl.dataset.placed;
  if (first) {
    if (width > 0) inkEl.dataset.placed = '1';
    inkEl.style.transition = 'none';
  }
  if (inkEl.classList.contains('tabs-boxed-ink')) {
    /* The boxed pill is one rect: its position rides the transform and its
       length its own width, two end radii plus the track's inner width less
       them, stretched. Only the stretch moves, so the corner radius is the
       same length at every frame. The track's own inner width is the
       laid-out width, so the pill cannot rest past it. */
    const rail = inkEl.parentElement;
    holdPillInWell(inkEl, rail, first ? null : { x, width });
    const railStyle = getComputedStyle(rail);
    const base = rail.clientWidth - parseFloat(railStyle.paddingLeft) - parseFloat(railStyle.paddingRight);
    const cap = parseFloat(getComputedStyle(inkEl).borderTopLeftRadius);
    const mid = base - 2 * cap;
    inkEl.style.setProperty('--ink-base', base + 'px');
    /* A track narrower than its two radii has no length to stretch, and a wrap
       placed while hidden has no width at all: the division would paint the
       pill off its segment, so both fall back to no stretch. */
    inkEl.style.setProperty('--ink-stretch', String(mid > 0 ? (width - 2 * cap) / mid : 0));
    inkEl.style.transform = `translate3d(${x}px, 0, 0)`;
  } else {
    const base = parseFloat(getComputedStyle(inkEl).getPropertyValue('--ink-base'));
    const next = base > 0
      ? `translate3d(${x}px, 0, 0) scaleX(${width / base})`
      : `translate3d(${x}px, 0, 0)`;
    if (!(base > 0)) inkEl.style.width = width + 'px';
    inkEl.style.transform = next;
  }
  if (first) {
    inkEl.classList.add('no-slide');
    inkEl.getBoundingClientRect();   // flush: the jump happens un-animated
    requestAnimationFrame(() => {
      inkEl.style.transition = '';
      inkEl.classList.remove('no-slide');
    });
  }
  inkEl.style.opacity = '1';
}

/* The spring passes its target on the way, by 1.5 percent of the travel, so a
   long move to an end segment would carry the pill past its well and onto the
   card. The mobile version clips its pill to the well's outline; here the move's own
   curve is capped instead, so neither edge of the pill travels past the well's
   outer edge, and wherever the well's padding holds the overshoot it plays in
   full. Read before the new target is set: a move starts from the pill's
   current, possibly mid-move, box. */
function holdPillInWell(inkEl, rail, to) {
  inkEl.style.removeProperty('--ink-spring');
  if (!to) return;
  const now = getComputedStyle(inkEl);
  const curve = now.getPropertyValue('--ink-spring').trim().match(/^linear\((.*)\)$/s);
  if (!curve) return;
  const x0 = now.transform === 'none' ? 0 : new DOMMatrixReadOnly(now.transform).m41;
  const from = [x0, x0 + parseFloat(now.width)];
  const goal = [to.x, to.x + to.width];
  let hold = Infinity;
  from.forEach((edge, i) => {
    const travel = goal[i] - edge;
    if (Math.abs(travel) < 0.5) return;
    const room = travel > 0 ? rail.clientWidth - goal[i] : goal[i];
    hold = Math.min(hold, 1 + Math.max(0, room) / Math.abs(travel));
  });
  const stops = curve[1].split(',');
  if (!(hold < Math.max(...stops.map(parseFloat)))) return;
  const held = stops.map(stop => stop.replace(/-?[\d.]+(e-?\d+)?/, n => String(Math.min(Number(n), hold))));
  inkEl.style.setProperty('--ink-spring', `linear(${held.join(',')})`);
}

// the computed width, unrounded and untransformed, where `offsetWidth` rounds
const borderBoxWidth = el => {
  const c = getComputedStyle(el);
  const width = parseFloat(c.width);
  return c.boxSizing === 'border-box' ? width : width + parseFloat(c.paddingLeft) + parseFloat(c.paddingRight)
    + parseFloat(c.borderLeftWidth) + parseFloat(c.borderRightWidth);
};

// one geometry read for every ink on the page: the active child's box against its rail
function placeFrom(wrapEl, inkEl, activeSel) {
  if (!wrapEl || !inkEl) return;
  const active = wrapEl.querySelector(activeSel);
  if (!active) { inkEl.style.opacity = '0'; return; }
  const wRect = wrapEl.getBoundingClientRect();
  const aRect = active.getBoundingClientRect();
  /* an ancestor's scale (a popover's entrance) shrinks both rects alike, and the ink is
     laid out inside it, so both are read back at the rail's own layout width */
  // a computed width serializes to six significant digits, so a ratio within that
  // rounding is no scale: dividing by it would move every ink's raster a hair
  const laidOut = borderBoxWidth(wrapEl);
  const ratio = laidOut > 0 ? wRect.width / laidOut : 1;
  const scale = Math.abs(ratio - 1) < 1e-4 ? 1 : ratio;
  let width = aRect.width / scale, left = (aRect.left - wRect.left) / scale;
  if (inkEl.classList.contains('tabs-boxed-ink')) {
    /* a hovered or pressed segment is transformed, and a transform is not its
       box: divided back out, or a pill placed under a hovered press lands 3
       percent wide of the segment it marks */
    const t = getComputedStyle(active).transform;
    const sx = t === 'none' ? 1 : new DOMMatrixReadOnly(t).a || 1;
    const own = width / sx;
    left += (width - own) / 2;
    width = own;
  }
  placeInk(inkEl, width, left);
}

/* A MARKER A CONSUMER HAS TO WRITE IS THE COMPONENT DEFINED TWICE, and the copy
   that gets forgotten is the one a reader meets. Four of them used to be markup:
   `.tab-ink`, `.tabs-boxed-ink`, `.navbar-ink` and the sidebar row's `.nav-dot`,
   61 hand-written spans on the pages in this repo alone. They are built here, so
   a page writes the wrap and gets the whole component. Where a marker sits is
   part of it: these are positioned with no z-index, so paint order is document
   order, and one that paints UNDER its siblings goes first. Existing markup is
   reused, so a page that still writes one never gets a second. `svg` builds in
   the SVG namespace, where `className` is read-only, so the class is an
   attribute for both. A builder that makes N of one class (the chip row) turns
   `reuse` off, and one whose element carries its own accessible name turns
   `ariaHidden` off; neither default moves for the singleton markers. */
const SVG_NS = 'http://www.w3.org/2000/svg';
function ownChild(parent, cls, { tag = 'div', first = false, svg = false, reuse = true, ariaHidden = true } = {}) {
  const sel = `:scope > .${cls.trim().split(/\s+/).join('.')}`;
  let el = reuse ? parent.querySelector(sel) : null;
  if (!el) {
    el = svg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    el.setAttribute('class', cls);
    if (ariaHidden) el.setAttribute('aria-hidden', 'true');
    if (first) parent.prepend(el); else parent.append(el);
  }
  return el;
}

/* Same reading, one step further: a marker is not the only internal a consumer can
   be left to write. A table header's label needs a box of its own to centre in,
   because a cell centres its LINE BOX and all-caps ink rides high in one. The
   measurement and the levers that do not work are in `components.css` beside
   `.th-label`. This one carries the column's accessible name, so unlike `ownChild`
   it is never `aria-hidden`. It wraps the cell's text into one span placed where
   the text starts, which is why it REFUSES a cell whose text is split by an
   element: joining `P50 <span class=tag>ms</span> avg` would move the tag to the
   end and read the column out as `P50 avg ms`. Nothing on disk writes that shape,
   and a design system is consumed by markup nobody here wrote. The shapes it does
   take are a sort button (text, then the glyph) and a plain cell; the select-all
   cell holds a checkbox and no text, so it is left alone. */
function ownLabel(parent, cls) {
  const have = parent.querySelector(`:scope > .${cls}`);
  if (have) return have;
  const kids = [...parent.childNodes];
  const texts = kids.filter(n => n.nodeType === 3 && n.nodeValue.trim());
  if (!texts.length) return null;
  const span = kids.slice(kids.indexOf(texts[0]), kids.indexOf(texts[texts.length - 1]) + 1);
  if (span.some(n => n.nodeType === 1)) return null;   // an element splits the text
  const el = document.createElement('span');
  el.className = cls;
  el.textContent = texts.map(n => n.nodeValue).join('').trim();
  texts.slice(1).forEach(n => n.remove());
  parent.replaceChild(el, texts[0]);
  return el;
}

// a wrapper is not a child: the component's own node has to end up inside it
function ownWrap(el, cls) {
  const have = el.parentElement;
  if (have && cls.trim().split(/\s+/).every(t => have.classList.contains(t))) return have;
  const wrap = document.createElement('div');
  wrap.className = cls;
  el.parentNode.insertBefore(wrap, el);
  wrap.appendChild(el);
  return wrap;
}

// a resize or a scroll moves the ink without animating the slide: the indicator is
// following its tab, not travelling to a new one
function replace(inkEl, run) {
  if (!inkEl) return;
  inkEl.style.transition = 'none';
  run();
  requestAnimationFrame(() => { inkEl.style.transition = ''; });
}

/* ====================== a menu follows the scroll ====================== */

/* A menu whose links point at ids on this page marks the section ON SCREEN, not
   only the one last clicked. One helper serves the navbar's links, the sidebar's
   rows and an anchor tab row: one passive scroll listener per menu, coalesced to
   a frame, and the controller's own activate path does the marking, so the ink
   and the dot move exactly as a click moves them.

   "On screen" is the last target whose top has passed its own line, the target's
   computed `scroll-margin-top`: the exact offset an anchor jump lands the element
   at. tokens.css gives every `[id]` calc(--pin-top + --space-2), and a page may
   override it, as the sheet's .ref-entry does. Above every target's line the
   first target in document order is marked. At the end of a page that actually
   scrolls, the last linked section wins, so a closing section too short to reach
   the line still marks its own link. A link naming another page, or no target at
   all, is never marked by the scroll; a target that paints a 0x0 box is skipped. A
   menu holding no in-page anchor gets no listener.

   The links are read from the menu on every sync and the click hold is delegated
   to the menu, so a consumer that re-renders the rows inside a kept menu keeps
   the follow; a menu that leaves the document drops its listeners. */
function followSections(menu, selector, activate) {
  const pairsNow = () => [...menu.querySelectorAll(selector)].map(link => {
    const href = link.getAttribute('href') || '';
    const target = href.length > 1 && href[0] === '#' && document.getElementById(href.slice(1));
    return target ? { link, target } : null;
  }).filter(Boolean);
  if (!pairsNow().length) return;

  // each target's own scroll-margin-top, read at sync time so a resize that
  // re-derives --pin-top, or a page's own override, is seen immediately
  const lineOf = target => parseFloat(getComputedStyle(target).scrollMarginTop) || 0;

  /* A CLICK OWNS ITS MARK. Its landing is often short of the line, or at the
     page's end where the last section wins: without this, the reader clicks a
     row and the mark leaves it a frame later. The click is in force while the
     page still sits where the jump put it; any real scroll hands the mark back
     to the reader. */
  let clicked = null;
  let landed = null;
  menu.addEventListener('click', e => {
    const link = e.target.closest?.(selector);
    if (!link || !menu.contains(link)) return;
    clicked = link;
    landed = null;
    requestAnimationFrame(() => { landed = scrollY; });
  });

  /* A row marked by the scroll may sit outside its own scrolling list (a long
     sidebar): bring it into that list's box, never the page's. */
  const reveal = link => {
    const box = link.closest('.sidebar-nav');
    if (!box || box.scrollHeight <= box.clientHeight) return;
    const r = link.getBoundingClientRect();
    const top = r.top - box.getBoundingClientRect().top + box.scrollTop;
    scrollIntoBox(box, top, top + r.height);
  };

  let frame = 0;
  const sync = () => {
    frame = 0;
    if (!menu.isConnected) {
      removeEventListener('scroll', queue);
      removeEventListener('resize', queue);
      return;
    }
    if (clicked) {
      if (clicked.isConnected && (landed === null || Math.abs(scrollY - landed) <= 2)) return;
      clicked = null;
    }
    const pairs = pairsNow();
    let pick = null;
    let top = -Infinity;
    const boxed = [];
    for (const p of pairs) {
      const r = p.target.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;   // display:none reads top 0
      boxed.push(p);
      /* A jump lands the target exactly ON its line, and a section's place on a
         fractional page position can put its top a hair below it: without the 1px
         the mark would fall back to the previous section on the click's own
         landing. */
      if (r.top <= lineOf(p.target) + 1 && r.top > top) { top = r.top; pick = p; }
    }
    if (!boxed.length) return;
    const page = document.scrollingElement;
    /* the page-end rule only applies to a page that actually scrolls: on a short
       page the expression is true at scrollTop 0 from the first frame, pinning
       the last section forever. It overrides the scroll-derived pick, since a
       closing section too short to reach the line still marks its own link. */
    if (page.scrollHeight > page.clientHeight
        && page.scrollTop + innerHeight >= page.scrollHeight - 1) {
      pick = boxed.reduce((a, p) =>
        a.target.compareDocumentPosition(p.target) & Node.DOCUMENT_POSITION_FOLLOWING ? p : a);
    }
    /* above every target's line the first target in document order is on screen,
       so it is marked, or a fast return to the top leaves the last mark stuck */
    if (!pick) {
      pick = boxed.reduce((a, p) =>
        a.target.compareDocumentPosition(p.target) & Node.DOCUMENT_POSITION_PRECEDING ? p : a);
    }
    if (pick && !pick.link.classList.contains('active')) {
      activate(pick.link);
      reveal(pick.link);
    }
  };
  /* A reveal, or an image arriving late, moves a section's top after the scroll
     has stopped: re-read once the page is still, or a section that lands ON the
     line stays out-marked by the one above it. The last staggered reveal settles
     at --dur-far plus five --stagger steps (the stagger caps at six items), so
     the second read waits past that, read off the tokens. */
  const root = getComputedStyle(document.documentElement);
  const tokenMs = name => {
    const v = root.getPropertyValue(name).trim();
    return parseFloat(v) * (v.endsWith('ms') ? 1 : 1000) || 0;
  };
  let settle = 0;
  const queue = () => {
    if (!frame) frame = requestAnimationFrame(sync);
    clearTimeout(settle);
    settle = setTimeout(sync, tokenMs('--dur-far') + 5 * tokenMs('--stagger') + 20);
  };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  sync();
}

/* ============================== tabs ============================== */

/* Underline tabs with a sliding ink, and boxed segments with a sliding pill.

   `data-tabs="group-id"` groups tabs that live in different wraps and `data-panel`
   names each one's panel. BOTH ARE OPTIONAL: with neither, the wrap is the group
   and the control just moves its own marker, which is what a segmented control
   with no panels needs. Keying only on `data-tabs` is why every page carrying a
   panel-less boxed control had a hand-written copy of this. */
const TAB_WRAP = '.tabs-wrap, .tabs-boxed-wrap';

/* A tab or a segment whose `data-panel` names an element on the page controls
   it; an id naming nothing gets no `aria-controls`, which would point at
   nothing, and one the markup wrote stands. */
function controlPanel(tab) {
  const panel = tab.dataset.panel;
  if (panel && !tab.hasAttribute('aria-controls') && document.getElementById(panel)) tab.setAttribute('aria-controls', panel);
}

/* A segmented control is ONE tab stop. The selected segment holds the stop,
   arrows move the selection and the focus together, Home and End jump to the
   ends, and the selected segment is announced, because a track paints nothing
   an assistive technology can read. The radio pattern moves on all four arrows;
   a row under the tab model moves on the horizontal pair alone. */
function markBoxes(wrap) {
  const boxes = [...wrap.querySelectorAll('.tab-box')];
  /* A `tab` with no tablist is invalid ARIA, and the wrap may arrive without the
     role. With no active segment nothing is announced selected: the stop sits on
     the first segment so the group stays reachable, but the paint and the
     announcement cannot drift apart. */
  const on = boxes.find(b => b.classList.contains('active')) || null;
  const stop = on || boxes[0];
  /* A TAB PROMISES A TABPANEL. A track whose segments name no panel is a value
     picker, so it is a radiogroup of radios carrying `aria-checked`; one whose
     segments name a panel keeps the tab model and `aria-selected`. Either way the
     group is one tab stop, arrows move the selection and the focus, and Home and
     End take the ends. */
  const paneled = boxes.some(b => b.hasAttribute('aria-controls') || b.dataset.panel);
  wrap.setAttribute('role', paneled ? 'tablist' : 'radiogroup');
  boxes.forEach(b => {
    b.tabIndex = b === stop ? 0 : -1;
    b.setAttribute('role', paneled ? 'tab' : 'radio');
    b.setAttribute(paneled ? 'aria-selected' : 'aria-checked', String(b === on));
    b.removeAttribute(paneled ? 'aria-checked' : 'aria-selected');
    controlPanel(b);
  });
  return boxes;
}

/* ArrowRight and ArrowLeft step through the segments as they are drawn, read off
   their geometry at the keypress: `dir`, CSS `direction`, a reversed track and
   `order` all move what is on the right, and a page may change any of them after
   wiring. Segments sharing a centre sort stably back to the markup. The order
   holds for a track on one line: centres alone interleave one that breaks onto
   a second line. Every other key keeps the markup order. Both ends wrap. */
function segmentFor(key, live, i, radio) {
  const n = live.length;
  const across = { ArrowRight: 1, ArrowLeft: -1 }[key];
  if (across) {
    const drawn = live
      .map(b => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2, b]; })
      .sort((p, q) => p[0] - q[0])
      .map(([, b]) => b);
    return drawn[(drawn.indexOf(live[i]) + across + n) % n];
  }
  const step = { Home: -i, End: n - 1 - i, ...(radio ? { ArrowDown: 1, ArrowUp: -1 } : {}) }[key];
  return step === undefined ? null : live[(i + step + n) % n];
}

/* An underline row is a tablist when its markup says so or its tabs name a panel,
   and a tablist's buttons read as plain buttons until each carries `tab` and its
   selected state: the paint moves on `.active`, so the announcement is re-derived
   from it at boot and on every switch, and a tab naming a panel controls it
   (`controlPanel`). A row of section anchors is left alone. */
function markTabRow(row) {
  const tabs = [...row.querySelectorAll('.tab')];
  const paneled = tabs.some(t => t.hasAttribute('aria-controls') || t.dataset.panel);
  if (!paneled && row.getAttribute('role') !== 'tablist') return;
  row.setAttribute('role', 'tablist');
  tabs.forEach(t => {
    t.setAttribute('role', 'tab');
    t.setAttribute('aria-selected', String(t.classList.contains('active')));
    controlPanel(t);
  });
}

/* `scope` is the subtree to wire, the whole document by default; a popover passes its
   own panel each time it opens, so tabs written into it after load are wired then. */
export function initTabs(scope = document) {
  /* What a wrap with no pill cost a real page: its segments
     cross-faded their own backgrounds instead. The two read identical
     AT REST, which is why no screenshot could fail on it; measured 60ms into a
     click, the sheet's pill at translate 24.55 on its way to 42.42 against that
     page's nothing. The boxed pill paints under its segments, so it goes
     first. */
  /* The underline ink rides the TAB ROW, never the wrap: a wrap may hold its
     panels too (the sheet's specimen nests them), and the row is the box the
     ink underlines whatever else the wrap contains. The boxed pill's track is
     the wrap itself, so the two branch here. */
  const inkFor = wrap => {
    if (!wrap) return null;
    if (wrap.classList.contains('tabs-boxed-wrap')) return ownChild(wrap, 'tabs-boxed-ink', { first: true });
    // no row, no ink: an ink with no rail resolves against an ancestor the
    // component does not own
    const tabsRow = wrap.querySelector(':scope > .tabs');
    if (!tabsRow) return null;
    // the rail is hoisted, never queried inline: the builder args are parsed with
    // a flat scan that closes at the first `)`
    return ownChild(tabsRow, 'tab-ink');
  };
  const wraps = () => document.querySelectorAll(TAB_WRAP);
  const placeWrap = wrap => {
    const ink = inkFor(wrap);
    if (!ink) return;
    const boxed = ink.classList.contains('tabs-boxed-ink');
    // the rail is the ink's own parent, so geometry and paint cannot disagree
    placeFrom(ink.parentElement, ink, boxed ? '.tab-box.active' : '.tab.active');
    if (boxed) wrap.classList.add('has-ink');
  };

  /* A tab and an anchor tab differ only in what the click means: a tab swaps a
     panel, an anchor names a section on this page. Both mark through this one
     path, so a scroll-driven mark re-places the ink exactly as a click does. */
  const activate = btn => {
    const wrap = btn.closest(TAB_WRAP);
    const kind = btn.classList.contains('tab-box') ? '.tab-box' : '.tab';
    const group = btn.dataset.tabs;
    const peers = group
      ? [...document.querySelectorAll(`[data-tabs="${group}"]`)]
      : [...(wrap ? wrap.querySelectorAll(kind) : [btn])];
    peers.forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    if (wrap && wrap.classList.contains('tabs-boxed-wrap')) markBoxes(wrap);
    // a data-tabs group can span rows, so every row holding a peer is re-marked
    new Set(peers.map(b => b.closest('.tabs')).filter(Boolean)).forEach(markTabRow);

    // a group whose panels the page hides with the attribute moves the attribute too
    const panels = [...new Set(peers.map(b => b.dataset.panel))].map(id => id && document.getElementById(id)).filter(Boolean);
    const byAttribute = panels.some(el => el.hidden);
    panels.forEach(el => {
      el.classList.remove('active');
      if (byAttribute) el.hidden = true;
    });
    const panel = btn.dataset.panel && document.getElementById(btn.dataset.panel);
    if (panel) {
      panel.classList.add('active');
      panel.hidden = false;
    }

    // a data-tabs group can span wraps, so every wrap holding a peer re-places
    new Set(peers.map(b => b.closest(TAB_WRAP)).filter(Boolean))
      .forEach(placeWrap);
  };

  scope.querySelectorAll('.tab, .tab-box').forEach(btn => {
    if (!once(btn, 'uiTab')) return;
    btn.addEventListener('click', () => activate(btn));
  });
  scope.querySelectorAll('.tabs').forEach(markTabRow);

  scope.querySelectorAll('.tabs-boxed-wrap').forEach(wrap => {
    const boxes = markBoxes(wrap);
    if (!boxes.length || !once(wrap, 'uiTabKeys')) return;
    wrap.addEventListener('keydown', e => {
      // a key held with Alt, Control or Meta belongs to the browser or the OS
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      /* re-read at the keypress: the documented re-init follows a re-render, and
         a list captured at wiring holds the segments the render replaced */
      const live = [...wrap.querySelectorAll('.tab-box')];
      const i = live.indexOf(document.activeElement);
      if (i < 0) return;
      const radio = wrap.getAttribute('role') === 'radiogroup';
      const next = segmentFor(e.key, live, i, radio);
      if (!next) return;
      e.preventDefault();
      next.click();
      next.focus();
    });
  });

  /* A row made only of anchor tabs is a menu of sections, so it follows the
     scroll. A row holding any panel tab swaps content, and one active tab cannot
     mean both a panel and a section, so it never does. */
  scope.querySelectorAll(TAB_WRAP).forEach(wrap => {
    const tabs = [...wrap.querySelectorAll('.tab')];
    const anchors = tabs.filter(t => t.matches('a[href^="#"]'));
    if (anchors.length && anchors.length === tabs.length && once(wrap, 'uiTabFollow')) {
      followSections(wrap, 'a.tab[href^="#"]', activate);
    }
  });

  // first placement, after layout
  requestAnimationFrame(() => scope.querySelectorAll(TAB_WRAP).forEach(placeWrap));
  if (once(document.body, 'uiTabsResize')) {
    // a resize moves the ink without animating the slide: it is following its tab,
    // not travelling to a new one
    addEventListener('resize', () => wraps().forEach(w => replace(inkFor(w), () => placeWrap(w))));
  }
}

/* ============================= navbar ============================= */

/* The tab ink's physics on the horizontal navbar, plus the bar's docking state.

   Every `.navbar-nav` holding a `.navbar-ink` is wired, and each one owns only its
   own links: a page carrying a second navbar (a narrow variant, a docs sub-bar)
   used to need a hand-written copy of this controller, and the copy drifted.
   Nothing here is required to exist; a page with no navbar wires nothing rather
   than throwing on a null lookup, which is what the pasted version did. */
export function initNavbar() {
  document.querySelectorAll('.navbar-nav').forEach(nav => {
    if (!once(nav, 'uiNavbar')) return;
    const ink = ownChild(nav, 'navbar-ink');
    const place = () => placeFrom(nav, ink, '.navbar-link.active');
    // only the row that loses the mark and the row that gains it are written: an
    // unchanged classList write still emits a class mutation (measured in Chromium
    // 2026-10-31), and a scroll-driven mark runs on every section it passes
    const mark = link => {
      nav.querySelectorAll('.navbar-link.active').forEach(l => { if (l !== link) l.classList.remove('active'); });
      if (!link.classList.contains('active')) link.classList.add('active');
      place();
    };

    nav.querySelectorAll('.navbar-link').forEach(link => {
      link.addEventListener('click', e => {
        if (link.getAttribute('href') === '#') e.preventDefault();
        mark(link);
      });
    });

    addEventListener('resize', () => replace(ink, place));
    // under 768px the band scrolls and the ink rides the content: the same contract
    nav.addEventListener('scroll', () => replace(ink, place), { passive: true });
    followSections(nav, '.navbar-link', mark);
    requestAnimationFrame(place);
  });

  /* The docking state. scrollY is the whole state: `.is-top` drops the moment the
     page moves and returns at the top, so the bar is a floating card at rest and a
     band once scrolled. Below 768px the CSS ignores it. */
  document.querySelectorAll('.navbar').forEach(bar => {
    if (!once(bar, 'uiNavbarDock')) return;
    const sync = () => bar.classList.toggle('is-top', scrollY <= 0);
    sync();
    addEventListener('scroll', sync, { passive: true });
  });
}

/* ============================= sidebar ============================ */

/* The marker is the active row's own dot, so nothing is measured or positioned:
   the controller moves one class and the CSS does the rest.

   Every `.nav-item` is wired, each owning only the rows in its own sidebar.
   Keying on `.nav-item[data-section]` left a plain sidebar inert, so a page
   with one carried a hand-written copy of these six lines. */
const FOLD_LINES = { expand: 'Expand sidebar', collapse: 'Collapse sidebar' };

export function initSidebar() {
  /* A row and a section link mark through one path, so the dot grows on a
     scroll-driven mark exactly as it grows on a click. */
  const mark = item => {
    const scope = item.closest('.sidebar') || document.body;
    scope.querySelectorAll('.nav-item').forEach(n => {
      if (n === item) return;
      if (n.classList.contains('active')) n.classList.remove('active');
      if (n.hasAttribute('aria-current')) n.removeAttribute('aria-current');
    });
    if (!item.classList.contains('active')) item.classList.add('active');
    if (item.getAttribute('aria-current') !== 'true') item.setAttribute('aria-current', 'true');
  };

  // one menu per sidebar: the rows of one column follow the scroll together
  document.querySelectorAll('.nav-item').forEach(item => {
    if (!once(item, 'uiNav')) return;
    // the row's own dot is the marker, so it belongs to the row, not to the page
    ownChild(item, 'nav-dot', { tag: 'span', first: true });
    item.addEventListener('click', () => mark(item));
    const scope = item.closest('.sidebar') || document.body;
    if (once(scope, 'uiNavFollow')) followSections(scope, '.nav-item', mark);
  });

  // the button is optional, and its own sidebar is the one it folds
  document.querySelectorAll('.sidebar-collapse').forEach(collapse => {
    const column = collapse.closest('.sidebar');
    if (!column || !once(collapse, 'uiCollapse')) return;
    const sync = () => {
      const folded = column.classList.contains('rail');
      collapse.setAttribute('aria-expanded', String(!folded));
      stateLabel(collapse, FOLD_LINES, folded ? 'expand' : 'collapse');
    };
    sync();                                     // a sidebar may ship folded
    collapse.addEventListener('click', () => { column.classList.toggle('rail'); sync(); });
  });
}

/* ========================== mobile drawer ========================= */

/* EVERY PART OF THE DRAWER IS LOOKED UP WHEN IT IS USED, never held from init: a swap
   that replaced the sidebar left every handler holding a column off the page, and that
   column's `open` re-locked the page at the next 768 crossing and on the hamburger's
   next press. `#sidebar` on the page now is the drawer, and a sidebar that has left
   the document holds nothing. */
const narrowDrawer = matchMedia('(max-width: 768px)');
// the state is read off a second list with no listener: a read of the listened one
// between a media change and the next style pass swallows its `change` event
const narrowNow = matchMedia('(max-width: 768px)');

/* ONE BRAND ACROSS THE TOPBAR AND THE DRAWER. The drawer carries its own mark
   and title, so sliding it in would paint two brands for the whole move. The
   drawer's pair carries the brand instead: its rect starts where the topbar's
   pair sits and travels to its own resting spot, and the topbar's pair is
   hidden from the first frame. One element moving, never two swapping.

   The drawer's own transform is the clock for both, so the pair
   counter-travels on the same curve: the painted position eases from the
   topbar spot to the drawer spot on an open and back on a close. A toggle sets
   the new end transform directly and the browser transitions from the one it
   is running, so an interrupt in either direction continues from where the
   pair is painted with no snap.

   The column and its logo row each clip their own children, so both lift the
   clip while the pair travels. Under reduced motion the drawer fades in place,
   so the pair does not travel at all and the drawer's own fade is the brand's
   fade. */
const drawerParts = () => {
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebar-overlay');
  const hamburger = document.getElementById('hamburger-btn');
  const topbar = hamburger?.closest('.mobile-topbar') || null;
  const logoRow = sidebar?.querySelector('.sidebar-logo');
  /* A pair is one part of the brand in both places, matched by name: a shell may
     carry the wordmark without the mark, and the two lists must not slip out of
     step. A part is found anywhere inside its bar, since a name may sit in a
     wrapper; a part missing from either side is left alone. */
  const topBrand = [];
  const drawerBrand = [];
  ['.sona', '.logo-name'].forEach(name => {
    const top = topbar?.querySelector(name);
    const drawer = logoRow?.querySelector(name);
    if (top && drawer) { topBrand.push(top); drawerBrand.push(drawer); }
  });
  return { sidebar, overlay, hamburger, topbar, topBrand, drawerBrand };
};

// per sidebar: the pair's layout position within the drawer and its natural size,
// measured on a travel's start while the pair carries no transform, and kept until
// a font swap or a resize can move them, so no travel has to clear a running
// transform to read them; and the timer of the travel in flight
const brands = new WeakMap();
const brandOf = sidebar => {
  if (!brands.has(sidebar)) brands.set(sidebar, { W: null, naturals: null, timer: 0 });
  return brands.get(sidebar);
};
const measureBrand = ({ sidebar, drawerBrand }) => {
  const brand = brandOf(sidebar);
  if (brand.naturals) return brand;
  const sb = sidebar.getBoundingClientRect();
  brand.W = sb.width;
  brand.naturals = drawerBrand.map(el => {
    const r = el.getBoundingClientRect();
    return { left: r.left - sb.left, top: r.top - sb.top, width: r.width, height: r.height };
  });
  return brand;
};

const finishBrand = (parts, open) => {
  const brand = brandOf(parts.sidebar);
  clearTimeout(brand.timer);
  brand.timer = 0;
  parts.drawerBrand.forEach(el => { el.style.transition = ''; el.style.transform = ''; });
  parts.sidebar.classList.remove('brand-travel');
  // the topbar pair shows whenever the drawer is shut or the shell is wide:
  // brand-away survives only while the open drawer holds the narrow viewport
  if (!open || !narrowNow.matches) parts.topbar?.classList.remove('brand-away');
};

// the transform that maps the pair's natural box at the closed drawer to the
// topbar spot: the one leg the topbar rect plays in
const toTop = (parts, brand, i) => {
  const n = brand.naturals[i];
  const to = parts.topBrand[i].getBoundingClientRect();
  return `translate(${to.left - n.left + brand.W}px, ${to.top - n.top}px) scale(${to.width / n.width}, ${to.height / n.height})`;
};

const travelBrand = (parts, open) => {
  const { sidebar, topbar, drawerBrand } = parts;
  const brand = measureBrand(parts);
  clearTimeout(brand.timer);
  if (open) topbar?.classList.add('brand-away');
  if (reducedMotion()) {   // no travel: the drawer's own opacity carries the fade
    drawerBrand.forEach(el => { el.style.transition = ''; el.style.transform = ''; });
    if (!open) brand.timer = setTimeout(() => finishBrand(parts, false), transMs(sidebar) + 20);
    return;
  }
  /* A close, or an interrupt in either direction, continues from the pair's
     current painted position: the browser transitions from the running
     transform, so the new transform is set directly and the drawer's own
     class toggle starts both clocks in one task. A clean open pins the pair at
     the topbar spot first, because a shut drawer's pair paints off-screen and
     must appear where the brand just was. */
  const sb = sidebar.getBoundingClientRect();
  const cleanOpen = open && sb.left <= -brand.W + 0.5;
  const legs = drawerBrand.map((el, i) => ({
    start: cleanOpen ? toTop(parts, brand, i) : '',
    end: open ? '' : toTop(parts, brand, i),
  }));
  sidebar.classList.add('brand-travel');
  if (cleanOpen) {
    drawerBrand.forEach((el, i) => { el.style.transition = 'none'; el.style.transform = legs[i].start; });
    drawerBrand[0].getBoundingClientRect();   // commit the pinned start
  }
  drawerBrand.forEach((el, i) => {
    el.style.transition = 'transform var(--dur-cross) var(--ease-out)';
    el.style.transform = legs[i].end;
  });
  brand.timer = setTimeout(() => finishBrand(parts, open), transMs(sidebar) + 20);
};

/* THE DRAWER'S STATE IS READ OFF THE SIDEBAR ON THE PAGE, at every event that can move it.
   Under 768 the column is the off-canvas drawer, and a transform moves paint, never focus:
   without `inert` its rows stay in the tab order behind a closed drawer. Above 768 the same
   column is in flow and always reachable, so the flag follows the query as well as the state.

   THE OPEN DRAWER OWNS THE PAGE like a dialog does: it covers the viewport at narrow
   widths, and a wheel over its scrim scrolled the page under it. It takes the one shared
   hold, and the 768 query is part of the state, since above it the same column is in flow
   and leaves the page alone. The hold traps focus the way a dialog's does: the lock stops
   the wheel, never Tab, which walked out of the drawer onto controls painted under the
   scrim. The scrim stays live, since a press on it is one of the ways out; the topbar goes
   dead with the page, because its one control only opens a drawer that is already open.

   A hold on a sidebar that is not the one on the page now is released, and with no sidebar
   at all the scrim and the toggle read shut and the topbar shows its brand. */
let drawerSeen = null;
let drawerWired = false;
const syncDrawer = parts => {
  const { sidebar, overlay, hamburger, topbar } = parts;
  const open = !!sidebar?.classList.contains('open');
  const holds = open && narrowNow.matches;
  drawerSeen = sidebar;
  if (sidebar) sidebar.inert = narrowNow.matches && !open;
  overlay?.classList.toggle('open', open);
  hamburger?.setAttribute('aria-expanded', String(open));
  holders.filter(h => h.drawer && h.node !== sidebar).forEach(h => freePage(h.node));
  if (holds) holdPage(sidebar, { trap: true, keep: overlay ? [overlay] : [], release: releaseDrawerLeft, drawer: true });
  else if (sidebar) freePage(sidebar);
  if (!holds && !(sidebar && brandOf(sidebar).timer)) topbar?.classList.remove('brand-away');
  // the drawer's own `inert` write is not the trap's: re-derive, so an overlay above it
  // keeps the drawer out of its tab order at any width
  syncTrap();
};

// a sidebar that held the page and left it hands focus back to the hamburger
function releaseDrawerLeft() {
  if (!drawerSeen || drawerSeen.isConnected) return;
  const left = drawerSeen;
  const held = holders.some(h => h.node === left);
  clearTimeout(brands.get(left)?.timer);
  const parts = drawerParts();
  syncDrawer(parts);
  if (held) refocus(left, parts.hamburger);
}
// a sidebar that lands on the page reads its state before anything presses
const syncDrawerLanded = () => {
  if (drawerWired && document.getElementById('sidebar') !== drawerSeen) syncDrawer(drawerParts());
};

const setDrawerOpen = open => {
  const parts = drawerParts();
  const { sidebar, hamburger } = parts;
  if (!sidebar) { syncDrawer(parts); return; }
  // the brand's move is what the drawer's own class starts, so both go in one task
  if (narrowNow.matches && parts.topBrand.length && parts.drawerBrand.length) travelBrand(parts, open);
  sidebar.classList.toggle('open', open);
  const held = sidebar.contains(document.activeElement) || document.activeElement === document.body;
  syncDrawer(parts);
  // the trap inerts the hamburger under the focus, so focus moves into the
  // drawer with it, and comes back to the hamburger on the way out
  if (open && narrowNow.matches) {
    // the first candidate that renders: the rail's collapse button sits first
    // and is hidden in drawer mode, where focus() on it does nothing
    const shown = sel => [...sidebar.querySelectorAll(sel)].find(el => el.getClientRects().length);
    const into = shown('.nav-item.active')
      || shown('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])');
    into?.focus({ preventScroll: true });
  }
  if (!open && held) hamburger?.focus({ preventScroll: true });
};

export function initDrawer() {
  const parts = drawerParts();
  if (!parts.sidebar) return;
  if (once(document.body, 'uiDrawerPage')) {
    drawerWired = true;
    watchSwaps();
    // above 768 the column is in flow and its own pair is the brand again; back
    // under it with the drawer still open, the drawer's pair is the brand again
    narrowDrawer.addEventListener('change', () => {
      const now = drawerParts();
      syncDrawer(now);
      if (!now.sidebar) return;
      if (!narrowNow.matches) finishBrand(now, true);
      else if (now.sidebar.classList.contains('open')) now.topbar?.classList.add('brand-away');
    });
    // a font swap or a resize moves the pair's natural box; re-measure on the next
    // travel, never mid-flight, where the pair carries a running transform
    const stale = () => {
      const brand = brands.get(document.getElementById('sidebar'));
      if (brand && !brand.timer) brand.naturals = null;
    };
    addEventListener('resize', stale);
    document.fonts?.addEventListener('loadingdone', stale);
    addEventListener('keydown', e => {
      if (e.key === 'Escape' && document.getElementById('sidebar')?.classList.contains('open')) setDrawerOpen(false);
    });
  }
  // a drawer the page authors open boots with its scrim and its toggle's state
  syncDrawer(parts);
  if (parts.hamburger && once(parts.hamburger, 'uiDrawer')) parts.hamburger.addEventListener('click', () => setDrawerOpen(true));
  if (parts.overlay && once(parts.overlay, 'uiDrawer')) parts.overlay.addEventListener('click', () => setDrawerOpen(false));
  document.querySelectorAll('.nav-item, .navbar-link').forEach(item => {
    if (once(item, 'uiDrawerRow')) item.addEventListener('click', () => { if (innerWidth <= 768) setDrawerOpen(false); });
  });
}

/* ====================== switches and their rows ====================== */

/* A `.toggle` is a real button carrying `aria-pressed`, so the state and the
   semantics move together and never disagree.

   THE ROW IS THE TARGET: a coarse pointer gets its room from the
   row (44px on a toggle's own label, 56 on a setting row) and the control keeps
   its proportions, so the row has to be clickable or that room buys nothing. The guard skips a click that landed on another
   control, so the control's own handler runs once and the row cannot double-toggle
   it. Every page carrying a settings panel had written this by hand. */
export function initToggles() {
  document.querySelectorAll('.toggle').forEach(t => {
    if (t.disabled || !once(t, 'uiToggle')) return;
    t.addEventListener('click', () => {
      t.setAttribute('aria-pressed', String(t.classList.toggle('on')));
    });
  });

  document.querySelectorAll('.toggle-wrap, .setting-row').forEach(row => {
    if (!once(row, 'uiRowTarget')) return;
    row.addEventListener('click', e => {
      if (isControl(e.target)) return;
      row.querySelector('.toggle:not(:disabled)')?.click();
    });
  });
}

/* ============================ disclosure ========================== */

/* `details` has no disabled state, so a row that cannot act says so with
   aria-disabled and the summary stays focusable to announce why. Its click IS
   the toggle (keyboard Enter and Space ride the same event), so cancelling the
   click cancels the row; the costume lives in components.css beside the
   accordion. */
export function initDisclosures() {
  document.querySelectorAll('.disclosure[aria-disabled="true"] > summary').forEach(s => {
    if (!once(s, 'uiDisclosure')) return;
    s.addEventListener('click', e => e.preventDefault());
  });
}

/* ============================== select ============================ */

/* The trigger keeps DOM focus for the whole interaction and the panel is a listbox,
   so the arrow-key row is named by aria-activedescendant instead of being focused.
   Escape therefore always lands back on the control that opened. */
const selectControllers = [];
// each multi-select's options in the order they were picked; a re-init reuses
// the list, because the listeners the first adapter wired are still the live ones
const selectOrder = new WeakMap();
// `aria-describedby` names an id, and the count's note is the controller's own
let noteSeq = 0;

/* One observer for every multi-select's trigger. The chip row's fit is a
   function of the room the trigger has, so a width change renders the row the
   way a pick does; frames are coalesced, one per pending trigger. */
const chipFits = new WeakMap();       // trigger -> its render
const chipObserved = new WeakMap();   // root -> the trigger handed to the observer
const chipPending = new WeakSet();    // renders waiting on a frame
const chipWatched = new WeakSet();    // triggers the observer holds now
let chipObserver = null;

const watchChips = (root, trigger, render) => {
  chipObserver ??= new ResizeObserver(entries => {
    for (const { target } of entries) {
      const fit = chipFits.get(target);
      /* a page that drops its multi-select takes the trigger out of the
         document, and the observer would keep the row and re-fit it off screen;
         the entry reported on the way out is where it lets go */
      if (!target.isConnected) {
        chipObserver.unobserve(target);
        chipFits.delete(target);
        chipWatched.delete(target);
        continue;
      }
      if (!fit || chipPending.has(fit)) continue;
      chipPending.add(fit);
      requestAnimationFrame(() => { chipPending.delete(fit); fit(); });
    }
  });
  chipFits.set(trigger, render);
  const prev = chipObserved.get(root);
  if (prev === trigger && chipWatched.has(trigger)) return;
  if (prev && prev !== trigger) { chipObserver.unobserve(prev); chipWatched.delete(prev); }
  chipObserved.set(root, trigger);
  chipWatched.add(trigger);
  chipObserver.observe(trigger);
};

/* A select in a closed dialog or a hidden tab has no box, and a twin's computed width
   reads `max-content` there, so its width floor waits for the first box it gets. One
   observer serves every waiting select. The fit sits below the `once` guard, so nothing
   comes back for a select that lost its place here: the keys stay weak instead of being
   swept, and a select taken out while it waits still fits once it is back and shown. */
const fitWaiting = new WeakMap();
const fitObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    if (!target.getClientRects().length) continue;
    const fit = fitWaiting.get(target);
    fitObserver.unobserve(target);
    fitWaiting.delete(target);
    fit?.();
  }
});
const fitOnceShown = (root, fit) => {
  fitWaiting.set(root, fit);
  fitObserver.observe(root);
};

export function initSelect() {
  document.querySelectorAll('.select').forEach((root, i) => {
    const trigger = root.querySelector('.select-trigger');
    const menu = root.querySelector('.select-menu');
    const options = [...root.querySelectorAll('[role="option"]')];
    const empty = root.querySelector('.palette-empty');

    /* A div trigger stays focusable under aria-disabled (that is the pattern:
    it can announce why it cannot act), and an input's disabled state stops its
    own events but not a clear sitting beside it, so every activation path
    reads the state here rather than trusting the pointer's `none`. It has to
    exist before the adapter builds: the multi adapter wires chip listeners at
    construction, and a root the guards below return early for (its menu not
    rendered yet) would leave this in its dead zone and throw at the first
    chip click. */
    const dead = () => trigger.disabled || trigger.getAttribute('aria-disabled') === 'true';
    // the same dead zone: a chip's remove announces, and it is wired at construction
    const announce = () => root.dispatchEvent(
      new CustomEvent('change', { bubbles: true, detail: { value: root.dataset.value } }));
    const selectOnly = opt => options.forEach(o => o.setAttribute('aria-selected', String(o === opt)));

    // one value surface per shape: the shipped .select-value, an <input>
    // trigger's value (combobox), or the chips in a multi-select trigger
    const valueAdapter = valueEl => valueEl && ({
      read: () => valueEl.textContent.trim(),
      value: () => valueEl.textContent.trim(),
      pick(opt) {
        selectOnly(opt);
        valueEl.textContent = opt.textContent.trim();
        return true;
      },
      clear() {},
    });
    const comboAdapter = (root, trigger) => {
      let committed = trigger.value.trim();
      const showAll = () => { options.forEach(o => { o.hidden = false; }); if (empty) empty.hidden = true; };
      return {
        read: () => committed,
        value: () => committed,
        // every open starts from the committed value with the full list, so a
        // query a blur left behind cannot pin the panel to one match
        onOpen: () => { trigger.value = committed; showAll(); },
        pick(opt) {
          selectOnly(opt);
          committed = opt.textContent.trim();
          trigger.value = committed;
          return true;
        },
        clear: () => { committed = ''; trigger.value = ''; showAll(); },
        restore: () => { trigger.value = committed; showAll(); },
      };
    };
    /* THE CHIP ROW IS THE CONTROLLER'S, derived from the options: a page writes
       the options and their `aria-selected` state, and every chip plus the fold
       is built from that, so a chip and the option behind it cannot disagree.
       Selection ORDER is not option order, so the list below is the order the
       picks happened in and every path renders the row from it. The list lives
       outside the adapter because a re-init builds a second one over the same
       chips, and the once-marked listeners of the first still run. */
    const multiAdapter = (root, trigger) => {
      const chips = root.querySelector('.select-chips');
      const compact = root.classList.contains('select-compact');
      const labelOf = opt => opt.textContent.trim();
      const isFold = el => el.classList.contains('select-chip-more');
      const order = selectOrder.get(root) ?? [];
      selectOrder.set(root, order);
      for (let i = order.length - 1; i >= 0; i--) {
        if (order[i].getAttribute('aria-selected') !== 'true') order.splice(i, 1);
      }
      options.forEach(o => {
        if (o.getAttribute('aria-selected') === 'true' && !order.includes(o)) order.push(o);
      });
      const picked = () => order.map(labelOf).join(', ');
      const sync = () => { root.dataset.value = picked(); };
      // the fold is read off the box, never remembered: a re-init builds a
      // second adapter over the same chips, and a remembered node outlives it
      const foldIn = () => chips && chips.querySelector(':scope > .select-chip-more');
      /* THE COUNT RIDES THE TRIGGER'S DESCRIPTION, never a child of the
         combobox: a combobox owns a listbox or a textbox and nothing else, so a
         note inside it is outside what the role allows. The sentence lives in a
         visually hidden span beside the trigger and `aria-describedby` points at
         it, which leaves the trigger's own name to the chips. */
      const noteIn = () => root.querySelector(':scope > [data-select-note]');
      const setNote = text => {
        const el = text ? ownChild(root, 'sr-only', { tag: 'span', ariaHidden: false }) : noteIn();
        if (!el) return;
        el.setAttribute('data-select-note', '');
        el.id ||= `select-more-${++noteSeq}`;
        el.textContent = text;
        const ids = (trigger.getAttribute('aria-describedby') || '')
          .split(/\s+/).filter(id => id && id !== el.id);
        if (text) ids.push(el.id);
        if (ids.length) trigger.setAttribute('aria-describedby', ids.join(' '));
        else trigger.removeAttribute('aria-describedby');
      };

      const chipFor = lbl => chips && [...chips.children].find(c =>
        c.classList.contains('select-chip') && !isFold(c)
        && c.querySelector('span')?.textContent === lbl);
      const removeChip = chip => {
        if (dead()) return;
        const at = order.findIndex(o => labelOf(o) === chip.querySelector('span')?.textContent);
        if (at >= 0) {
          order[at].setAttribute('aria-selected', 'false');
          order.splice(at, 1);
        }
        renderChips();
        sync();
        announce();
      };
      // one wiring path for a chip whatever created it: the root's once mark
      // never covers one, since construction wires before that guard runs
      const wireChip = chip => {
        if (!once(chip, 'uiSelectChip')) return;
        chip.addEventListener('click', e => { e.stopPropagation(); removeChip(chip); });
      };
      const buildChip = lbl => {
        const chip = ownChild(chips, 'tag filter-chip select-chip',
          { tag: 'button', reuse: false, ariaHidden: false });
        chip.type = 'button';
        chip.setAttribute('aria-label', label(root, 'remove', 'Remove {label}', { label: lbl }));
        chip.innerHTML = '<span></span><svg class="icon close" aria-hidden="true"><use href="#i-x"/></svg>';
        chip.querySelector('span').textContent = lbl;
        wireChip(chip);
        return chip;
      };
      /* Every path renders the whole row: chips in selection order, then the
         room. A `.select-compact` trigger keeps one line, so the chips that fit
         before the caret stay shown and the rest fold into one `+N` counting
         them; any other trigger wraps and grows, so it folds nothing. */
      const renderChips = () => {
        if (!chips) return;
        const labels = order.map(labelOf);
        [...chips.children].forEach(c => {
          if (!c.classList.contains('select-chip') || isFold(c)) return;
          if (!labels.includes(c.querySelector('span')?.textContent)) c.remove();
        });
        let prev = null;
        const row = order.map(opt => {
          const lbl = labelOf(opt);
          const chip = chipFor(lbl) ?? buildChip(lbl);
          const at = prev ? prev.nextSibling : chips.firstChild;
          if (chip !== at) chips.insertBefore(chip, at);
          chip.hidden = false;
          prev = chip;
          return chip;
        });
        /* the room is the row's CONTENT box, where the chips lay out; a fit
           read against clientWidth spends the padding the clip edge holds.
           The widths are computed, since a rect read while the chip-in
           entrance runs carries its 0.85 scale and under-measures every chip,
           so the row painted past the clip once it landed (measured at 390). */
        const chipsStyle = getComputedStyle(chips);
        const room = compact && labels.length
          ? chips.clientWidth - (parseFloat(chipsStyle.paddingLeft) || 0) - (parseFloat(chipsStyle.paddingRight) || 0)
          : 0;
        const gap = parseFloat(chipsStyle.columnGap) || 0;
        const widths = row.map(c => parseFloat(getComputedStyle(c).width));
        const run = k => widths.slice(0, k).reduce((sum, w) => sum + w, 0) + gap * Math.max(0, k - 1);
        let fit = labels.length;
        if (!room || run(fit) <= room) {
          foldIn()?.remove();
          setNote('');
          return;
        }
        const fold = foldIn() ?? ownChild(chips, 'tag filter-chip select-chip select-chip-more',
          { tag: 'span', ariaHidden: false });
        /* the digits are a glyph: what they count is announced by the note
           below, so the fold itself stays out of the accessibility tree */
        fold.setAttribute('aria-hidden', 'true');
        // the fold's own width shrinks with its digits, so each candidate count
        // is measured with the count that candidate would print
        for (fit = labels.length - 1; fit >= 0; fit--) {
          fold.textContent = '+' + (labels.length - fit);
          if (run(fit) + (fit ? gap : 0) + parseFloat(getComputedStyle(fold).width) <= room) break;
        }
        // a row too narrow for even the fold hides every chip; the note names
        // the hidden total, never one more than the row holds
        setNote(label(root, 'more', '{count} more selected', { count: labels.length - Math.max(0, fit) }));
        row.slice(Math.max(0, fit)).forEach(c => { c.hidden = true; });
        chips.append(fold);
      };
      // the fold looks like a chip, but it is summary text: wiring it as
      // removable deletes the indicator on the click that should open
      chips?.querySelectorAll('.select-chip:not(.select-chip-more)').forEach(wireChip);
      return {
        render: renderChips,
        read: picked,
        value: () => root.dataset.value,
        pick(opt) {
          const on = opt.getAttribute('aria-selected') === 'true';
          opt.setAttribute('aria-selected', String(!on));
          const at = order.indexOf(opt);
          if (on && at >= 0) order.splice(at, 1);
          if (!on && at < 0) order.push(opt);
          renderChips();
          sync();
          return false;   // aria-multiselectable: a toggle does not close the panel
        },
        clear() {
          options.forEach(o => o.setAttribute('aria-selected', 'false'));
          order.length = 0;
          renderChips();
          sync();
        },
      };
    };

    const adapter = !trigger ? null
      : root.classList.contains('select-multi') ? multiAdapter(root, trigger)
      : trigger.tagName === 'INPUT'             ? comboAdapter(root, trigger)
      : valueAdapter(root.querySelector('.select-value'));
    if (!trigger || !menu || !options.length || !adapter) return;
    // above the once guard: a select taken out and put back is re-observed on the
    // next init(), after the observer let go of it on the way out
    if (adapter.render) watchChips(root, trigger, adapter.render);
    if (!once(root, 'uiSelect')) return;

    menu.id ||= `select-${i}-menu`;
    trigger.setAttribute('aria-controls', menu.id);
    options.forEach((o, j) => { o.id ||= `select-${i}-opt-${j}`; });

    // the width floor: the trigger's text is only the selected value, so left
    // to itself a select in a flex row sizes to it, the open panel outgrows the
    // shut state and every pick moves the width. Measured after the row reaches
    // the document (a detached tree has no layout, so offsetWidth reads 0) and,
    // unless every face the options need was already loaded, again through an
    // explicit fonts.load, since fonts.ready can resolve before a lazy face even
    // starts. Pinned at the panel's corner so its box never extends the
    // scroller's overflow. The floor is the larger of two needs: the widest row
    // plus the menu's gutter and border, and the shut trigger holding the widest
    // text it can show. A row's padding is not the trigger's, so that second
    // need is read off a twin of the trigger, whose value holds every text at
    // once: its own padding, border, gap and caret are in the box it measures.
    const makeSizer = text => {
      const sizer = document.createElement('span');
      sizer.className = 'menu-item';
      sizer.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;top:0;left:0;';
      sizer.textContent = text;
      return sizer;
    };
    const makeTwin = () => {
      const twin = trigger.cloneNode(true);
      const value = twin.querySelector('.select-value');
      if (!value) return null;
      const line = text => Object.assign(document.createElement('div'), { textContent: text });
      value.replaceChildren(line(value.textContent), ...options.map(opt => line(opt.textContent.trim())));
      twin.removeAttribute('id');
      twin.style.cssText = 'position:absolute;visibility:hidden;top:0;left:0;width:max-content;';
      return twin;
    };
    const fitLongest = () => {
      if (!root.getClientRects().length) { fitOnceShown(root, fitLongest); return; }
      const sizers = options.map(opt => makeSizer(opt.textContent));
      const twin = makeTwin();
      menu.append(...sizers);
      if (twin) root.append(twin);
      const removeProbes = () => [...sizers, twin].forEach(probe => probe?.remove());
      // texts land in one write pass, widths are read in the NEXT frame and
      // the floor + cleanup one frame after that: reads interleaved with
      // writes force a full-document layout per option, while the shared read
      // frame settles every select armed in the same swap on one flush
      requestAnimationFrame(() => {
        if (!root.getClientRects().length) { removeProbes(); fitLongest(); return; }
        let widest = 0;
        sizers.forEach(sizer => { widest = Math.max(widest, sizer.offsetWidth); });
        // computed, since a rect would carry a running ancestor's scale; rounded
        // up, since a floor under the text's fractional width lets a pick move it
        const floor = Math.ceil(Math.max(widest + 10, twin ? parseFloat(getComputedStyle(twin).width) : 0));
        requestAnimationFrame(() => {
          root.style.minWidth = floor + 'px';
          // a setting row on a touch screen caps the floor at its own column
          root.style.setProperty('--select-floor', floor + 'px');
          removeProbes();
        });
      });
    };
    requestAnimationFrame(fitLongest);
    // a face is in use only once text that needs it has rendered: a deferred
    // unicode-range subset leaves fonts.status at "loaded" while check() is
    // still false for the options' own text, and fonts.ready alone never
    // starts such a face
    const optionText = options.map(opt => opt.textContent).join(' ');
    // a face still loading now means the first fit measured the fallback, and
    // check() reads true by the time fonts.ready resolves
    const loadingAtInit = document.fonts.status !== 'loaded';
    document.fonts.ready.then(() => {
      if (!root.isConnected) return;
      // the load spec is read off a live twin: a detached one carries no
      // cascade, so the face the fit measures in would never be named
      const probe = makeSizer('');
      menu.appendChild(probe);
      const font = getComputedStyle(probe).font;
      probe.remove();
      const ready = document.fonts.check(font, optionText);
      if (ready && !loadingAtInit) return;
      (ready ? Promise.resolve() : document.fonts.load(font, optionText)).then(() => {
        fitLongest();
        // a chip's width is the face's: the row re-fits once the real one is in
        adapter.render?.();
      });
    });

    const visible = () => options.filter(o => !o.hidden);
    const selectedVisible = () => {
      const vis = visible();
      const at = vis.findIndex(o => o.getAttribute('aria-selected') === 'true');
      return at >= 0 ? at : 0;
    };
    let focusIdx = selectedVisible();
    // the value surface exists from load, or a consumer reading it before the
    // first pick disagrees with what aria-selected already announces
    root.dataset.value = adapter.read();
    // the multi-select's row comes from its options, so it is rendered here
    // rather than left to whatever markup a page happened to write
    if (adapter.render) adapter.render();
    // the surface is written before the event, or a consumer reading it from the
    // change handler still sees the previous pick
    const commit = () => { root.dataset.value = adapter.value(); announce(); };
    let closingTimer = 0;
    const isOpen = () => root.classList.contains('open');
    // read off --fold, the move itself, so a token change or reduced motion
    // retimes the hold without touching this number
    const exitMs = () => transMs(root);

    const revealFocused = opt => {
      const top = opt.offsetTop;
      scrollIntoBox(menu, top, top + opt.offsetHeight);
    };

    const markFocus = idx => {
      const vis = visible();
      if (!vis.length) {
        trigger.removeAttribute('aria-activedescendant');
        options.forEach(o => o.classList.remove('focus'));
        return;
      }
      focusIdx = ((idx % vis.length) + vis.length) % vis.length;
      const opt = vis[focusIdx];
      options.forEach(o => o.classList.toggle('focus', o === opt));
      trigger.setAttribute('aria-activedescendant', opt.id);
      revealFocused(opt);
    };

    // .closing keeps the open body's rules applying while --fold runs back to 1.
    // The fold's own transitionend ends it, the same clock the panel's visibility
    // hides on, so no drawn frame carries the resting edge under a trigger still
    // wearing the open one. The timer bounds a page where no transition runs (a
    // hidden ancestor, an overridden duration); transitionrun re-arms it, because
    // a throttled frame loop can create the transition after the class lands.
    const endClosing = () => {
      clearTimeout(closingTimer);
      root.removeEventListener('transitionrun', foldEvent);
      root.removeEventListener('transitionend', foldEvent);
      root.classList.remove('closing');
    };
    const foldEvent = e => {
      if (e.target !== root || e.propertyName !== '--fold') return;
      clearTimeout(closingTimer);
      if (e.type === 'transitionend') { endClosing(); return; }
      closingTimer = setTimeout(endClosing, exitMs() + 200);
    };

    const close = ({ focus = false } = {}) => {
      if (!isOpen()) return;
      root.classList.remove('open');
      root.classList.add('closing');
      root.addEventListener('transitionrun', foldEvent);
      root.addEventListener('transitionend', foldEvent);
      clearTimeout(closingTimer);
      closingTimer = setTimeout(endClosing, exitMs() ? exitMs() + 200 : 0);
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-activedescendant');
      options.forEach(o => o.classList.remove('focus'));
      if (focus) trigger.focus({ preventScroll: true });
      // .select-up stays: dropping it mid-exit flips the panel across the trigger
    };

    const open = () => {
      if (dead() || isOpen()) return;
      clearTimeout(closingTimer);
      root.removeEventListener('transitionrun', foldEvent);
      root.removeEventListener('transitionend', foldEvent);
      root.classList.remove('closing');
      selectControllers.forEach(c => { if (c.root !== root) c.close(); });
      adapter.onOpen?.();
      // the side with room wins; visibility:hidden still lays out, so this measures
      const r = trigger.getBoundingClientRect();
      const below = innerHeight - r.bottom;
      root.classList.toggle('select-up', below < menu.offsetHeight + 8 && r.top > below);
      root.classList.add('open');
      trigger.setAttribute('aria-expanded', 'true');
      markFocus(selectedVisible());
    };

    const pick = opt => {
      if (!opt) return;
      if (adapter.pick(opt)) close({ focus: true });
      commit();
    };

    const filter = () => {
      const words = queryWords(trigger.value.trim());
      options.forEach(opt => {
        opt.hidden = !matchesQuery(opt.textContent.trim().toLowerCase(), words);
      });
      if (empty) empty.hidden = visible().length > 0;
      markFocus(selectedVisible());
    };

    // an <input> trigger edits the query: focus opens, Space types instead of
    // committing, and clicking never closes. A button or div trigger toggles.
    if (trigger.tagName === 'INPUT') {
      trigger.addEventListener('focus', open);
      trigger.addEventListener('input', filter);
    }
    trigger.addEventListener('click', () => {
      if (trigger.tagName === 'INPUT') open();
      else isOpen() ? close() : open();
    });
    trigger.addEventListener('blur', () => close());
    trigger.addEventListener('keydown', e => {
      // a key on a chip or the clear belongs to that control: the trigger's
      // own handling would swallow the activation it should not answer for
      if (e.target !== trigger) return;
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); isOpen() ? markFocus(focusIdx + 1) : open(); break;
        case 'ArrowUp':   e.preventDefault(); isOpen() ? markFocus(focusIdx - 1) : open(); break;
        case 'Home':      if (isOpen()) { e.preventDefault(); markFocus(0); } break;
        case 'End':       if (isOpen()) { e.preventDefault(); markFocus(visible().length - 1); } break;
        case 'Enter':     e.preventDefault(); isOpen() ? pick(visible()[focusIdx]) : open(); break;
        case ' ':         if (trigger.tagName !== 'INPUT') { e.preventDefault(); isOpen() ? pick(visible()[focusIdx]) : open(); } break;
        case 'Escape':    if (isOpen()) { e.preventDefault(); adapter.restore?.(); close({ focus: true }); } break;
        case 'Tab':       close(); break;
      }
    });

    // the panel must not take focus off the trigger, or the blur above closes
    // it before the option's own click can land
    menu.addEventListener('mousedown', e => e.preventDefault());
    options.forEach(opt => {
      opt.addEventListener('click', () => pick(opt));
      opt.addEventListener('pointermove', () => {
        const pos = visible().indexOf(opt);
        if (pos >= 0 && pos !== focusIdx) markFocus(pos);
      });
    });

    root.querySelector('.select-clear')?.addEventListener('click', e => {
      e.stopPropagation();
      if (dead()) return;
      adapter.clear();
      commit();
    });

    selectControllers.push({ root, close });
  });

  if (once(document.body, 'uiSelectOutside')) closeOnOutside(selectControllers);
}

/* =========================== daterange =========================== */

/* The panel may outgrow its trigger when its own min-content is wider than the
   field, and the corner that then hangs above nothing keeps its radius where the
   flush corner folds into the seam. CSS cannot compare the two boxes, so the
   controller writes the comparison it reads: one observer covers the open, a
   font swap and a window resize, and the class is inert until `.open` gates it. */
const overhangFits = new WeakMap();
const overhangObserved = new WeakMap();
let overhangObserver = null;

export function initDaterange() {
  document.querySelectorAll('.daterange').forEach(root => {
    const panel = root.querySelector('.daterange-panel');
    const trigger = root.querySelector('.select-trigger');
    if (!panel || !trigger) return;
    overhangObserver ??= new ResizeObserver(entries => {
      for (const entry of entries) overhangFits.get(entry.target)?.();
    });
    const fit = () => root.classList.toggle('daterange-overhang',
      panel.getBoundingClientRect().width > trigger.getBoundingClientRect().width + 0.5);
    overhangFits.set(panel, fit);
    overhangFits.set(trigger, fit);
    if (!once(panel, 'uiDaterange')) return;
    // a re-render replaces the panel: unobserve the old pair, or it stays
    // observed forever and every render stacks another on the same observer
    const prev = overhangObserved.get(root);
    if (prev) { overhangObserver.unobserve(prev.panel); overhangObserver.unobserve(prev.trigger); }
    overhangObserved.set(root, { panel, trigger });
    overhangObserver.observe(panel);
    overhangObserver.observe(trigger);
    document.fonts.ready.then(fit);
  });
}

/* ============================= palette ============================ */

/* The query field keeps DOM focus for the whole interaction and the list is a
   listbox, so the arrow-key row is named by aria-activedescendant. The controller
   owns nothing a command does: it dispatches `run` on the backdrop with the row's
   data-command. Ctrl/Cmd+K opens it whether or not a trigger button exists. */
const VISIBLE_ROW = '.palette-row:not([hidden])';

export function initSlider() {
  document.querySelectorAll('.slider').forEach(root => {
    if (!once(root, 'uiSlider')) return;
    const track = root.querySelector('.slider-track');
    const fill = root.querySelector('.slider-fill');
    if (!track || !fill) return;   // the controller never throws on half-built markup
    const min = parseFloat(root.getAttribute('aria-valuemin') ?? '0');
    const max = parseFloat(root.getAttribute('aria-valuemax') ?? '100');
    let val = parseFloat(root.getAttribute('aria-valuenow') ?? String(min));
    const commit = () => {
      root.setAttribute('aria-valuenow', String(val));
      fill.style.width = ((val - min) / (max - min)) * 100 + '%';
    };
    const setVal = (v, fire) => {
      val = Math.min(max, Math.max(min, v));
      commit();
      if (fire) root.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const valFromX = clientX => {
      const r = track.getBoundingClientRect();
      return min + ((clientX - r.left) / r.width) * (max - min);
    };
    // read on every input, so a page that turns the slider off or on later needs no re-init
    const dead = () => root.getAttribute('aria-disabled') === 'true';
    root.addEventListener('pointerdown', e => {
      if (dead()) return;
      e.preventDefault();
      root.focus();
      setVal(valFromX(e.clientX), true);
      // a synthetic event carries no active pointer and the capture throws,
      // which would also bail the ring through its error listener
      try { root.setPointerCapture(e.pointerId); } catch {}
      root.dataset.dragging = '1';
    });
    root.addEventListener('pointermove', e => {
      if (root.dataset.dragging && !dead()) setVal(valFromX(e.clientX), true);
    });
    const end = e => {
      if (!root.dataset.dragging) return;
      delete root.dataset.dragging;
      try { if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId); } catch {}
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
    root.addEventListener('keydown', e => {
      if (dead()) return;
      const step =
        e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 :
        e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 :
        e.key === 'PageUp' ? 10 :
        e.key === 'PageDown' ? -10 :
        e.key === 'Home' ? min - val :
        e.key === 'End' ? max - val : 0;
      if (!step) return;
      e.preventDefault();
      setVal(val + step, true);
    });
    Object.defineProperty(root, 'value', { get: () => String(val) });
    commit();
  });
}

// the shortcut and the trigger open the palette on the page when they fire, never one
// held from init: a palette a swap replaced would lock the page with nothing on it
const palettes = new WeakMap();   // backdrop -> its open
const openPalette = () => palettes.get(document.querySelector('.palette-backdrop'))?.();

export function initPalette() {
  // the sheet's own catalogue anchor is named `palette`, so an id lookup finds
  // the section that documents the component instead of the live palette
  const backdrop = document.querySelector('.palette-backdrop');
  if (!backdrop || !once(backdrop, 'uiPalette')) return;
  const panel = backdrop.querySelector('.palette');
  const input = backdrop.querySelector('.palette-input');
  const list = backdrop.querySelector('.palette-list');
  const empty = backdrop.querySelector('.palette-empty');
  const announcer = backdrop.querySelector('[role="status"]');
  if (!panel || !input || !list) return;
  const rows = [...backdrop.querySelectorAll('.palette-row')];
  const groups = [...backdrop.querySelectorAll('.palette-group')];

  // a row matches on its own name plus its group's label, so "navigate" pulls
  // the whole group. Keycaps stay out of it: nobody searches for a shortcut.
  rows.forEach((row, i) => {
    row.id ||= `palette-opt-${i}`;
    const label = row.closest('.palette-group')?.querySelector('.palette-group-label');
    row.dataset.hay = `${row.querySelector('.palette-name')?.textContent || ''} ${label?.textContent || ''}`
      .toLowerCase().trim().replace(/\s+/g, ' ');
  });

  let shown = rows.slice();
  let activeIdx = 0;
  let lastFocus = null;
  let closeTimer = 0;

  // .closing counts as closed: a second Escape mid-exit must not restart the
  // exit, and a reopen mid-exit must not return early
  const isOpen = () => !backdrop.hidden && !backdrop.classList.contains('closing');

  // a row that opens its group scrolls the group in, or Home lands on a cut-off label
  const reveal = row => {
    const group = row.parentElement;
    const opensGroup = row === group.querySelector(VISIBLE_ROW);
    scrollIntoBox(list, (opensGroup ? group : row).offsetTop, row.offsetTop + row.offsetHeight);
  };

  const markActive = i => {
    if (!shown.length) { input.removeAttribute('aria-activedescendant'); return; }
    activeIdx = (i + shown.length) % shown.length;
    rows.forEach(r => { r.classList.remove('active'); r.setAttribute('aria-selected', 'false'); });
    const row = shown[activeIdx];
    row.classList.add('active');
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
    reveal(row);
  };

  const filter = () => {
    const typed = input.value.trim();
    const words = queryWords(typed);
    shown = [];
    rows.forEach(row => {
      const hit = matchesQuery(row.dataset.hay, words);
      row.hidden = !hit;
      if (hit) shown.push(row);
    });
    groups.forEach(g => { g.hidden = !g.querySelector(VISIBLE_ROW); });
    const none = !shown.length;
    list.hidden = none;
    input.setAttribute('aria-expanded', String(!none));
    // a palette with no rows and nothing typed has no miss to name
    const missed = none && words.length > 0;
    const msg = !missed ? ''
      : words.length > 1 ? label(backdrop, 'no-match-many', "No match for '{query}'. Try fewer words.", { query: typed })
      : label(backdrop, 'no-match', "No match for '{query}'. Try another word.", { query: typed });
    if (empty) {
      empty.hidden = !missed;
      empty.textContent = msg;
    }
    // the visible row is content; this region is what announces it, and it
    // stays in the tree so the change lands on a live region
    if (announcer) announcer.textContent = msg;
    if (none) input.removeAttribute('aria-activedescendant');
    else markActive(0);
  };

  // focus goes back where it came from, or to the control that names the palette
  const backTo = () => (lastFocus && lastFocus.isConnected && lastFocus !== document.body
    ? lastFocus : document.getElementById('palette-trigger'));
  // a palette swapped out while open holds nothing: the lock goes with it
  const release = () => {
    clearTimeout(closeTimer);
    freePage(backdrop);
    refocus(backdrop, backTo());
  };

  const open = () => {
    if (isOpen() || !backdrop.isConnected) return;
    clearTimeout(closeTimer);
    dropExit(backdrop, panel);
    lastFocus = document.activeElement;
    backdrop.hidden = false;
    seatOnViewport(backdrop);
    holdPage(backdrop, { release });
    input.value = '';
    list.scrollTop = 0;   // a hidden box keeps the last open's scroll position
    filter();
    input.focus({ preventScroll: true });
  };

  const close = () => {
    if (!isOpen()) return;
    clearTimeout(closeTimer);
    freePage(backdrop);
    closeTimer = runExit(backdrop, panel, () => animMs(panel));
    backTo()?.focus({ preventScroll: true });
  };
  palettes.set(backdrop, open);

  // the palette names the command and closes; what a command does belongs to
  // the page, keyed on data-command rather than on a label that gets reworded
  const run = row => {
    backdrop.dispatchEvent(new CustomEvent('run', {
      bubbles: true,
      detail: { command: row.dataset.command, name: row.querySelector('.palette-name')?.textContent },
    }));
    close();
  };

  panel.addEventListener('keydown', e => {
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); markActive(activeIdx + 1); break;
      case 'ArrowUp':   e.preventDefault(); markActive(activeIdx - 1); break;
      case 'Home':      e.preventDefault(); markActive(0); break;
      case 'End':       e.preventDefault(); markActive(shown.length - 1); break;
      case 'Enter':     if (shown.length) { e.preventDefault(); run(shown[activeIdx]); } break;
      case 'Escape':    e.preventDefault(); close(); break;
      // one focusable element under an aria-modal, so Tab steps the row
      // instead of walking focus into a document assistive tech cannot see
      case 'Tab':       e.preventDefault(); markActive(activeIdx + (e.shiftKey ? -1 : 1)); break;
    }
  });
  input.addEventListener('input', filter);

  // a press anywhere but the query field keeps focus on the query field
  panel.addEventListener('mousedown', e => { if (e.target !== input) e.preventDefault(); });
  backdrop.addEventListener('mousedown', e => { if (e.target === backdrop) e.preventDefault(); });
  backdrop.addEventListener('click', e => { if (e.target === backdrop) close(); });

  rows.forEach(row => {
    row.addEventListener('click', () => run(row));
    row.addEventListener('pointermove', () => {
      const i = shown.indexOf(row);
      if (i >= 0 && i !== activeIdx) markActive(i);
    });
  });

  const trigger = document.getElementById('palette-trigger');
  if (trigger && once(trigger, 'uiPaletteTrigger')) trigger.addEventListener('click', openPalette);
  if (once(document.body, 'uiPaletteKey')) {
    addEventListener('keydown', e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    });
  }
}

/* ============================= tooltip ============================ */

const tooltipControllers = [];

export function initTooltip() {
  document.querySelectorAll('.tooltip').forEach(tip => {
    if (tip.dataset.uiTooltip) return;
    const root = tip.parentElement;
    const trigger = root && root.querySelector(`[aria-describedby~="${tip.id}"]`);
    if (!root || !trigger || !once(tip, 'uiTooltip')) return;

    let hovering = false, focused = false, hideTimer = 0, hoverTimer = 0;
    // shown by this controller's own open, never read off `hidden`: a tip the page
    // renders showing is not a press outside its wrapper's to hide
    let opened = false;
    const isOpen = () => !tip.hidden;

    const place = () => {
      const r = root.getBoundingClientRect();
      const w = tip.offsetWidth, h = tip.offsetHeight;
      // the room a tip can use is its nearest clipping ancestor's box: the
      // viewport admits space the clip cuts
      let clipTop = 0, clipBottom = innerHeight;
      let clipLeft = 0, clipRight = innerWidth;
      for (let el = root; el; el = el.parentElement) {
        // a wrapper that generates no box (display: contents) clips nothing,
        // whatever its computed overflow says
        if (!el.getClientRects().length) continue;
        const cs = getComputedStyle(el);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const box = el.getBoundingClientRect();
        clipTop = box.top;
        clipBottom = box.bottom;
        clipLeft = box.left;
        clipRight = box.right;
        break;
      }
      // the navbar paints over the tip only where the two share columns and the
      // bar starts above the trigger's own top, so its band covers the room an
      // above placement uses: a bar starting at or under that top lies below the
      // tip, and one beside the trigger occludes nothing
      const navbar = document.querySelector('.navbar');
      if (navbar) {
        const bar = navbar.getBoundingClientRect();
        if (bar.top < r.top && bar.left < r.right && bar.right > r.left) {
          clipTop = Math.max(clipTop, bar.bottom);
        }
      }
      // .tooltip hangs one --space-2 off its trigger, so the tip's upper edge
      // overhangs the trigger by that gap
      const gap = parseFloat(getComputedStyle(tip).getPropertyValue('--space-2')) || 8;
      const aboveTop = r.top - gap - h, belowTop = r.bottom + gap;
      const boundTop = Math.max(0, clipTop), boundBottom = Math.min(innerHeight, clipBottom);
      // flip order: above when it fits, else below when it fits, else the side
      // that loses less to the clip (a tie stays above, the default side)
      const aboveLoss = Math.max(0, boundTop - aboveTop);
      const belowLoss = Math.max(0, belowTop + h - boundBottom);
      tip.classList.toggle('below', aboveLoss > 0 && (belowLoss === 0 || belowLoss < aboveLoss));
      const boundLeft = Math.max(0, clipLeft), boundRight = Math.min(innerWidth, clipRight);
      let x = (r.width - w) / 2;   // centered on the trigger
      x = Math.max(boundLeft + 8 - r.left, Math.min(x, boundRight - 8 - w - r.left));
      tip.style.left = Math.round(x) + 'px';
    };

    const open = () => {
      clearTimeout(hoverTimer);
      clearTimeout(hideTimer);
      opened = true;
      // place() can flip `.below`, which names another entrance, so it lands in the swap
      swapFromPose([tip], () => {
        tip.classList.remove('closing');
        tip.hidden = false;
        place();
      });
    };
    const close = () => {
      if (!opened || !isOpen()) return;
      opened = false;
      clearTimeout(hideTimer);
      hideTimer = runExit(tip, null, () => animMs(tip));
    };
    const maybeClose = () => { if (!hovering && !focused) close(); };

    trigger.addEventListener('pointerenter', e => {
      if (e.pointerType !== 'mouse') return;
      hovering = true;
      // hover intent: 300ms, so a scan across the toolbar does not flicker
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(open, 300);
    });
    trigger.addEventListener('pointerleave', e => {
      if (e.pointerType !== 'mouse') return;
      hovering = false;
      clearTimeout(hoverTimer);
      maybeClose();
    });
    // touch has no hover: the first contact shows it
    trigger.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') open(); });
    trigger.addEventListener('focus', () => {
      // click focuses the trigger too, and a pointer focus must not count as the
      // show condition: :focus-visible separates keyboard focus from pointer focus
      focused = trigger.matches(':focus-visible');
      if (focused) open();
    });
    trigger.addEventListener('blur', () => { focused = false; maybeClose(); });
    trigger.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

    tooltipControllers.push({ root, tip, close, place, isOpen });
  });

  if (once(document.body, 'uiTooltipGlobal')) {
    closeOnOutside(tooltipControllers);
    // an open tooltip re-places on resize; it is anchored to its wrapper,
    // so scrolling carries it with the page
    addEventListener('resize', () => {
      tooltipControllers.forEach(c => {
        if (!c.isOpen()) return;
        // a flip names another entrance, and a settled tip has no pose to carry into
        // it: it is already on screen, so the new entrance lands where it starts
        const settled = !runningCssAnimation(c.tip);
        swapFromPose([c.tip], c.place);
        if (settled) c.tip.getAnimations().forEach(a => a.finish());
      });
    });
  }
}

/* ============================== modal ============================= */

/* A dialog opens from `[data-modal-open="<backdrop id>"]` and closes on Escape, on
   the backdrop's own click, and on any `[data-modal-close]` inside it.

   THE FOCUS PROTOCOL IS THE PART EVERY CONSUMER GOT WRONG, so it lives here rather
   than in prose. On open, everything beside the backdrop's own ancestors goes
   `inert`: that is the focus trap, with no key handling and no tabbable-list
   arithmetic, and it also takes the page behind out of the accessibility tree.
   Focus lands on the panel's first close control, and returns to the opener at
   close.

   A MENU THAT OPENS A MODAL STEALS FOCUS BACK, because the menu's own restore runs
   after the dialog has taken it, and Escape then does nothing. Opening on the next
   frame is what orders the two. */
// module scope, not per call: the listeners a first init() registered close over
// this map, so a second init() creating a fresh one would leave initModal.open
// writing to a map nothing reads
const modalState = new WeakMap();

export function initModal() {
  const state = modalState;

  const openers = document.querySelectorAll('[data-modal-open]');
  openers.forEach(btn => {
    if (!once(btn, 'uiModalOpen')) return;
    btn.addEventListener('click', () => {
      const backdrop = document.getElementById(btn.dataset.modalOpen);
      if (backdrop) requestAnimationFrame(() => openModal(backdrop, btn));
    });
  });

  // the palette is a modal backdrop wearing a second class, and its own controller
  // owns its open, close, focus and exit. Two controllers on one element left it
  // visible after a command ran, swallowing every click on the page behind it.
  const dialogs = () => [...document.querySelectorAll('.modal-backdrop:not(.palette-backdrop)')];

  dialogs().forEach(backdrop => {
    if (!once(backdrop, 'uiModal')) return;
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop || e.target.closest('[data-modal-close]')) closeModal(backdrop);
    });
  });

  if (once(document.body, 'uiModalEsc')) {
    addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const open = dialogs().filter(b => !b.hidden && !b.classList.contains('closing') && liveHolder(b)).pop();
      if (open) closeModal(open);
    });
  }

  /* A dialog swapped out while open, or whose re-seated backdrop lost the region it
     came from, holds nothing: the lock and the trap go with it, and focus goes to the
     opener when the opener is still in the document, else to the body. */
  const release = backdrop => {
    const s = state.get(backdrop) || {};
    clearTimeout(s.timer);
    freePage(backdrop);
    refocus(backdrop, s.opener);
  };

  function openModal(backdrop, opener) {
    if (!backdrop.isConnected) return;
    const s = state.get(backdrop) || {};
    clearTimeout(s.timer);
    dropExit(backdrop, backdrop.querySelector('.modal'));
    s.opener = opener || document.activeElement;
    backdrop.hidden = false;
    seatOnViewport(backdrop);
    state.set(backdrop, s);
    holdPage(backdrop, { trap: true, release: () => release(backdrop) });
    const focusTarget = backdrop.querySelector('[data-modal-autofocus]')
      || backdrop.querySelector('[data-modal-close]')
      || backdrop.querySelector('.modal');
    focusTarget?.focus?.({ preventScroll: true });
  }

  function closeModal(backdrop) {
    if (backdrop.hidden || backdrop.classList.contains('closing')) return;
    const s = state.get(backdrop) || {};
    const panel = backdrop.querySelector('.modal');
    clearTimeout(s.timer);
    freePage(backdrop);
    s.timer = runExit(backdrop, panel, () => (panel ? animMs(panel) : 180));
    state.set(backdrop, s);
    // an opener inside a popover is hidden the moment its menu folds, and
    // focusing a hidden element does nothing, so the menu's own trigger is
    // the fallback. The .closing branch covers the window where the menu
    // has not hidden yet but will: focus lands on the row and then drops.
    if (s.opener?.isConnected) s.opener.focus({ preventScroll: true });
    const menu = s.opener?.closest?.('.popover');
    if (menu && (menu.hidden || menu.classList.contains('closing'))) {
      document.querySelector(`[aria-controls="${menu.id}"]`)?.focus({ preventScroll: true });
    }
  }

  initModal.open = openModal;
  initModal.close = closeModal;
}

/* ============================== toasts ============================ */

/* THE SPRITE IS THE ONE DRAWING OF EVERY GLYPH. These four were redrawn here
   and each one had drifted from the symbol it stands for: the success tick ran
   M5 8 l2 2 l4 -4 against the sprite's M5 8 L7 10 L11 6, the warning triangle
   sat a half unit lower, and both dots were 0.5-unit strokes where the sprite
   draws a .01 round cap. Nothing could see it, because a redrawn glyph passes
   every guard the sprite has. */
const toastIcons = {
  success: '<svg aria-hidden="true"><use href="#i-success"/></svg>',
  warning: '<svg aria-hidden="true"><use href="#i-warning"/></svg>',
  danger: '<svg aria-hidden="true"><use href="#i-error"/></svg>',
  info: '<svg aria-hidden="true"><use href="#i-info"/></svg>',
};
const toastIconColors = {
  success: 'var(--success)', warning: 'var(--warning)',
  danger: 'var(--danger)', info: 'var(--accent)',
};

/* `title` and `msg` are caller strings: a service name, a log line, a filename.
   They go in as TEXT. The markup around them is the only thing built from a
   template, so a value carrying angle brackets lands as characters, not markup.
   `undoForm` is optional: a caller's hidden form the toast offers to submit
   through its Undo button, which is also why such a toast never expires on its
   own — its window has to outlive the click. */
export function showToast(type, title, msg, undoForm = null) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return null;
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.innerHTML = `
    <div class="toast-icon" style="color:${toastIconColors[type] || toastIconColors.info}">${toastIcons[type] || toastIcons.info}</div>
    <div class="toast-body">
      <div class="toast-title"></div>
      <div class="toast-msg"></div>
    </div>
    <button class="close">
      <svg aria-hidden="true"><use href="#i-x"/></svg>
    </button>`;
  t.querySelector('.toast-title').textContent = title;
  t.querySelector('.toast-msg').textContent = msg;
  t.querySelector('.close').setAttribute('aria-label', label(stack, 'dismiss', 'Dismiss'));
  wireDismiss(t.querySelector('.close'));
  if (undoForm) {
    // the form rides into the toast hidden and the button submits it natively,
    // so the action that just happened can be reversed without a dialog
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'btn btn-sm btn-secondary';
    undo.style.marginTop = 'var(--space-2)';
    undo.textContent = label(stack, 'undo', 'Undo');
    undo.addEventListener('click', () => {
      removeToast(t);
      undoForm.submit();
    });
    t.querySelector('.toast-body').appendChild(undo);
    t.appendChild(undoForm);
  }
  stack.appendChild(t);
  // an undo toast stays until dismissed: its window must not expire on its own
  if (!undoForm) setTimeout(() => removeToast(t), 5000);
  return t;
}

export function removeToast(t) {
  if (!t || !t.parentNode) return;
  swapFromPose([t], () => t.classList.add('removing'));
  setTimeout(() => t.remove(), 110);   // --dur-out-near, the toast's own exit
}

/* `.close` is the one remove, for a toast and for the page-level notice alike. A toast
   this file builds is wired here at creation, because nothing re-runs init() after it:
   the sweep below only ever sees the controls already sitting in the markup. */
const wireDismiss = btn => {
  if (!once(btn, 'uiDismiss')) return;
  btn.addEventListener('click', () => {
    const toast = btn.closest('.toast');
    if (toast) return removeToast(toast);
    const notice = btn.closest('.callout');
    if (!notice) return;
    notice.classList.add('closing');
    setTimeout(() => notice.remove(), animMs(notice));
  });
};

export function initDismiss() {
  document.querySelectorAll('.close').forEach(wireDismiss);
}

/* ============================== theme ============================= */

/* The saved theme is restored in <head> before the stylesheet loads, so a light
   visitor never sees a dark flash; that snippet is the page's own and cannot live
   here, because a module runs too late to beat the first paint. */
const THEME_LINES = { 'to-dark': 'Switch to dark theme', 'to-light': 'Switch to light theme' };

export function setTheme(t) {
  const root = document.documentElement;
  // only the attribute write restyles the page (and wakes the theme observers):
  // an explicit pick of the theme already showing still has to be remembered
  if (root.dataset.theme !== t) root.dataset.theme = t;
  try { localStorage.setItem('cloudy-theme', t); } catch { /* private mode */ }
  document.querySelectorAll('[data-theme-toggle]').forEach(b => {
    b.setAttribute('aria-pressed', String(t === 'light'));
    stateLabel(b, THEME_LINES, t === 'light' ? 'to-dark' : 'to-light');
  });
}

/* Exported, because the button is not the only thing that swaps a theme: a palette
   command and a keyboard shortcut both want to call this, and inlining it in the
   click handler is what made a consumer write its own copy. */
export function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  // the crossfade snapshots the old frame and fades the two together; a
  // browser without view transitions gets the same swap on the spot
  if (!document.startViewTransition) return setTheme(next);
  document.startViewTransition(() => setTheme(next));
}

/* The eye a `.theme-eye` toggle draws: open with an iris in light, shut with
   lashes in dark. Built here, like every internal, so a page writes the button
   and nothing inside it, and each part goes through `ownChild` with its class
   written in the call, the form the one-definition ban reads. It is the one
   glyph drawn outside icons.svg: its
   parts take their own theme fills (the white, the --eye iris, the ink pupil),
   where a sprite symbol is one stroke in currentColor on the 16-unit grid. */
const drawPart = (el, attrs) => { for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); };
function drawEye(btn) {
  const open = ownChild(btn, 'eye-open', { tag: 'svg', svg: true });
  const shut = ownChild(btn, 'eye-shut', { tag: 'svg', svg: true });
  open.setAttribute('viewBox', '0 0 24 24');
  shut.setAttribute('viewBox', '0 0 24 24');
  drawPart(ownChild(open, 'eye-lid', { tag: 'path', svg: true }), { d: 'M2.5 12c2.6-4.2 5.8-6.3 9.5-6.3s6.9 2.1 9.5 6.3c-2.6 4.2-5.8 6.3-9.5 6.3S5.1 16.2 2.5 12z' });
  drawPart(ownChild(open, 'eye-iris', { tag: 'circle', svg: true }), { cx: 12, cy: 12, r: 4 });
  drawPart(ownChild(open, 'eye-pupil', { tag: 'circle', svg: true }), { cx: 12, cy: 12, r: 1.7 });
  drawPart(ownChild(open, 'eye-glint', { tag: 'circle', svg: true }), { cx: 13.4, cy: 10.5, r: 1 });
  drawPart(ownChild(shut, 'eye-lid', { tag: 'path', svg: true }), { d: 'M3 10.5c2.6 3.4 5.6 5.1 9 5.1s6.4-1.7 9-5.1M6.4 14.3l-1.5 2.1M12 15.6v2.5M17.6 14.3l1.5 2.1' });
}

export function initTheme() {
  setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
    if (!once(btn, 'uiTheme')) return;
    if (btn.classList.contains('theme-eye')) drawEye(btn);
    btn.addEventListener('click', toggleTheme);
  });
}

/* ============================== sky =============================== */

/* The clouds behind the page, drawn by one hand in three crafts that tell the
   distance: a far cloud is a thin pen line left open at one end, a middle one
   is paper cut with scissors, a near one is a sticker print, its flat colour
   slipped from under a firm ink line. Each is baked once into a canvas sprite
   and moved only by its transform. A layer follows the pointer on a critically
   damped spring and slides with the document's scroll at its own rate, the near
   layer most, so depth reads as parallax; once every layer settles no frame
   runs until the next input. Under reduced motion the clouds hold one resting
   place, and on a coarse pointer only the scroll moves them. A theme switch
   re-bakes the sprites in the same task, so no frame paints the sky bare, and a
   resize re-bakes only on a width change. */
const SKY_LAYERS = [
  // far, mid, near: a cloud's width as a share of the viewport and its floor
  // in px, the layer's travel at the viewport's edge (x, y), its scroll rate
  { span: 0.17, min: 90, reach: [20, 10], rate: 0.06 },
  { span: 0.25, min: 120, reach: [46, 22], rate: 0.13 },
  { span: 0.36, min: 150, reach: [88, 42], rate: 0.26 },
];
/* An outline is its valleys, clockwise from the lower left on a drawing 100
   wide, y down: [x, y, swell, lean, tick]. From each valley one lobe runs to
   the next: `swell` is its height as a share of the straight line between them
   (0.5 a half circle), `lean` tips it toward its end, and `tick` (sticker only)
   is how far a line runs on into the cloud from that valley, the lobe before it
   when positive, the one after when negative. `open` is where on the last lobe
   the pen lifts. `scrap` lays a second, smaller sheet of the other paper on
   top: [shape, x, y, size, turn]. */
const SKY_SHAPES = {
  puff: { craft: 'sticker', valleys: [
    [15.5, 47, 0.57, 0.06], [13.5, 24, 0.50, 0.06, -3.5], [31.5, 16, 0.42, -0.05, -6], [67, 14.5, 0.46, 0.10, 7],
    [85.5, 24.5, 0.54, 0.04, 4], [84.5, 46.5, 0.19, 0.10], [49, 50, 0.23, -0.10, 4],
  ] },
  stack: { craft: 'sticker', valleys: [
    [12.5, 53, 0.56, 0.04], [11.5, 34, 0.42, 0.08, -3], [30.5, 30.5, 0.44, -0.04, -5], [49.5, 13, 0.43, 0.06, -7],
    [83, 19, 0.36, 0.06, 7], [95, 38.5, 0.44, 0.04, 3], [84.5, 55.5, 0.13, 0.10], [44, 59, 0.15, -0.10, 4],
  ] },
  mini: { craft: 'sticker', valleys: [
    [16, 47.5, 0.54, 0.04], [15.5, 21, 0.47, 0.04, -4], [41.5, 12.5, 0.43, 0.04, -7], [76, 15, 0.42, 0.06, 7],
    [95, 31, 0.43, 0.06, 4], [82, 51.5, 0.16, 0.12], [47, 56, 0.15, -0.10, 5],
  ] },
  billow: { craft: 'paper', scrap: ['snip', 63, 41, 0.38, 0.05], valleys: [
    [12, 59, 0.55, 0], [9.5, 40, 0.44, 0.05], [24, 31, 0.49, -0.04], [61, 23, 0.46, 0.08], [82, 37, 0.46, 0.05],
    [89, 58, 0.13, 0], [52, 61, 0.13, 0],
  ] },
  shelf: { craft: 'paper', scrap: ['snip', 3, 24, 0.36, -0.05], valleys: [
    [8, 39, 0.54, 0], [7, 26, 0.40, 0.05], [20, 20.5, 0.42, 0], [39, 16, 0.47, 0.04], [72, 17, 0.42, 0.05],
    [89, 28, 0.50, 0], [89, 41, 0.09, 0], [46, 43, 0.10, 0],
  ] },
  snip: { craft: 'paper', valleys: [
    [13, 48, 0.54, 0], [13, 27, 0.46, 0], [35, 17, 0.48, 0], [76, 22, 0.50, 0.05], [86, 47, 0.13, 0], [50, 50, 0.12, 0],
  ] },
  drift: { craft: 'pen', open: 0.5, valleys: [
    [9, 37, 0.56, 0], [8, 24, 0.44, 0.05], [23, 17.5, 0.48, 0], [53, 14.5, 0.40, 0.05], [71, 20, 0.40, 0.05],
    [89, 27, 0.54, 0.05], [89, 41, 0.07, 0], [50, 42.5, 0.09, 0],
  ] },
  float: { craft: 'pen', open: 0.3, valleys: [
    [15, 50, 0.55, 0], [13, 30, 0.45, 0.05], [32, 15, 0.47, 0], [68, 16, 0.45, 0.05], [88, 32, 0.50, 0],
    [86, 50, 0.14, 0], [48, 52, 0.15, 0],
  ] },
  bun: { craft: 'pen', open: 0.35, valleys: [
    [16, 47, 0.56, 0], [15, 26, 0.48, 0.03], [43, 15, 0.49, 0.03], [79, 22, 0.55, 0.04], [83, 46, 0.12, 0], [50, 48, 0.14, 0],
  ] },
};
// at: the drawing's top left as shares of the viewport width and of the wrap's
// period; narrow: the same under SKY_NARROW, where text fills the width and the
// open sky is elsewhere; size: its width as a share of its layer's; blush: the
// second plate or paper
const SKY_NARROW = 720;
const SKY_CLOUDS = [
  { layer: 0, at: [0.25, 0.270], narrow: [0.10, 0.195], shape: 'drift' },
  { layer: 0, at: [-0.08, 0.360], narrow: [0.62, 0.930], shape: 'bun' },
  { layer: 0, at: [0.835, 0.676], narrow: [0.04, 0.712], shape: 'float' },
  { layer: 1, at: [0.465, 0.265], narrow: [0.70, 0.200], shape: 'shelf', size: 0.86, blush: true },
  { layer: 1, at: [0.335, 0.462], narrow: [0.42, 0.455], shape: 'billow' },
  { layer: 2, at: [0.75, 0.490], narrow: [0.67, 0.315], shape: 'stack', size: 0.90, blush: true },
  { layer: 2, at: [-0.075, 0.590], narrow: [0.70, 0.600], shape: 'mini', size: 0.58 },
  { layer: 2, at: [0.72, 0.930], narrow: [-0.12, 0.930], shape: 'puff' },
];
// the token each part of a drawing is painted in
const SKY_TONES = {
  plate: '--cloud', 'plate-blush': '--cloud-blush', ink: '--cloud-rim',
  paper: '--cloud-paper', 'paper-blush': '--cloud-paper-blush', pen: '--cloud-pen',
};
// a line's width in px is base + grow * the drawing's width, and it presses
// harder on the side the light leaves, down and to the right: `press` is the
// share it gains there and loses across from it
const SKY_INK = { base: 1.9, grow: 0.0028, press: 0.28 };
const SKY_PEN = { base: 1.5, grow: 0.0035, press: 0.20 };
const SKY_SLIP = { base: 2.5, grow: 0.008 };   // the plate's slip under its line, px as above
const CLOUD_GUTTER = 2;    // px round a drawing for its antialiased edge
const SKY_OMEGA = 10;      // the spring's natural frequency, rad/s, at a damping ratio of 1
const SKY_SCROLL_TAU = 30; // ms: the scroll's ease, 95 percent of a jump in about 90ms
// one sprite pixel per CSS pixel: a device-density bake multiplies the backing
// stores, the bake and every scroll repaint
const SKY_DPR_CAP = 1;
const skyDpr = () => Math.min(devicePixelRatio || 1, SKY_DPR_CAP);

function skyTones() {
  const css = getComputedStyle(document.documentElement);
  return Object.fromEntries(Object.entries(SKY_TONES).map(([part, name]) => [part, css.getPropertyValue(name).trim()]));
}

const px1 = v => +v.toFixed(1);

// each lobe as one cubic along the arc its swell asks for: `p` its eight
// coordinates, `r` the arc's radius, `len` its length
function lobesOf(valleys, scale) {
  return valleys.map(([ax, ay, swell, lean], i) => {
    const [bx, by] = valleys[(i + 1) % valleys.length];
    const x0 = ax * scale, y0 = ay * scale, x3 = bx * scale, y3 = by * scale;
    const chord = Math.hypot(x3 - x0, y3 - y0);
    const tx = (x3 - x0) / chord, ty = (y3 - y0) / chord;
    const turn = 2 * Math.atan(2 * swell), cos = Math.cos(turn), sin = Math.sin(turn);
    const r = chord / (2 * sin), reach = 4 / 3 * Math.tan(turn / 2) * r;
    const from = reach * (1 - lean), to = reach * (1 + lean);
    return {
      p: [x0, y0, x0 + from * (tx * cos + ty * sin), y0 + from * (ty * cos - tx * sin),
        x3 + to * (ty * sin - tx * cos), y3 - to * (ty * cos + tx * sin), x3, y3],
      r, len: 2 * r * turn,
    };
  });
}

// the point at `t` along a lobe and the way the line runs there: [x, y, dx, dy]
function lobeAt({ p }, t) {
  const u = 1 - t;
  const mix = k => u * u * u * p[k] + 3 * u * u * t * p[k + 2] + 3 * u * t * t * p[k + 4] + t * t * t * p[k + 6];
  const run = k => u * u * (p[k + 2] - p[k]) + 2 * u * t * (p[k + 4] - p[k + 2]) + t * t * (p[k + 6] - p[k + 4]);
  const dx = run(0), dy = run(1), len = Math.hypot(dx, dy);
  return [mix(0), mix(1), dx / len, dy / len];
}

const lineWidth = (pen, width) => pen.base + pen.grow * width;
const weighted = (w, press, dx, dy) => w * (1 + press * (0.6 * dy - 0.8 * dx));

// a pen's stroke along points of [x, y, dx, dy, w]: a filled band as wide as
// each point asks, with a round nib at both ends. Every piece winds one way, so
// one nonzero fill joins them
function strokePath(points) {
  const edge = side => points.map(([x, y, dx, dy, w]) => `${px1(x + side * dy * w / 2)} ${px1(y - side * dx * w / 2)}`);
  const nib = ([x, y, , , w]) => {
    const r = px1(w / 2);
    return `M${px1(x - r)} ${px1(y)}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0z`;
  };
  return `M${edge(1).join('L')}L${edge(-1).reverse().join('L')}z${nib(points[0])}${nib(points.at(-1))}`;
}

// the line over a lobe up to `until`; one that lifts early thins as it goes
function lobeStroke(lobe, w, press, until = 1) {
  const steps = Math.max(6, Math.ceil(lobe.len * until / 5));
  return Array.from({ length: steps + 1 }, (_, i) => {
    const [x, y, dx, dy] = lobeAt(lobe, until * i / steps);
    const lift = until < 1 ? Math.min(1, 0.3 + 1.75 * (1 - i / steps)) : 1;
    return [x, y, dx, dy, weighted(w, press, dx, dy) * lift];
  });
}

// a lobe's line run on past its end, or back before its start, along its own
// curve into the cloud, thinning to a quarter
function lobeTick(lobe, w, press, length, back) {
  const steps = 8, step = length / steps, way = back ? -1 : 1;
  let [x, y, dx, dy] = lobeAt(lobe, back ? 0 : 1);
  let angle = Math.atan2(dy, dx);
  const from = weighted(w, press, dx, dy);
  return Array.from({ length: steps + 1 }, (_, i) => {
    dx = way * Math.cos(angle);
    dy = way * Math.sin(angle);
    const point = [x, y, dx, dy, from * (1 - 0.75 * i / steps)];
    x += dx * step;
    y += dy * step;
    angle += way * step / (0.8 * lobe.r);
    return point;
  });
}

// a lobe cut with scissors: a few straight snips of uneven length, longer lobes
// in more of them. The corners between two snips are soft, a valley is sharp
const SKY_SNIPS = [[0, 0.30, 0.62], [0, 0.19, 0.37, 0.60, 0.78], [0, 0.24, 0.43, 0.64, 0.83], [0, 0.12, 0.27, 0.41, 0.56, 0.69, 0.86]];
function cutPoints(lobes, width) {
  return lobes.flatMap((lobe, i) => {
    const share = lobe.len / width;
    const snips = SKY_SNIPS[share > 0.5 ? 3 : share > 0.22 ? 1 + (i + 1) % 2 : 0];
    return snips.map(t => [...lobeAt(lobe, t).slice(0, 2), t === 0 ? 0.06 : 0.3]);
  });
}
function cutPath(points) {
  return `${points.map(([x, y, soft], i) => {
    const toward = ([ax, ay]) => `${px1(x + (ax - x) * soft)} ${px1(y + (ay - y) * soft)}`;
    return `${i ? 'L' : 'M'}${toward(points.at(i - 1))}Q${px1(x)} ${px1(y)} ${toward(points[(i + 1) % points.length])}`;
  }).join('')}z`;
}

/* A shape drawn `width` px wide: `parts`, each a tone of SKY_TONES and the path
   to fill with it, bottom first, and `box`, what they cover [left, top, right,
   bottom]. The sky's canvases and the stage's svgs both paint from it. */
function cloudArt(name, width, blush = false) {
  const shape = SKY_SHAPES[name], scale = width / 100;
  const lobes = lobesOf(shape.valleys, scale);
  const parts = [], covered = [];
  const part = (tone, d) => parts.push({ tone, d });
  if (shape.craft === 'paper') {
    const lay = (sheet, tone) => {
      const points = cutPoints(sheet, width);
      covered.push(...points);
      part(tone, cutPath(points));
    };
    lay(lobes, blush ? 'paper-blush' : 'paper');
    if (shape.scrap) {
      const [other, x, y, size, turn] = shape.scrap, cos = Math.cos(turn) * size, sin = Math.sin(turn) * size;
      const moved = SKY_SHAPES[other].valleys.map(([a, b, ...rest]) => [x + a * cos - b * sin, y + a * sin + b * cos, ...rest]);
      lay(lobesOf(moved, scale), blush ? 'paper' : 'paper-blush');
    }
  } else {
    const pen = shape.craft === 'pen' ? SKY_PEN : SKY_INK, w = lineWidth(pen, width);
    const strokes = lobes.map((lobe, i) => lobeStroke(lobe, w, pen.press, i === lobes.length - 1 ? shape.open : 1));
    shape.valleys.forEach(([, , , , tick], i) => {
      if (tick) strokes.push(lobeTick(lobes.at(tick > 0 ? i - 1 : i), w, pen.press, Math.abs(tick) * scale, tick < 0));
    });
    // the pen sets down inside the cloud and runs out into its first lobe
    if (shape.craft === 'pen') strokes.push(lobeTick(lobes[0], w, pen.press, 5 * scale, true));
    for (const points of strokes) for (const [x, y, , , at] of points) covered.push([x - at / 2, y - at / 2], [x + at / 2, y + at / 2]);
    if (shape.craft === 'sticker') {
      const slip = lineWidth(SKY_SLIP, width), right = 0.85 * slip;
      const at = (x, y) => `${px1(x + right)} ${px1(y + slip)}`;
      covered.push(...covered.map(([x, y]) => [x + right, y + slip]));
      part(blush ? 'plate-blush' : 'plate', `M${at(...lobes[0].p)}${lobes.map(({ p }) => `C${at(p[2], p[3])} ${at(p[4], p[5])} ${at(p[6], p[7])}`).join('')}z`);
    }
    part(shape.craft === 'pen' ? 'pen' : 'ink', strokes.map(strokePath).join(''));
  }
  const xs = covered.map(([x]) => x), ys = covered.map(([, y]) => y);
  return { parts, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
}

function bakeCloud(canvas, cloud, width, tones) {
  const { parts, box } = cloudArt(cloud.shape, width, cloud.blush);
  // the canvas holds the box and the gutter round it; `left` carries the
  // drawing's own left edge onto it
  const cssW = Math.ceil(box[2] - box[0]) + 2 * CLOUD_GUTTER;
  const cssH = Math.ceil(box[3] - box[1]) + 2 * CLOUD_GUTTER;
  const dpr = skyDpr();
  canvas.width = Math.ceil(cssW * dpr);
  canvas.height = Math.ceil(cssH * dpr);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const placed = { left: CLOUD_GUTTER, height: cssH, width: cssW, ok: false };
  // a context the browser refuses — by returning null or by throwing — leaves
  // the sky bare rather than throwing, since a throw here would drop every
  // controller wired after it
  let ctx = null;
  try { ctx = canvas.getContext('2d'); } catch { /* the sky stays bare */ }
  if (!ctx) return placed;
  placed.ok = true;
  ctx.setTransform(dpr, 0, 0, dpr, (CLOUD_GUTTER - box[0]) * dpr, (CLOUD_GUTTER - box[1]) * dpr);
  for (const { tone, d } of parts) {
    ctx.fillStyle = tones[tone];
    ctx.fill(new Path2D(d));
  }
  return placed;
}

// one step of a critically damped spring toward `to`, solved exactly over dt
function springStep(s, to, dt) {
  const e = s.x - to;
  const k = s.v + SKY_OMEGA * e;
  const decay = Math.exp(-SKY_OMEGA * dt);
  s.x = to + (e + k * dt) * decay;
  s.v = (s.v - SKY_OMEGA * k * dt) * decay;
  if (Math.abs(s.x - to) < 0.1 && Math.abs(s.v) < 1) { s.x = to; s.v = 0; }
  return s.x === to;
}

export function initSky() {
  if (!document.body || !once(document.body, 'uiSky')) return;
  // Build the layer detached and attach it after the first measurements: a body
  // append marks the whole document's layout dirty, which the rect reads that
  // place the clouds would then have to flush inside the boot task.
  const hold = document.createElement('div');
  const layer = document.body.querySelector(':scope > .sky-clouds') || ownChild(hold, 'sky-clouds');
  const ctx2d = c => { try { return c.getContext('2d'); } catch { return null; } };
  const out = SKY_CLOUDS.map(() => ownChild(layer, 'sky-cloud', { tag: 'canvas', reuse: false }));
  const outCtx = out.map(c => ctx2d(c));
  const soft = SKY_CLOUDS.map(() => document.createElement('canvas'));
  const softCtx = soft.map(ctx2d);
  const probe = ctx2d(document.createElement('canvas'));
  // the frosted twins need a 2d context whose filter can blur; where the
  // engine lacks either, the sky keeps today's plain sprites and live glass
  const frostCap = !!probe && typeof probe.filter === 'string' && outCtx.every(Boolean) && softCtx.every(Boolean);
  const sprites = frostCap ? SKY_CLOUDS.map(() => document.createElement('canvas')) : out;
  let frost = frostCap;
  let pad = 0;
  let blurPx = 18;
  let sat = 1.35;
  const drawn = SKY_CLOUDS.map(() => null);
  const pats = SKY_CLOUDS.map(() => null);
  // reads go through lists nobody listens on: Chrome keeps the state a
  // `.matches` read returns and compares the next change against it, so a read
  // on the listened list can swallow that list's change event
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const coarse = matchMedia('(pointer: coarse)');
  const stillEvents = matchMedia('(prefers-reduced-motion: reduce)');
  const springs = SKY_LAYERS.map(() => ({ x: { x: 0, v: 0 }, y: { x: 0, v: 0 }, to: [0, 0] }));
  const placed = [];
  let shown = scrollY;
  let wantY = scrollY;
  let viewW = 0;
  let period = 0;
  let edge = 0;
  let frame = 0;
  let last = 0;
  let pendingSync = false;

  /* ---- frosted boxes ----
     The sheets decide which boxes frost: their glass rules set --sky-frost to
     1. The script asks that answer off each candidate, marks the box data-frost
     for the pre-blur rule, and draws a cloud's blurred twin only inside those
     boxes. A box carrying data-live-frost takes the live blur back while page
     content slides under it. */
  const cands = new Map();   // element -> record
  const active = new Set();  // frosted boxes near the viewport
  const hosts = [];          // { el, leaves } of [data-slides-under]
  const trans = new Map();   // element -> Set of running geometry/opacity transition properties
  const anims = new Map();   // element -> count of running animations that move it
  const FROST_CANDIDATES = '.card, .stat-card, .sidebar';
  const TRACKED = `${FROST_CANDIDATES}, [data-slides-under]`;
  const NEAR_PX = 120;
  let nearBoxes = null;
  let sizes = null;
  let mut = null;
  let sync = () => {};

  const leafAt = e => e.matches('img, svg, canvas, video')
    || [...e.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim());
  const leavesOf = host => {
    const list = [];
    if (leafAt(host)) list.push(host);
    for (const e of host.querySelectorAll('*')) if (leafAt(e)) list.push(e);
    return list;
  };
  const clipAncestors = el => {
    const list = [];
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') list.push(a);
    }
    return list;
  };
  const unwatch = rec => { rec.watch?.disconnect(); rec.watch = null; };
  const leave = rec => { active.delete(rec); unwatch(rec); };
  /* A box at rest can be moved by anything above it, in any scroller, with no
     event of the move itself. So an observer watches the share of it in view.
     Along an axis it is wholly in view on, the observer's root is cut to the
     box, so a move takes part of it out; along one it is cut off on, by the
     window or a scroller, a move changes that share by itself. The watch stands
     only while no frame runs. `x` to `h` are the box as last painted, `cl` its
     clip. */
  const watchBox = ({ rec, x, y, w, h, cl }) => {
    const whole = (start, end, from, to, size) => from <= start && to >= end && start >= 0 && end <= size;
    const across = whole(x, x + w, cl[0], cl[2], viewW), down = whole(y, y + h, cl[1], cl[3], innerHeight);
    const inset = [down ? y : 0, across ? viewW - x - w : 0, down ? innerHeight - y - h : 0, across ? x : 0]
      .map(v => `${-Math.floor(v)}px`).join(' ');
    const half = 0.5 / Math.max(w, h);   // half a pixel of the longer side, as a share
    const stand = (threshold, last) => {
      unwatch(rec);
      let first = true;
      rec.watch = new IntersectionObserver(entries => {
        const e = entries.at(-1), at = e.boundingClientRect, now = e.intersectionRatio;
        const moved = Math.abs(at.left - x) > 1 || Math.abs(at.top - y) > 1;
        if (!first || moved) { kick(); return; }
        first = false;
        if (!last) stand([Math.max(0, now - half), Math.min(1, now + half)], true);
      }, { rootMargin: inset, threshold });
      rec.watch.observe(rec.el);
    };
    stand(0);
  };
  // a section that fades in carries its boxes with it, so the patch fades by them all
  const opacityOf = el => {
    let all = 1;
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) all *= parseFloat(getComputedStyle(a).opacity);
    return all;
  };
  const readBox = rec => {
    const s = getComputedStyle(rec.el);
    rec.radius = parseFloat(s.borderTopLeftRadius) || 0;
    rec.opacity = opacityOf(rec.el);
    rec.clips = clipAncestors(rec.el);
    rec.parent = rec.el.parentElement;
    rec.needMeasure = false;
    rec.dirty = false;
  };
  const setFrost = on => {
    frost = on;
    const root = document.documentElement;
    if (on) root.classList.add('sky-frost');
    else {
      root.classList.remove('sky-frost');
      for (const rec of cands.values()) {
        rec.frosted = false;
        if (rec.live) { rec.live = false; rec.el.removeAttribute('data-live-frost'); }
        rec.el.removeAttribute('data-frost');
      }
      for (const rec of active) leave(rec);
    }
  };

  const bake = () => {
    const tones = skyTones();
    const glass = getComputedStyle(document.documentElement);
    blurPx = parseFloat(glass.getPropertyValue('--glass-blur')) || 18;
    sat = parseFloat(glass.getPropertyValue('--glass-sat')) || 1.35;
    // the blurred copy's halo is under 6/255 by ~1.75 blur lengths; a multiple
    // of 4 keeps pad * dpr on a whole pixel at fractional densities
    if (frost) pad = Math.ceil(blurPx * 1.75 / 4) * 4;
    viewW = document.documentElement.clientWidth;
    let tallest = 0, ok = frost;
    SKY_CLOUDS.forEach((c, i) => {
      const L = SKY_LAYERS[c.layer];
      const width = Math.max(L.min, viewW * L.span) * (c.size || 1);
      placed[i] = bakeCloud(sprites[i], c, width, tones);
      tallest = Math.max(tallest, placed[i].height);
      if (!frost) return;
      const p = placed[i];
      if (!p.ok) ok = false;
      p.w = p.width; p.h = p.height;
      // the frosted twin: a quarter of the pixels a side holds the blur, run
      // through the same blur and saturation the glass material uses
      const q = 0.25, t = soft[i];
      t.width = Math.ceil((p.w + 2 * pad) * q);
      t.height = Math.ceil((p.h + 2 * pad) * q);
      const sg = softCtx[i];
      sg.setTransform(1, 0, 0, 1, 0, 0);
      sg.clearRect(0, 0, t.width, t.height);
      sg.filter = `blur(${blurPx * q}px) saturate(${sat})`;
      sg.drawImage(sprites[i], pad * q, pad * q, p.w * q, p.h * q);
      sg.filter = 'none';
      const o = out[i], dpr = skyDpr();
      o.width = Math.ceil((p.w + 2 * pad) * dpr);
      o.height = Math.ceil((p.h + 2 * pad) * dpr);
      o.style.width = `${o.width / dpr}px`;
      o.style.height = `${o.height / dpr}px`;
      p.outW = o.width / dpr;
      p.outH = o.height / dpr;
      drawn[i] = null;
      pats[i] = null;
    });
    edge = tallest + SKY_LAYERS[2].reach[1];
    if (frost && !ok) setFrost(false);
  };
  // the wrap's period is the viewport plus a margin on each side that holds
  // the tallest sprite at its full pointer travel, so a cloud leaves the view
  // whole before it re-enters at the far side
  const measure = () => { period = innerHeight + 2 * edge; };
  const movingBox = el => {
    for (let a = el; a && a !== document.documentElement; a = a.parentElement) if (trans.has(a) || anims.has(a)) return true;
    return false;
  };
  const place = (exact = false) => {
    // cloud origins are pure math, so the cloud canvases can move at once
    const at = SKY_CLOUDS.map((c, i) => {
      const s = springs[c.layer];
      const slide = still.matches ? 0 : shown * SKY_LAYERS[c.layer].rate;
      const [atX, atY] = viewW < SKY_NARROW ? c.narrow : c.at;
      const y = ((atY * period - slide) % period + period) % period - edge;
      const x = atX * viewW - placed[i].left;
      return [Number((x + s.x.x).toFixed(1)), Number((y + s.y.x).toFixed(1))];
    });
    if (!frost) {
      SKY_CLOUDS.forEach((c, i) => {
        out[i].style.transform = `translate3d(${at[i][0]}px, ${at[i][1]}px, 0)`;
      });
      return;
    }

    // ---- reads: box rects, clip rects and opacities, then slides content ----
    const vh = innerHeight;
    for (const rec of active) if (rec.needMeasure && rec.el.isConnected) readBox(rec);
    const clipCache = new Map();
    const clipOf = a => {
      let r = clipCache.get(a);
      if (!r) {
        const b = a.getBoundingClientRect();
        const left = b.left + a.clientLeft, top = b.top + a.clientTop;
        r = [left, top, left + a.clientWidth, top + a.clientHeight];
        clipCache.set(a, r);
      }
      return r;
    };
    const data = [];
    for (const rec of active) {
      const el = rec.el;
      if (!el.isConnected) { leave(rec); continue; }
      const r = el.getBoundingClientRect();
      if (!(r.width > 0) || !(r.height > 0)) continue;
      let op = rec.opacity;
      if (rec.dirty || movingBox(el)) {
        rec.opacity = op = opacityOf(el);
        rec.dirty = false;
      }
      const x = r.left, y = r.top, w = r.width, h = r.height;
      let cl = [x, y, x + w, y + h];
      for (const a of rec.clips) {
        if (!a.isConnected) continue;
        const cr = clipOf(a);
        cl = [Math.max(cl[0], cr[0]), Math.max(cl[1], cr[1]), Math.min(cl[2], cr[2]), Math.min(cl[3], cr[3])];
      }
      data.push({ rec, x, y, w, h, r: rec.radius, op, cl });
    }
    const slides = [];
    for (const host of hosts) {
      if (!host.el.isConnected) continue;
      const hr = host.el.getBoundingClientRect();
      if (!(hr.width > 0) || !(hr.height > 0)) continue;
      let meets = false;
      for (const b of data) if (b.x < hr.right && b.x + b.w > hr.left && b.y < hr.bottom && b.y + b.h > hr.top) { meets = true; break; }
      if (!meets) continue;
      if (!(parseFloat(getComputedStyle(host.el).opacity) > 0)) continue;
      for (const leaf of host.leaves) {
        if (!leaf.isConnected) continue;
        const lr = leaf.getBoundingClientRect();
        if (lr.width > 0 && lr.height > 0) slides.push(lr);
      }
    }
    const live = new Map();
    for (const b of data) {
      let hit = false;
      const l = Math.max(b.cl[0], 0), t = Math.max(b.cl[1], 0);
      const r = Math.min(b.cl[2], viewW), bt = Math.min(b.cl[3], vh);
      if (slides.length && r > l && bt > t) {
        for (const u of slides) {
          if (u.left < r && u.right > l && u.top < bt && u.bottom > t) { hit = true; break; }
        }
      }
      live.set(b.rec, hit);
    }

    // ---- writes: live-frost toggles, canvas transforms and redraws ----
    for (const b of data) {
      const rec = b.rec, want = live.get(rec);
      if (want !== rec.live) {
        rec.live = want;
        if (want) rec.el.setAttribute('data-live-frost', '');
        else rec.el.removeAttribute('data-live-frost');
      }
    }
    const boxes = data.filter(b => !b.rec.live && b.op > 0.001 && b.cl[2] > b.cl[0] && b.cl[3] > b.cl[1]);
    at.forEach(([cx, cy], i) => {
      const X = cx - pad, Y = cy - pad;
      out[i].style.transform = `translate3d(${X}px, ${Y}px, 0)`;
      const p = placed[i], W = p.outW, H = p.outH;
      if (Y > vh || Y + H < 0) return;
      const hits = [];
      for (const b of boxes) {
        if (b.x < X + W && b.x + b.w > X && b.y < Y + H && b.y + b.h > Y) {
          // an edge past the canvas, its corner included, draws nothing: held at
          // that line, a cloud wholly inside a wide box never repaints
          const x0 = Math.max(b.x - X, -b.r), y0 = Math.max(b.y - Y, -b.r);
          hits.push([x0, y0, Math.min(b.x + b.w - X, W + b.r) - x0, Math.min(b.y + b.h - Y, H + b.r) - y0, b.r,
            Math.max(b.cl[0] - X, 0), Math.max(b.cl[1] - Y, 0), Math.min(b.cl[2] - X, W), Math.min(b.cl[3] - Y, H), b.op]);
        }
      }
      const was = drawn[i];
      // while things move a box may sit up to 3px off its patch: its outline
      // hides 2 of them, and the settled frame puts every patch exactly in place
      const slack = exact ? 0.05 : 3;
      if (was && was.length === hits.length && hits.every((h, n) =>
        h.every((v, k) => Math.abs(v - was[n][k]) < (k === 9 ? 0.02 : slack)))) return;
      drawn[i] = hits;
      const g = outCtx[i];
      if (!g) return;
      const dpr = skyDpr();
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      g.drawImage(sprites[i], pad, pad, p.w, p.h);
      for (const h of hits) {
        const bx0 = Math.max(0, h[5], h[0]), by0 = Math.max(0, h[6], h[1]);
        const bx1 = Math.min(W, h[7], h[0] + h[2]), by1 = Math.min(H, h[8], h[1] + h[3]);
        if (bx1 <= bx0 || by1 <= by0) continue;
        // the patch as whole pixels of the box's rect plus 8 for the scaled
        // twin's bilinear taps; a rect clip is cheap where a roundRect clip
        // costs a mask over the canvas, so the corners are cut below
        const x0 = Math.max(0, Math.floor(bx0) - 8), y0 = Math.max(0, Math.floor(by0) - 8);
        const x1 = Math.min(W, Math.ceil(bx1) + 8), y1 = Math.min(H, Math.ceil(by1) + 8);
        const cx0 = Math.max(0, Math.floor(bx0)), cy0 = Math.max(0, Math.floor(by0));
        const cx1 = Math.min(W, Math.ceil(bx1)), cy1 = Math.min(H, Math.ceil(by1));
        g.save();
        g.beginPath();
        g.rect(h[5], h[6], h[7] - h[5], h[8] - h[6]);
        g.clip();
        g.clearRect(cx0, cy0, cx1 - cx0, cy1 - cy0);
        const s = soft[i];
        g.globalAlpha = h[9];
        g.drawImage(s, x0 / W * s.width, y0 / H * s.height, (x1 - x0) / W * s.width, (y1 - y0) / H * s.height, x0, y0, x1 - x0, y1 - y0);
        if (h[9] < 1) {
          g.globalCompositeOperation = 'lighter';
          g.globalAlpha = 1 - h[9];
          g.drawImage(sprites[i], pad, pad, p.w, p.h);
        }
        // cut the rounded corners: each square corner outside its quarter-arc
        // goes back to the sharp sprite
        const r = Math.min(h[4], h[2] / 2, h[3] / 2);
        if (r > 0) {
          const corners = [
            [h[0], h[1], h[0] + r, h[1] + r, Math.PI, 1.5 * Math.PI],
            [h[0] + h[2] - r, h[1], h[0] + h[2] - r, h[1] + r, 1.5 * Math.PI, 2 * Math.PI],
            [h[0], h[1] + h[3] - r, h[0] + r, h[1] + h[3] - r, 0.5 * Math.PI, Math.PI],
            [h[0] + h[2] - r, h[1] + h[3] - r, h[0] + h[2] - r, h[1] + h[3] - r, 0, 0.5 * Math.PI],
          ];
          let pat = pats[i];
          if (!pat) {
            pat = g.createPattern(sprites[i], 'no-repeat');
            pat.setTransform(new DOMMatrix([p.w / sprites[i].width, 0, 0, p.h / sprites[i].height, pad, pad]));
            pats[i] = pat;
          }
          for (const [sx, sy, cx, cy, a0, a1] of corners) {
            if (sx + r <= h[5] || sx >= h[7] || sy + r <= h[6] || sy >= h[8]
              || sx + r <= 0 || sx >= W || sy + r <= 0 || sy >= H) continue;
            g.beginPath();
            g.rect(sx, sy, r, r);
            g.moveTo(cx, cy);
            g.arc(cx, cy, r, a0, a1);
            g.closePath();
            g.globalCompositeOperation = 'destination-out';
            g.globalAlpha = 1;
            g.fillStyle = '#000';
            g.fill('evenodd');
            g.globalCompositeOperation = 'source-over';
            g.fillStyle = pat;
            g.fill('evenodd');
          }
        }
        g.restore();
      }
    });
    if (exact) data.forEach(watchBox);
  };
  const tick = now => {
    // a scroll event fires after the frame's rAF timestamp, so the first tick
    // can read a negative dt; left in, the ease steps backwards past the
    // scroll for one frame
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000));
    last = now;
    let settled = true;
    for (const s of springs) {
      settled = springStep(s.x, s.to[0], dt) && settled;
      settled = springStep(s.y, s.to[1], dt) && settled;
    }
    shown += (wantY - shown) * (1 - Math.exp(-dt * 1000 / SKY_SCROLL_TAU));
    if (Math.abs(wantY - shown) < 0.5) shown = wantY;
    else settled = false;
    if (pendingSync) { pendingSync = false; sync(); }
    const busy = !settled || trans.size > 0 || anims.size > 0;
    place(!busy);
    frame = busy ? requestAnimationFrame(tick) : 0;
  };
  const kick = () => {
    if (frame) return;
    active.forEach(unwatch);
    last = performance.now();
    frame = requestAnimationFrame(tick);
  };
  const rest = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const s of springs) { s.x = { x: 0, v: 0 }; s.y = { x: 0, v: 0 }; s.to = [0, 0]; }
    shown = wantY = scrollY;
    place(true);
    if (trans.size || anims.size) kick();
  };

  sync = () => {
    if (!frost) return;
    // reads: candidates, the sheets' answer, visible leaves, fresh boxes' near state
    const els = [...document.querySelectorAll(FROST_CANDIDATES)];
    const seen = new Set(els);
    const want = new Map();
    const fresh = [];
    for (const el of els) {
      let rec = cands.get(el);
      if (!rec) {
        // a box the page already marks data-frost (a script-built card marking
        // it as it is created) counts as frosted without an attribute rewrite,
        // so its first style pass already carries the frosted rules instead of
        // restyling the whole subtree on the next read
        rec = { el, near: false, frosted: el.hasAttribute('data-frost'), live: false, radius: 0, opacity: 1, dirty: true, needMeasure: true, clips: [], parent: null, observed: false };
        cands.set(el, rec);
        fresh.push(rec);
      }
      want.set(rec, parseFloat(getComputedStyle(el).getPropertyValue('--sky-frost')) >= 1);
    }
    for (const rec of fresh) rec.parent = rec.el.parentElement;
    for (const rec of cands.values()) {
      if (seen.has(rec.el) && rec.parent !== rec.el.parentElement) rec.needMeasure = true;
    }
    const nextHosts = [...document.querySelectorAll('[data-slides-under]')].map(el => ({ el, leaves: leavesOf(el) }));
    const vh = innerHeight, vw = document.documentElement.clientWidth;
    for (const rec of fresh) {
      const r = rec.el.getBoundingClientRect();
      rec.near = r.width > 0 && r.height > 0
        && r.bottom > -NEAR_PX && r.top < vh + NEAR_PX && r.right > -NEAR_PX && r.left < vw + NEAR_PX;
      if (want.get(rec) && rec.near) readBox(rec);
    }
    // writes
    hosts.splice(0, hosts.length, ...nextHosts);
    for (const rec of [...cands.values()]) {
      if (!seen.has(rec.el) || !rec.el.isConnected) {
        if (nearBoxes) nearBoxes.unobserve(rec.el);
        if (sizes) sizes.unobserve(rec.el);
        leave(rec);
        cands.delete(rec.el);
        continue;
      }
      rec.dirty = true;
      const on = want.get(rec);
      if (on !== rec.frosted) {
        rec.frosted = on;
        if (on) {
          rec.el.setAttribute('data-frost', '');
          if (rec.near) active.add(rec);
        } else {
          rec.el.removeAttribute('data-frost');
          if (rec.live) { rec.live = false; rec.el.removeAttribute('data-live-frost'); }
          leave(rec);
        }
      }
      if (rec.frosted && rec.near) active.add(rec);
      if (!rec.observed) {
        rec.observed = true;
        if (nearBoxes) nearBoxes.observe(rec.el);
        if (sizes) sizes.observe(rec.el);
      }
    }
    for (const t of [...trans.keys()]) if (!t.isConnected) trans.delete(t);
    for (const t of [...anims.keys()]) if (!t.isConnected) anims.delete(t);
  };

  const affects = el => {
    if (!frost || !el || el.nodeType !== 1 || layer.contains(el)) return false;
    for (const rec of cands.values()) {
      if (rec.frosted && (rec.el === el || el.contains(rec.el))) return true;
    }
    for (const h of hosts) if (h.el === el || el.contains(h.el) || h.el.contains(el)) return true;
    return false;
  };
  const dirtyContaining = el => {
    for (const rec of cands.values()) if (rec.el === el || el.contains(rec.el)) rec.dirty = true;
  };
  const MOVE_PROP = /^(?:all|opacity|transform|translate|rotate|scale|top|right|bottom|left|inset|width|height|min-|max-|margin|padding|flex-basis|font-size|line-height|letter-spacing|gap|row-gap|column-gap|--rail)/;
  const onTransRun = e => {
    if (e.pseudoElement || !MOVE_PROP.test(e.propertyName) || !affects(e.target)) return;
    let set = trans.get(e.target);
    if (!set) trans.set(e.target, set = new Set());
    set.add(e.propertyName);
    dirtyContaining(e.target);
    kick();
  };
  const onTransEnd = e => {
    if (e.pseudoElement) return;
    const set = trans.get(e.target);
    if (!set) return;
    set.delete(e.propertyName);
    if (!set.size) trans.delete(e.target);
    dirtyContaining(e.target);
    kick();
  };
  const onAnimStart = e => {
    // a pseudo-element's animation (the sky's own drift) never moves a box
    if (e.pseudoElement || !affects(e.target)) return;
    anims.set(e.target, (anims.get(e.target) || 0) + 1);
    dirtyContaining(e.target);
    kick();
  };
  const onAnimEnd = e => {
    if (e.pseudoElement) return;
    const n = anims.get(e.target);
    if (!n) return;
    if (n <= 1) anims.delete(e.target); else anims.set(e.target, n - 1);
    dirtyContaining(e.target);
    kick();
  };
  document.addEventListener('transitionrun', onTransRun, true);
  document.addEventListener('transitionend', onTransEnd, true);
  document.addEventListener('transitioncancel', onTransEnd, true);
  document.addEventListener('animationstart', onAnimStart, true);
  document.addEventListener('animationend', onAnimEnd, true);
  document.addEventListener('animationcancel', onAnimEnd, true);

  if (frostCap) {
    document.documentElement.classList.add('sky-frost');
    nearBoxes = new IntersectionObserver(entries => {
      if (!frost) return;
      let changed = false;
      for (const e of entries) {
        const rec = cands.get(e.target);
        if (!rec) continue;
        const near = e.isIntersecting;
        if (near === rec.near) continue;
        rec.near = near;
        changed = true;
        if (near) {
          if (rec.frosted) { active.add(rec); rec.dirty = true; }
        } else {
          leave(rec);
          if (rec.live) { rec.live = false; rec.el.removeAttribute('data-live-frost'); }
        }
      }
      if (changed) kick();
    }, { rootMargin: `${NEAR_PX}px` });
    sizes = new ResizeObserver(() => { if (frost) kick(); });
    const holdsBox = n => n.nodeType === 1 && (n.matches(TRACKED) || n.querySelector(TRACKED) !== null);
    const inHost = n => hosts.some(h => h.el.contains(n));
    mut = new MutationObserver(records => {
      if (!frost) return;
      let structural = false, moved = false;
      for (const r of records) {
        const t = r.target;
        if (layer.contains(t)) continue;
        if (r.type === 'childList') {
          if (inHost(t) || [...r.addedNodes, ...r.removedNodes].some(holdsBox)) structural = true;
        } else if (r.attributeName === 'style') {
          for (const rec of cands.values()) if (t.contains(rec.el)) rec.dirty = moved = true;
        } else if (cands.has(t) || holdsBox(t) || inHost(t)) structural = true;
      }
      // coalesce structural re-reads into the next frame: several mutations
      // in one task flush theme, size and rects once, before paint, not per
      // mutation batch
      if (structural) pendingSync = true;
      if (structural || moved) kick();
    });
    mut.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'style', 'data-slides-under'] });
    matchMedia('(min-width: 769px)').addEventListener('change', () => { if (frost) { sync(); place(true); } });
    matchMedia('(prefers-reduced-transparency: reduce)').addEventListener('change', () => { if (frost) { sync(); place(true); } });
  }

  bake();
  measure();
  if (frost) sync();
  place(true);
  addEventListener('pointermove', e => {
    if (e.pointerType === 'touch' || coarse.matches || still.matches) return;
    const nx = Math.max(-1, Math.min(1, e.clientX / innerWidth * 2 - 1));
    const ny = Math.max(-1, Math.min(1, e.clientY / innerHeight * 2 - 1));
    SKY_LAYERS.forEach((L, i) => { springs[i].to = [-nx * L.reach[0], -ny * L.reach[1]]; });
    kick();
  }, { passive: true });
  document.addEventListener('scroll', e => {
    if (e.target === document && !still.matches) wantY = scrollY;
    kick();
  }, { capture: true, passive: true });
  addEventListener('resize', () => {
    if (document.documentElement.clientWidth !== viewW) bake();
    measure();
    if (frost) sync();
    place(true);
  });
  // a sprite's backing store follows the screen's density up to SKY_DPR_CAP, so
  // a zoom or a move to another screen re-bakes it
  const watchDensity = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      bake();
      place(true);
      watchDensity();
    }, { once: true });
  };
  watchDensity();
  stillEvents.addEventListener('change', rest);
  // the sprites hold the theme's tones, so a theme switch re-bakes them before
  // the next frame paints
  new MutationObserver(() => { bake(); place(true); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (!layer.isConnected) document.body.prepend(layer);
}

/* =========================== boot intro =========================== */

/* The intro and the page weather, both opt-in: a page plays them only when its
   <html> carries `data-weather`. The first load of a browser session plays the
   intro: the weather closes in, three racks drop onto the centre cloud, their
   LEDs light up in a wave, the tower puffs into a lit cloud that lifts off, and
   the page shows. The session flag lives in sessionStorage (one per tab), so a
   reload or a move to another page skips it; where storage throws, the intro
   never plays: a load shows the page at once, a move into it as `arrive`
   says. A move between two opted-in pages that the browser carries in a view
   transition and the page left hands over plays the weather alone (see
   `arrive`); a browser without cross-document view transitions navigates
   plainly.

   Every part is its own element in one 1440 x 900 box the stage scales to
   cover its host, moved by transform and opacity only, and every rounded or
   outlined part is an svg shape (`components.css` beside `.boot-unit` says
   why); the whole run is one
   set of animations launched in one task, delays and never timers, and the
   stage leaves in the task where the last one settles. The stage clips with
   `overflow: clip`: under `hidden` a click scrolls it sideways. An exit that
   follows an entrance on the same element fills forwards only, since a `both`
   fill on a delayed exit poses it from the first frame. The timings are the approved sketch's measured beats, off the
   duration ladder by design; only the LED wave is stretched past them. */
const WEATHER_ATTR = 'data-weather';
const INTRO_KEY = 'cloudy-intro';
// the page's head script marks <html> with this before first paint on a load
// that will play the intro; ui.js adds the second once the intro's stage
// covers the page, which lifts the cover. Both leave with the stage.
const INTRO_MARK = 'intro-hold';
const INTRO_LIVE = 'intro-live';
// the note an opted-in page leaves for the page that replaces it
const NOTE_KEY = 'cloudy-weather';
// the layer a moving stage is captured as, over the old page's picture
const MOVE_NAME = 'boot-weather';
const BOOT_W = 1440;
const BOOT_H = 900;
// x, y: the top-left of the drawing in the box; w: the width it draws at, as a
// sky layer's; shape: a SKY_SHAPES name; blush: the second plate or paper; from:
// the edge it enters from and leaves by. The far pens come first and the near
// stickers last, so the crafts stack as they do in the sky
const BOOT_FIELD = [
  { x: 470, y: 34, w: 300, shape: 'drift', from: 'top' },
  { x: 1050, y: 470, w: 330, shape: 'float', from: 'right' },
  { x: 850, y: 70, w: 560, shape: 'shelf', blush: true, from: 'right' },
  { x: -40, y: 150, w: 500, shape: 'billow', from: 'left' },
  { x: -70, y: 540, w: 540, shape: 'mini', blush: true, from: 'left' },
  { x: 430, y: 700, w: 460, shape: 'puff', from: 'bottom' },
  { x: 960, y: 640, w: 560, shape: 'stack', blush: true, from: 'bottom' },
];
// under the intro's racks the centre cloud is their platform: the tower stands
// inside it, the crown centred on the stack (x = 720 - 0.4925 w) and rising
// behind it, 83 px of cloud at the middle valley under the bottom unit's foot.
// It paints under the racks, so no line crosses a unit. The weather, with no
// racks, draws the same cloud smaller. The lit cloud is the same drawing again,
// centred on the tower
const BOOT_PLATFORM = { x: 385, y: 212, w: 680, from: 'bottom', shape: 'puff' };
const BOOT_CENTRE = { x: 418, y: 232, w: 580, from: 'bottom', shape: 'puff' };
const BOOT_LIT = { x: 562, y: 292, w: 320, shape: 'puff' };
const BOOT_TOWER = { x: 597, y: 297 };   // the stack's top-left; units 246 x 48
const BOOT_PITCH = 62;                     // one unit's top to the next
// a unit's box and its insides, from the unit's top-left: four drive bays on a
// step, a pull slot centred in each, three LEDs against the right; `r` a corner
const BOOT_UNIT = { w: 246, h: 48 };
const BOOT_BAY = { x: 30, y: 14, w: 24, h: 20, r: 4, step: 30 };
const BOOT_SLOT = { w: 11, h: 3 };
const BOOT_LED = { x: 168, across: 12, step: 18 };
// the lit cloud's status strip: `y` from the lit cloud's top, its three LEDs
// centred in it on a step
const BOOT_STRIP = { y: 124, w: 76, h: 24, step: 19 };
// the ink outline a rack part wears, and the hard shadow's offset right and
// down under a unit, the strip and a lobe (a unit's and the strip's is
// `--cel-rest`'s)
const BOOT_INK = 2;
const BOOT_CEL = 3;
// the five lobes the bloom throws: dx, dy from the lit cloud's centre, radius
const BOOT_LOBES = [[-11, -110, 6], [-124, -72, 9], [128, -70, 9], [-180, 57, 12], [186, 60, 10]];

// the LED wave, bottom unit to top, left to right: the one beat drawn out
const LED_START = 400;
const LED_STEP = 80;
const LED_POP = 120;
const LED_HOLD = 60;
const SQUASH_AT = LED_START + 8 * LED_STEP + LED_POP + LED_HOLD;
// the intro's exit: the field and veil out, or the reduced form's fade out
const INTRO_OUT = 256;
// the page weather between two pages: the intro's close at 0.85x, a hold
// under full cover, the reopen at 0.8x
const VEIL_IN = 153;
const WEATHER_IN = 272;
const WEATHER_HOLD = 60;
const WEATHER_OUT = 205;

const n2 = v => +v.toFixed(2);

// a stage cloud: the sky's own drawing as one svg, a path per part, painted by
// the sheet. `w` and `h` are the svg's own size
function drawBootCloud(host, spec, ...kinds) {
  const { parts, box } = cloudArt(spec.shape, spec.w, spec.blush);
  const w = Math.ceil(box[2] - box[0]) + 2 * CLOUD_GUTTER;
  const h = Math.ceil(box[3] - box[1]) + 2 * CLOUD_GUTTER;
  const svg = ownChild(host, 'boot-cloud', { tag: 'svg', svg: true, reuse: false });
  svg.classList.add(...kinds);
  drawPart(svg, { viewBox: `${n2(box[0] - CLOUD_GUTTER)} ${n2(box[1] - CLOUD_GUTTER)} ${w} ${h}`, width: w, height: h });
  svg.style.left = `${spec.x - CLOUD_GUTTER}px`;
  svg.style.top = `${spec.y - CLOUD_GUTTER}px`;
  for (const { tone, d } of parts) drawPart(ownChild(svg, `boot-cloud-${tone}`, { tag: 'path', svg: true, reuse: false }), { d });
  return { el: svg, spec, w, h };
}

// a rack part's svg, as large as its own box with the box's px as its units; a
// shape may paint past the box (a cel, a lobe's rim), as a stage cloud's does
const sizeArt = (svg, w, h) => drawPart(svg, { viewBox: `0 0 ${w} ${h}`, width: w, height: h });

// an outlined box or disc as one shape, its path half the outline inside the
// box, so the stroke's outer edge is the box's own; a box given no corner
// takes it from the sheet
const inkedBox = ({ x, y, w, h, r }) => ({
  x: x + BOOT_INK / 2, y: y + BOOT_INK / 2, width: w - BOOT_INK, height: h - BOOT_INK,
  ...(r === undefined ? {} : { rx: r - BOOT_INK / 2 }), 'stroke-width': BOOT_INK,
});
const inkedDisc = (cx, cy, across) => ({ cx, cy, r: (across - BOOT_INK) / 2, 'stroke-width': BOOT_INK });

function buildUnit(tower, top) {
  const { w, h } = BOOT_UNIT;
  const unit = ownChild(tower, 'boot-unit', { tag: 'svg', svg: true, reuse: false });
  sizeArt(unit, w, h);
  unit.style.top = `${top}px`;
  drawPart(ownChild(unit, 'boot-unit-cel', { tag: 'rect', svg: true }), { x: BOOT_CEL, y: BOOT_CEL, width: w, height: h });
  drawPart(ownChild(unit, 'boot-unit-body', { tag: 'rect', svg: true }), inkedBox({ x: 0, y: 0, w, h }));
  for (let b = 0; b < 4; b++) {
    const bay = { ...BOOT_BAY, x: BOOT_BAY.x + b * BOOT_BAY.step };
    drawPart(ownChild(unit, 'boot-bay', { tag: 'rect', svg: true, reuse: false }), inkedBox(bay));
    drawPart(ownChild(unit, 'boot-bay-slot', { tag: 'rect', svg: true, reuse: false }), {
      x: bay.x + (bay.w - BOOT_SLOT.w) / 2, y: bay.y + (bay.h - BOOT_SLOT.h) / 2,
      width: BOOT_SLOT.w, height: BOOT_SLOT.h, rx: BOOT_SLOT.h / 2,
    });
  }
  const leds = [0, 1, 2].map(i => {
    const cx = BOOT_LED.x + i * BOOT_LED.step + BOOT_LED.across / 2;
    drawPart(ownChild(unit, 'boot-led', { tag: 'circle', svg: true, reuse: false }), inkedDisc(cx, h / 2, BOOT_LED.across));
    const lit = ownChild(unit, 'boot-led-lit', { tag: 'circle', svg: true, reuse: false });
    drawPart(lit, { cx, cy: h / 2, r: BOOT_LED.across / 2 - BOOT_INK });
    return lit;
  });
  return { unit, leds };
}

function buildRack(box) {
  const tower = ownChild(box, 'boot-tower');
  tower.style.left = `${BOOT_TOWER.x}px`;
  tower.style.top = `${BOOT_TOWER.y}px`;
  const units = [0, 1, 2].map(i => buildUnit(tower, i * BOOT_PITCH));
  return { tower, units };
}

function buildStrip(puff, middle) {
  const { y, w, h, step } = BOOT_STRIP;
  const strip = ownChild(puff, 'boot-strip', { tag: 'svg', svg: true });
  sizeArt(strip, w, h);
  strip.style.left = `${middle - w / 2}px`;
  strip.style.top = `${y}px`;
  drawPart(ownChild(strip, 'boot-strip-cel', { tag: 'rect', svg: true }), { x: BOOT_CEL, y: BOOT_CEL, width: w, height: h, rx: h / 2 });
  drawPart(ownChild(strip, 'boot-strip-body', { tag: 'rect', svg: true }), inkedBox({ x: 0, y: 0, w, h, r: h / 2 }));
  [-1, 0, 1].forEach(i => {
    drawPart(ownChild(strip, 'boot-strip-led', { tag: 'circle', svg: true, reuse: false }), inkedDisc(w / 2 + i * step, h / 2, BOOT_LED.across));
  });
}

function buildPuff(box) {
  const puff = ownChild(box, 'boot-puff');
  const lit = drawBootCloud(puff, { ...BOOT_LIT, x: 0, y: 0 }, 'boot-cloud-lit');
  const width = lit.w - 2 * CLOUD_GUTTER;
  const height = lit.h - 2 * CLOUD_GUTTER;
  puff.style.left = `${BOOT_LIT.x}px`;
  puff.style.top = `${BOOT_LIT.y}px`;
  puff.style.width = `${width}px`;
  puff.style.height = `${height}px`;
  buildStrip(puff, width / 2);
  const lobes = BOOT_LOBES.map(([dx, dy, r]) => {
    const lobe = ownChild(puff, 'boot-lobe', { tag: 'svg', svg: true, reuse: false });
    sizeArt(lobe, 2 * r, 2 * r);
    lobe.style.left = `${width / 2 + dx - r}px`;
    lobe.style.top = `${height / 2 + dy - r}px`;
    drawPart(ownChild(lobe, 'boot-lobe-plate', { tag: 'circle', svg: true }), { cx: r + BOOT_CEL * 0.85, cy: r + BOOT_CEL, r });
    drawPart(ownChild(lobe, 'boot-lobe-ink', { tag: 'circle', svg: true }), { cx: r, cy: r, r, 'stroke-width': BOOT_INK });
    return { lobe, dx, dy };
  });
  return { puff, lobes };
}

function buildStage(host, withRack) {
  const stage = ownChild(host || document.body, 'boot-stage', { reuse: false });
  if (host) stage.classList.add('boot-contained');
  const veil = ownChild(stage, 'boot-veil');
  const box = ownChild(stage, 'boot-box');
  const field = BOOT_FIELD.map(c => drawBootCloud(box, c));
  // drawn before the racks, so the bottom unit's foot and cel paint over its top edge
  field.push(withRack ? drawBootCloud(box, BOOT_PLATFORM, 'boot-cloud-platform') : drawBootCloud(box, BOOT_CENTRE));
  const rack = withRack ? buildRack(box) : null;
  const puff = withRack ? buildPuff(box) : null;
  return { stage, veil, field, rack, puff };
}

// where a cloud waits off the box's edge before it enters and after it leaves
function offEdge({ spec, w, h }) {
  const { x, y, from } = spec;
  // past the gutter and any width a line gains when the stage scales, to spare
  const gap = 20;
  const away = {
    left: `translateX(${-(x + w + gap)}px)`, right: `translateX(${BOOT_W - x + gap}px)`,
    top: `translateY(${-(y + h + gap)}px)`, bottom: `translateY(${BOOT_H - y + gap}px)`,
  };
  return away[from];
}

// the system's arrival curve, read off the token so the run follows it
const arrivalCurve = () => getComputedStyle(document.documentElement).getPropertyValue('--ease-out').trim() || 'ease-out';

function introMotion({ veil, field, rack, puff }, covered) {
  const arrive = arrivalCurve();
  const plays = [];
  const add = (id, el, frames, timing) => plays.push({ id, el, frames, timing });
  const out = SQUASH_AT + 210;
  // a load covered from its first paint has the veil whole already: the fade
  // would let the page shine through under it
  if (!covered) add('veil-in', veil, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: arrive, fill: 'both' });
  add('veil-out', veil, [{ opacity: 1 }, { opacity: 0 }], { delay: out, duration: INTRO_OUT, easing: 'ease-in', fill: 'forwards' });
  field.forEach((cloud, i) => {
    add(`cloud-in-${i}`, cloud.el, [{ transform: offEdge(cloud) }, { transform: 'none' }], { duration: 320, easing: arrive, fill: 'both' });
    add(`cloud-out-${i}`, cloud.el, [{ transform: 'none' }, { transform: offEdge(cloud) }], { delay: out, duration: INTRO_OUT, easing: 'ease-in', fill: 'forwards' });
  });
  const bottomFirst = [...rack.units].reverse();
  bottomFirst.forEach(({ unit }, k) => {
    add(`drop-${k}`, unit, [
      { transform: 'translateY(-120px)', opacity: 0, easing: 'ease-in' },
      { transform: 'none', opacity: 1, offset: 0.62, easing: arrive },
      { transform: 'scale(1.04, 0.9)', offset: 0.8 },
      { transform: 'none' },
    ], { delay: 100 + 65 * k, duration: 190, fill: 'both' });
  });
  bottomFirst.flatMap(({ leds }) => leds).forEach((lit, k) => {
    add(`led-${k}`, lit, [
      { opacity: 0, transform: 'scale(0.4)' },
      { opacity: 1, transform: 'scale(1.3)', offset: 0.55 },
      { opacity: 1, transform: 'none' },
    ], { delay: LED_START + k * LED_STEP, duration: LED_POP, easing: 'ease-out', fill: 'both' });
  });
  add('squash', rack.tower, [{ transform: 'none' }, { transform: 'scale(1.06, 0.86)' }], { delay: SQUASH_AT, duration: 60, easing: 'ease-in', fill: 'forwards' });
  rack.units.forEach(({ unit }, i) => {
    add('units-out', unit, [
      { transform: 'none', opacity: 1 },
      { transform: `translateY(${(1 - i) * BOOT_PITCH}px) scale(0.4)`, opacity: 0 },
    ], { delay: SQUASH_AT + 60, duration: 70, easing: 'linear', fill: 'forwards' });
  });
  // the bloom grows over its first 90 ms, overshoots a touch and settles
  add('bloom', puff.puff, [
    { opacity: 0, transform: 'scale(0.45)', easing: 'ease-out' },
    { opacity: 1, offset: 0.1 },
    { transform: 'scale(1.06)', offset: 0.45, easing: 'ease-in-out' },
    { opacity: 1, transform: 'none' },
  ], { delay: SQUASH_AT + 60, duration: 200, fill: 'both' });
  // each lobe leaves the cloud's edge, reaches its place a third of the way in
  // and drifts on out as it fades
  puff.lobes.forEach(({ lobe, dx, dy }) => {
    add('lobes', lobe, [
      { transform: `translate(${n2(-dx * 0.3)}px, ${n2(-dy * 0.3)}px) scale(0.6)`, opacity: 0, easing: 'ease-out' },
      { opacity: 1, offset: 0.12 },
      { transform: 'none', offset: 0.3 },
      { opacity: 1, offset: 0.75 },
      { transform: `translate(${n2(dx * 0.35)}px, ${n2(dy * 0.35)}px)`, opacity: 0 },
    ], { delay: SQUASH_AT + 100, duration: 230, fill: 'both' });
  });
  // the lift rides on top of the bloom's own settle rather than replacing it
  add('lift', puff.puff, [
    { transform: 'translateY(0)', easing: 'ease-in' },
    { transform: 'translateY(-190px)', offset: 0.55 },
    { transform: 'translateY(-620px)' },
  ], { delay: SQUASH_AT + 180, duration: 290, fill: 'forwards', composite: 'add' });
  return plays;
}

// reduced motion keeps the fades and drops every transform: the weather fades
// up at rest, the tower lights, a cross-fade to the lit cloud, a fade out
function introStill({ stage, rack, puff }) {
  const plays = [];
  const add = (id, el, frames, timing) => plays.push({ id, el, frames, timing });
  add('fade-in', stage, [{ opacity: 0 }, { opacity: 1 }], { duration: 180, fill: 'both' });
  [...rack.units].reverse().flatMap(({ leds }) => leds).forEach((lit, k) => {
    add(`led-${k}`, lit, [{ opacity: 0 }, { opacity: 1 }], { delay: 200 + 60 * k, duration: 120, fill: 'both' });
  });
  add('tower-out', rack.tower, [{ opacity: 1 }, { opacity: 0 }], { delay: 840, duration: 200, fill: 'forwards' });
  add('bloom', puff.puff, [{ opacity: 0 }, { opacity: 1 }], { delay: 840, duration: 200, fill: 'both' });
  add('fade-out', stage, [{ opacity: 1 }, { opacity: 0 }], { delay: 1140, duration: INTRO_OUT, fill: 'forwards' });
  return plays;
}

/* The page weather in two halves played back to back: `closeMotion` ends
   covered, and `openMotion` reopens after the hold. A view transition swaps
   the old page for the new one under the cover between them. */
function closeMotion({ veil, field }) {
  const arrive = arrivalCurve();
  return [
    { id: 'veil-in', el: veil, frames: [{ opacity: 0 }, { opacity: 1 }], timing: { duration: VEIL_IN, easing: arrive, fill: 'both' } },
    ...field.map((cloud, i) => ({
      id: `cloud-in-${i}`, el: cloud.el, frames: [{ transform: offEdge(cloud) }, { transform: 'none' }],
      timing: { duration: WEATHER_IN, easing: arrive, fill: 'both' },
    })),
  ];
}

function openMotion({ veil, field }, after) {
  const timing = { delay: after + WEATHER_HOLD, duration: WEATHER_OUT, easing: 'ease-in', fill: 'forwards' };
  return [
    { id: 'veil-out', el: veil, frames: [{ opacity: 1 }, { opacity: 0 }], timing },
    ...field.map((cloud, i) => ({ id: `cloud-out-${i}`, el: cloud.el, frames: [{ transform: 'none' }, { transform: offEdge(cloud) }], timing })),
  ];
}

const weatherMotion = parts => [...closeMotion(parts), ...openMotion(parts, WEATHER_IN)];

// reduced motion: the backdrop cross-fades over the page and back off it
const STILL_IN = 110;
const STILL_OUT = 160;
const closeStill = ({ stage }) => [{ id: 'fade-in', el: stage, frames: [{ opacity: 0 }, { opacity: 1 }], timing: { duration: STILL_IN, fill: 'both' } }];
const openStill = ({ stage }, after) => [{
  id: 'fade-out', el: stage, frames: [{ opacity: 1 }, { opacity: 0 }],
  timing: { delay: after, duration: STILL_OUT, fill: 'forwards' },
}];
const weatherStill = parts => [...closeStill(parts), ...openStill(parts, STILL_IN)];

const TIMELINES = {
  intro: [introMotion, introStill],
  weather: [weatherMotion, weatherStill],
};

// the moment the whole weather covers the page: a view transition swaps the
// old page's snapshot for the new page under it
const coveredAt = still => (still ? STILL_IN : WEATHER_IN);

// an event the browser marks not cancelable (a touchcancel, a touch once it
// scrolls) logs an intervention when refused, so only its propagation stops
const swallow = e => {
  if (e.cancelable) e.preventDefault();
  e.stopImmediatePropagation();
};

/* The page under the page weather takes no input until it shows: keys stop at
   the window before any handler sees them, and the stage itself eats the
   pointer and the wheel. Nothing moves the focus, so the page keeps whatever
   focus it would have had. */
const KEY_EVENTS = ['keydown', 'keypress', 'keyup'];

function lockInput(run) {
  KEY_EVENTS.forEach(type => addEventListener(type, swallow, true));
  ['pointerdown', 'mousedown', 'wheel'].forEach(type => run.stage.addEventListener(type, swallow, { passive: false }));
  return () => KEY_EVENTS.forEach(type => removeEventListener(type, swallow, true));
}

/* Under the intro, a key press, a pointer press or a wheel turn ends it
   instead (`leaveEarly`), and that input reaches nothing on the page: every
   event of it is taken at the window in the capture phase, ahead of every
   handler below the window and every window listener added after this one
   (the cursor's, added first, still sees it), with its default refused, from
   its first event to its release and the click or context menu the release
   sets off, however long it is held after the stage leaves. A wheel turn has
   no release: its stream of events (a spun wheel's notches, a trackpad's
   swipe and its momentum) is one turn until none arrives for `WHEEL_QUIET`.
   While the stage stands, every other input is taken the same way, but for
   the release of a press that began before the lock caught it: a mouse's or
   pen's `pointerup` and `mouseup`, a finger's `touchend` and `pointerup`, a
   `pointercancel` or `touchcancel`, and a key's `keyup` reach the page,
   while the `click`, `auxclick`, `dblclick` or `contextmenu` the
   release sets off stays taken, and a tap's own `mousedown` and `mouseup`
   with it, whenever it comes, the stage gone or not, unless another press
   comes before it. The lock tells them by what it recorded: a pointer by its
   id, a finger by its touch identifier, a key by its code; a `mouseup`
   carries no id, and a mouse or pen whose `pointerdown` default was refused
   sends none at all (measured 2026-12-04, headless Chrome), so one arriving
   while the stage stands belongs to a press the lock never saw begin, or to
   a tap. What the lock holds of a press ends on that press's own end; a
   click it waits for ends on that click or on the next press of any kind:
   never on a clock, and never on a blur or another focus change, after
   which the release may still come here. A press whose release went to
   another window ends when the same key, pointer or finger presses again.
   Once the stage has left, only the events of a press it caught, of a
   release it let pass and of the turn are taken, and any new input reaches
   the page. A pointer move passes. An event a script dispatches
   skips nothing and passes, but a key while the stage stands, taken as the
   page weather's lock takes one. Nothing moves the focus, so the page keeps
   whatever focus it would have had. */
const SKIP_EVENTS = ['keydown', 'pointerdown', 'wheel'];
// wheel events closer together than this are one turn; the browser sends no
// event that ends one, so the next turn is the first event after this quiet
const WHEEL_QUIET = 200;
const CLICKS = ['click', 'auxclick', 'dblclick', 'contextmenu'];
const INPUT_EVENTS = [
  ...SKIP_EVENTS, 'keypress', 'keyup', 'pointerup', 'pointercancel', 'mousedown', 'mouseup',
  ...CLICKS, 'touchstart', 'touchmove', 'touchend', 'touchcancel',
];
// passive: false, or the browser takes a window's touch and wheel listeners as
// passive and scrolls whatever they refuse
const TAKE = { capture: true, passive: false };

// a repeat begins no press: it leaves the key to the begin the lock saw, or to
// none, so a key held from before the lock still gets its keyup
const beginsPress = e => e.type === 'pointerdown' || e.type === 'touchstart' || (e.type === 'keydown' && !e.repeat);
const PRESS_ENDS = ['keyup', 'pointerup', 'pointercancel', 'touchend', 'touchcancel'];
const pressesOf = e => {
  if (e.type.startsWith('key')) return [`key ${e.code}`];
  if (e.type.startsWith('touch')) return [...e.changedTouches].map(touch => `finger ${touch.identifier}`);
  return [`pointer ${e.pointerId}`];
};

function skipOnInput(run) {
  // each press the lock caught and has not seen end
  const held = new Set();
  // each pointer released under the lock whose click family can still come, by
  // its press: its pointer type
  const lifted = new Map();
  // a dblclick names no pointer and follows its click, one counting two, in
  // the same dispatch (measured 2026-12-04, headless Chrome)
  let doubling = false;
  let turning = 0;
  const taking = () => run.stage.isConnected || held.size > 0 || lifted.size > 0 || doubling || turning !== 0;
  const isHeld = e => pressesOf(e).some(press => held.has(press));
  const letGo = e => pressesOf(e).forEach(press => held.delete(press));

  // a tap's own mousedown and mouseup name no pointer and come before its
  // click, so while a finger waits for its click, any may be its tap's
  const ofTap = () => [...lifted.values()].includes('touch');

  // the presses a click, auxclick or context menu can be of: the pointer it
  // names, none for a context menu the keyboard opens, which names the mouse
  // but no button (measured 2026-12-07, headless Chrome), and, on an engine
  // whose clicks name no pointer, every one that still waits
  const clickedBy = e => {
    if (!(e instanceof PointerEvent)) return [...lifted.keys()];
    return e.button < 0 ? [] : pressesOf(e);
  };

  // once the stage has left: an event of a press or turn the lock caught, or
  // of a release it let pass, never one of a new press beside it; a held
  // mouse's second button sets off events that name the held press
  const isOwn = e => {
    if (e.type === 'wheel') return turning !== 0;
    if (e.type === 'dblclick') return doubling;
    if (e.type === 'mousedown' || e.type === 'mouseup') return ofTap();
    if (CLICKS.includes(e.type)) return clickedBy(e).some(press => held.has(press) || lifted.has(press));
    return isHeld(e);
  };

  // while the stage stands: the release of a press begun before the lock
  // caught it, which nothing the lock recorded names (the comment above)
  const isEarlyRelease = e => (e.type === 'mouseup' ? !ofTap() : PRESS_ENDS.includes(e.type) && !isHeld(e));

  const settle = () => {
    if (taking()) return;
    INPUT_EVENTS.forEach(type => removeEventListener(type, take, TAKE));
  };
  function take(e) {
    if (!e.isTrusted) {
      if (run.stage.isConnected && KEY_EVENTS.includes(e.type)) swallow(e);
      return;
    }
    // a new press ends what an earlier one left: the same key, pointer or
    // finger was let go where this window never saw it (its release went to
    // another window), and a click still awaited has come or never will, but
    // for the tap of a finger whose release the page still handles: once the
    // stage has left, that tap reaches the page (measured 2026-12-07, headless
    // Chrome)
    if (beginsPress(e)) {
      letGo(e);
      lifted.clear();
    }
    // a pen whose release sends a touchend taps as a finger does; one that
    // sends none has its mouseup in its release's own dispatch
    if (e.type === 'touchend') lifted.forEach((type, press) => type === 'pen' && lifted.set(press, 'touch'));
    const standing = run.stage.isConnected;
    const passes = standing ? isEarlyRelease(e) : !isOwn(e);
    doubling = !passes && e.type === 'click' && e.detail === 2;
    // a release under the lock waits for its click family, a caught finger's
    // included once the stage has left: its tap's touchstart missed the lock
    // and its click still follows (measured 2026-12-11, headless Chrome)
    const waits = passes ? standing : e.pointerType !== 'touch' || !standing;
    if (e.type === 'pointerup' && waits) pressesOf(e).forEach(press => lifted.set(press, e.pointerType));
    if (passes) {
      settle();
      return;
    }
    swallow(e);
    if (beginsPress(e)) pressesOf(e).forEach(press => held.add(press));
    if (PRESS_ENDS.includes(e.type)) letGo(e);
    if (e.type === 'click') clickedBy(e).forEach(press => lifted.delete(press));
    if (SKIP_EVENTS.includes(e.type) && standing) leaveEarly(run);
    if (e.type === 'wheel') {
      clearTimeout(turning);
      turning = setTimeout(() => {
        turning = 0;
        settle();
      }, WHEEL_QUIET);
    }
    settle();
  }
  INPUT_EVENTS.forEach(type => addEventListener(type, take, TAKE));
  // a finger keeps its touchstart's target, the stage, for its whole touch,
  // so once the stage has left the document its end reaches the stage's own
  // listeners and never the window's (measured 2026-12-03, headless Chrome)
  ['touchend', 'touchcancel'].forEach(type => run.stage.addEventListener(type, e => {
    letGo(e);
    settle();
  }));
  return settle;
}

/* The intro ended early: every part holds where it stands while the stage
   fades out over the intro's own exit, or over what is left of the run when
   that is shorter, so a skip never ends it later than the plan. The reduced
   form is the same fade at the reduced exit's own pace. */
function leaveEarly(run) {
  if (run.leaving) return;
  run.leaving = true;
  // a reduced-motion covered run still holds the cover under its fade-in, and
  // a skip reveals the page now
  run.liftCover?.();
  // the animation ending last is still running while the stage stands, so its
  // own time is the run's; one already over holds its end time
  const endOf = a => a.effect.getComputedTiming().endTime;
  const last = run.animations.reduce((a, b) => (endOf(b) > endOf(a) ? b : a));
  const left = endOf(last) - last.currentTime;
  const from = getComputedStyle(run.stage).opacity;
  run.animations.forEach(a => a.pause());
  const exit = run.stage.animate([{ opacity: from }, { opacity: 0 }], {
    duration: Math.max(0, Math.min(INTRO_OUT, left)), easing: run.still ? 'linear' : 'ease-in', fill: 'forwards',
  });
  run.animations.push(exit);
  Promise.allSettled([exit.finished]).then(run.release);
}

let bootRun = null;

/* One run: the stage built, its input lock on, its timeline launched paused in
   one task so a caller can start it on the clock it needs. The run leaves in
   the task its last animation settles in. */
function stageBoot(kind, host, covered = false) {
  const still = reducedMotion();
  const parts = buildStage(host, kind === 'intro');
  const { stage } = parts;
  const frame = host || document.documentElement;
  const fit = () => stage.style.setProperty('--boot-scale', String(Math.max(frame.clientWidth / BOOT_W, frame.clientHeight / BOOT_H)));
  fit();
  addEventListener('resize', fit);
  const run = { still, stage, animations: [], covered };
  let unlock = () => {};
  if (!host) unlock = kind === 'intro' ? skipOnInput(run) : lockInput(run);
  run.release = () => {
    stage.remove();
    run.animations.forEach(a => a.cancel());
    removeEventListener('resize', fit);
    unlock();
    // the cover's mark and its lifted state leave with the stage
    if (covered) document.documentElement.classList.remove(INTRO_MARK, INTRO_LIVE);
    if (bootRun === run) bootRun = null;
  };
  run.launch = (timeline, ...args) => {
    const animations = timeline(parts, ...args).map(({ id, el, frames, timing }) => {
      const animation = el.animate(frames, timing);
      animation.id = id;
      animation.pause();
      return animation;
    });
    run.animations.push(...animations);
    run.done = Promise.allSettled(animations.map(a => a.finished)).then(run.release);
    return animations;
  };
  // `play()` rewinds an animation sought past its end, so one already over
  // is finished where it stands instead
  run.start = () => run.animations.forEach(a => {
    if (a.currentTime >= a.effect.getComputedTiming().endTime) a.finish();
    else a.play();
  });
  // poses the whole timeline at one moment of its own clock, before it starts
  run.seek = at => run.animations.forEach(a => { a.currentTime = at; });
  run.launch(TIMELINES[kind][still ? 1 : 0], covered);
  bootRun = run;
  return run;
}

// whether the page's head script put the cover up and its own lift has not
// started: a page without the head script has no mark, and one whose sheet
// never arrived has no cover rule to read
function coverStillUp() {
  const root = document.documentElement;
  if (!root.classList.contains(INTRO_MARK)) return false;
  const cover = getComputedStyle(root, '::before');
  return cover.content !== 'none' && cover.visibility !== 'hidden' && parseFloat(cover.opacity) === 1;
}

/* The intro on a load whose page the head script covered: the moving form's
   veil is whole from its first frame and the cover leaves in the same task
   (both paint the same sky); the reduced form's fade runs over the cover
   until the stage is opaque, then the cover leaves under it. */
function playIntroCovered() {
  if (bootRun) return bootRun.done;
  const root = document.documentElement;
  const run = stageBoot('intro', null, true);
  run.liftCover = () => root.classList.add(INTRO_LIVE);
  if (run.still) {
    const fade = run.animations.find(a => a.id === 'fade-in');
    if (fade) fade.finished.then(run.liftCover, () => {});
    else run.liftCover();
  } else {
    run.liftCover();
  }
  run.start();
  return run.done;
}

/* Plays the intro now, whatever the session flag says; with a host element the
   run stays inside it and leaves the page's input alone (a replay button's
   run). A run already on screen is the one returned. */
export function playIntro(host = null) {
  if (bootRun) return bootRun.done;
  const run = stageBoot('intro', host);
  run.start();
  return run.done;
}

// the page weather in place, with no navigation: the close and the reopen alone
export function playWeather(host = null) {
  if (bootRun) return bootRun.done;
  const run = stageBoot('weather', host);
  run.start();
  return run.done;
}

// true once per tab session; storage that throws (a sandboxed frame, storage
// switched off) answers false: no intro plays (a load shows the page at once,
// a move into it goes as `arrive` says)
function claimIntro() {
  try {
    if (sessionStorage.getItem(INTRO_KEY)) return false;
    sessionStorage.setItem(INTRO_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/* A move between two pages rides the browser's cross-document view transition,
   which components.css opts every page into (`@view-transition` takes no
   selector) and a page that takes part repeats inline in its head, because
   the browser can settle its opt-in before the external sheet counts. The
   weather plays only on arrival, between two pages that both carry
   `data-weather`, on a move the browser carries in a view transition (one
   origin, never a reload or the address bar); every other move is a plain
   navigation. The pages decide it each about itself, with no request to the
   other:
   - the leaving page draws nothing, however long its navigation waits: the
     browser's own loading indicator is the only feedback until the next page
     shows. An opted-in page leaves the next one a note naming itself.
   - a page without `data-weather` drops the transition when it leaves, and
     shows itself from its first frame when it arrives.
   - an arriving opted-in page that finds the note draws the weather over the
     browser's picture of the old one: its stage is captured as a layer of
     its own over that picture, the new page stays hidden under it until the
     veil covers the screen, the transition ends there (nothing it hides
     differs from the live page), and the weather reopens on the new page
     after the hold.
   - such a page whose script runs after its first frame finds the
     transition still holding the old picture (components.css holds it) and
     cross-fades it into the covered stage, then reopens.
   - an opted-in page that finds no note (storage that throws, a leaving page
     whose script never ran), or whose load the intro covers, ends the
     transition: at its first frame, or, when its script runs after that
     frame, as the script runs, the old picture held until then. */

// a transition skipped here rejects `ready` with an AbortError, one the browser
// dropped on its own with an InvalidStateError; `arrive` covers for both
function expectEnded(ended) {
  if (ended.name !== 'AbortError' && ended.name !== 'InvalidStateError') throw ended;
}

function endTransition(transition) {
  // a transition the browser already revealed throws here, before any promise
  // exists to catch it: a late page finding its transition over is not an error
  try {
    transition.skipTransition();
  } catch (err) {
    expectEnded(err);
  }
}

function skipQuietly(transition) {
  transition.ready.catch(expectEnded);
  endTransition(transition);
}

function keepNote(note) {
  try {
    sessionStorage.setItem(NOTE_KEY, JSON.stringify(note));
  } catch {
    // storage that throws keeps no note: the next page plays no weather and
    // shows itself at its first frame, or, opted in with a script that runs
    // after that frame, when the script runs
  }
}

function dropNote() {
  try {
    sessionStorage.removeItem(NOTE_KEY);
  } catch {
    // storage that throws never kept a note to drop
  }
}

// the note the page this one replaced kept, or null: matched on the history
// entry that page stood on, so a stale note (one its replacement never read)
// is never someone else's
function takeNote() {
  let note = null;
  try {
    note = JSON.parse(sessionStorage.getItem(NOTE_KEY) || 'null');
  } catch {
    return null;
  }
  const from = navigation.activation && navigation.activation.from;
  if (!note || !from || note.from !== from.id) return null;
  dropNote();
  return note;
}

/* The leaving page's word to the next one: an opted-in page leaves a note
   naming it, on a move the browser carries in a view transition. A page
   without the attribute leaves none and drops the transition, so the
   browser's own opt-in (every page loading components.css) never plays
   between pages that did not both opt in. */
function handOver(e) {
  if (!document.documentElement.hasAttribute(WEATHER_ATTR)) {
    if (e.viewTransition) skipQuietly(e.viewTransition);
    return;
  }
  // a move from the address bar and a reload get no transition (measured
  // 2026-11-28, Chrome 157): the next page shows plainly
  if (!e.viewTransition || !navigation.currentEntry) {
    dropNote();
    return;
  }
  keepNote({ from: navigation.currentEntry.id });
}

/* The arrival. `late` is a script that ran after the page's first frame, the
   browser's transition (if it kept one) already showing the old picture. */
function arrive(transition, late) {
  const note = takeNote();
  // the weather plays only between two opted-in pages; the intro covers this
  // load already. A late script skips too: on an opted-in page the stylesheet
  // still holds the old picture for it
  if (bootRun || !note || !document.documentElement.hasAttribute(WEATHER_ATTR)) {
    if (transition) skipQuietly(transition);
    return;
  }
  // nothing left to cover for: the page has shown
  if (late && !transition) return;
  const run = stageBoot('weather', null);
  const covers = run.still ? STILL_IN : VEIL_IN;
  if (late) {
    fadeIntoCover(transition, run, coveredAt(run.still), covers);
    return;
  }
  if (!transition) {
    // the browser dropped the transition, so no picture of the old page is
    // left to draw over: the veil goes up whole at once
    run.seek(covers);
    run.start();
    return;
  }
  run.stage.style.viewTransitionName = MOVE_NAME;
  run.start();
  const veil = run.animations.find(a => a.id === 'veil-in' || a.id === 'fade-in');
  // the new page shows only once the veil covers the screen. The pair that
  // holds the old picture lives on the root's view-transition pseudo-elements,
  // and an animation left there outlives the move: it wedges the page's next
  // view transition, the theme toggle's own crossfade included. Both go the
  // moment the transition ends, on either path out.
  const hides = [];
  const dropHides = () => hides.forEach(a => a.cancel());
  transition.ready.then(() => {
    // held until the transition is skipped under the full veil
    const hide = { duration: covers, iterations: Infinity, pseudoElement: '::view-transition-new(root)' };
    hides.push(document.documentElement.animate({ opacity: [0, 0] }, hide));
    hides.push(document.documentElement.animate({ opacity: [1, 1] }, { ...hide, pseudoElement: '::view-transition-old(root)' }));
    return veil.finished;
  }).then(() => {
    // an end that throws must still take the hides with it
    try {
      endTransition(transition);
    } finally {
      dropHides();
    }
  }, ended => {
    // the browser dropped the transition before the veil covered: put the
    // veil up whole so the new page never shows under a partial one
    dropHides();
    expectEnded(ended);
    if (veil.currentTime < covers) run.seek(covers);
  });
}

// a late script: the old picture (held by components.css) cross-fades into
// the stage at full cover, the transition ends under it, then the reopen. A
// move started under an arrival's weather brings that stage along as
// `boot-weather`'s old picture (measured 2026-11-28, Chrome 157), which fades
// with the rest.
function fadeIntoCover(transition, run, closed, covers) {
  run.seek(closed);
  const fade = { duration: covers, fill: 'forwards' };
  const fades = [
    document.documentElement.animate({ opacity: [0, 1] }, { ...fade, pseudoElement: '::view-transition-new(root)' }),
    document.documentElement.animate({ opacity: [1, 0] }, { ...fade, pseudoElement: '::view-transition-old(root)' }),
    document.documentElement.animate({ opacity: [1, 0] }, { ...fade, pseudoElement: '::view-transition-old(boot-weather)' }),
  ];
  const old = fades[1];
  const dropFades = () => fades.forEach(a => a.cancel());
  // a transition the browser ended mid-fade leaves the live page, the stage at
  // full cover, on screen: the reopen runs from there either way. The three
  // fills end with the transition, never after it.
  old.finished.then(() => {
    try {
      endTransition(transition);
    } finally {
      dropFades();
    }
  }, ended => {
    dropFades();
    expectEnded(ended);
  }).finally(run.start);
}

function initMoves() {
  if (!('CSSViewTransitionRule' in window) || !window.navigation) return;
  if (!once(document.documentElement, 'uiMoves')) return;
  addEventListener('pageswap', handOver);
  // the inbound transition is up before `pagereveal`; one the browser drops
  // on its own (a page slow to render) reaches `arrive` as none at all
  if (document.activeViewTransition) document.activeViewTransition.ready.catch(expectEnded);
  // `pagereveal` fires before the first frame's animation callbacks, so a
  // first callback that has not seen it ran after it: this script is late.
  // (The transition object is up before `pagereveal`, so it cannot tell.)
  let revealed = false;
  addEventListener('pagereveal', e => {
    revealed = true;
    arrive(e.viewTransition, false);
  });
  requestAnimationFrame(() => {
    if (!revealed) arrive(document.activeViewTransition, true);
    revealed = true;
  });
}

export function initBoot() {
  document.querySelectorAll('[data-intro-replay], [data-weather-replay]').forEach(btn => {
    if (!once(btn, 'uiBootReplay')) return;
    const play = btn.hasAttribute('data-intro-replay') ? playIntro : playWeather;
    const hostId = btn.getAttribute('data-intro-replay') || btn.getAttribute('data-weather-replay');
    btn.addEventListener('click', () => play(hostId ? document.getElementById(hostId) : null));
  });
  const root = document.documentElement;
  if (!once(root, 'uiBoot')) return;
  const marked = root.classList.contains(INTRO_MARK);
  const clearCover = () => root.classList.remove(INTRO_MARK, INTRO_LIVE);
  if (!root.hasAttribute(WEATHER_ATTR) || !claimIntro()) {
    if (marked) clearCover();
    return;
  }
  // no mark: a page without the head script plays the intro as it always has
  if (!marked) { playIntro(); return; }
  // the mark without a whole cover left: the wait ended before ui.js arrived,
  // so this load has missed its intro and stays shown
  if (!coverStillUp()) { clearCover(); return; }
  playIntroCovered();
}

/* ====================== reveals and sticky headers ====================== */

/* --vp-w is the viewport width minus a classic scrollbar, which 100vw wrongly
   includes. Every full-bleed rule reads it (.band, .section-sticky.is-stuck), so
   it is written unconditionally: the old split, where only the reveal controller
   wrote it, shipped a horizontal scrollbar on any page with a sticky header and
   no reveals. In a sidebar shell, call this with the scrolling column instead. */
export function initViewportWidth(el = document.documentElement) {
  const set = () => {
    const w = el.clientWidth;
    // every element inherits it, so an unchanged value is not written again
    if (el.style.getPropertyValue('--vp-w') !== w + 'px') el.style.setProperty('--vp-w', w + 'px');
  };
  set();
  // the guard is per element, not global: a sidebar shell calls this a second time
  // for its scrolling column, and a global latch would leave that column's --vp-w
  // correct at boot and frozen on every resize after it
  if (once(el === document.documentElement ? document.body : el, 'uiVpw')) {
    addEventListener('resize', set);
  }
}

/* An empty sentinel above each header toggles .is-stuck. Shipped in two places
   before this file existed, so a page pasting both blocks inserted two sentinels
   per header and toggled the class twice per scroll.

   A SENTINEL CAN BE OUT OF VIEW IN BOTH DIRECTIONS, so `!isIntersecting` alone read
   "the reader has not reached this section yet" as "this header is stuck". The
   stuck costume is a full-bleed page-toned band, so a page's one
   header painted that band at its natural position for the whole scroll and
   dropped it on arrival, the state backwards from top to bottom: measured, stuck
   with its top 14080px below the fold and unstuck with its top at 80. Which side
   the sentinel left on is the whole state, so the side is what the test reads.

   THE OBSERVER REPORTS ONLY A CHANGE, so a sentinel that one jump carries from
   below the fold to above the pin line reports nothing when both sides read as
   out of view. Both margins reach 1,000,000px down, rootMargin for the page and
   scrollMargin for a column that scrolls inside it, which leaves only a top edge
   to cross: the pin line, or the column's own top where that sits lower. A
   browser without scrollMargin still catches small steps in a column at the
   window's top. In any browser a padded column turns the class on one padding
   late, and small steps never turn it on in a column that starts below the
   window's top. */
export function initSticky() {
  const headers = [];
  document.querySelectorAll('.section-sticky').forEach(h => {
    if (!once(h, 'uiSticky')) return;
    const sentinel = document.createElement('div');
    h.parentNode.insertBefore(sentinel, h);
    headers.push({ h, sentinel });
  });
  /* every sentinel is in the tree before the first style read, so the pin
     offset reads of all headers share one flush instead of forcing one each */
  for (const { h, sentinel } of headers) {
    /* THE PIN OFFSET IS A BREAKPOINT, not a constant: the header pins under the
       navbar at 56px above 768 and under the mobile topbar at 52 below it, and
       both the rootMargin and the side test are built from it. Read once, a
       viewport crossing 768 left the class flipping 4px early, exactly the
       difference between the two bars. `initViewportWidth` in this same section
       already re-reads on resize for the same reason. */
    let io = null;
    const arm = () => {
      const top = parseInt(getComputedStyle(h).top) || 0;
      if (io) io.disconnect();
      io = new IntersectionObserver(
        ([e]) => h.classList.toggle('is-stuck',
          !e.isIntersecting && e.boundingClientRect.top < top + 1),
        { rootMargin: `-${top + 1}px 0px 1000000px 0px`, scrollMargin: '0px 0px 1000000px 0px', threshold: 1 }
      );
      io.observe(sentinel);
    };
    arm();
    addEventListener('resize', arm);
  }
}

/* Plays each target once, in batches of what arrives together: when it crosses
   the line 10% above the bottom edge, or when it is on screen and no scroller
   holding it can lift it any higher. Without the second clause a short element
   at a page's end, or one low on a page that cannot scroll, stays hidden for
   good: measured, a 40px chart as the sheet's last element sat at 859-899px of
   a 900px window at full scroll, under the 810px line. Returns the call that
   plays a batch from outside, for the reveal's net. */
function watchEntrance(targets, play) {
  const pending = new Set(targets);
  const onScreen = new Set();
  const settle = els => {
    const batch = els.filter(el => pending.delete(el));
    batch.forEach(el => {
      onScreen.delete(el);
      line.unobserve(el);
      seen.unobserve(el);
    });
    if (!pending.size) {
      removeEventListener('scroll', sweep, true);
      removeEventListener('resize', sweep);
    }
    if (batch.length) play(batch);
  };
  function sweep() { settle([...onScreen].filter(cannotRise)); }
  const line = new IntersectionObserver(
    entries => settle(entries.filter(e => e.isIntersecting).map(e => e.target)),
    { threshold: 0, rootMargin: '0px 0px -10% 0px' });
  const seen = new IntersectionObserver(entries => {
    entries.forEach(e => e.isIntersecting ? onScreen.add(e.target) : onScreen.delete(e.target));
    sweep();
  }, { threshold: 0 });
  addEventListener('scroll', sweep, { capture: true, passive: true });
  addEventListener('resize', sweep);
  targets.forEach(el => {
    line.observe(el);
    seen.observe(el);
  });
  return settle;
}

/* every scroller holding the element already sits at its end */
const cannotRise = el => {
  for (let n = el.parentElement; n && n !== document.body; n = n.parentElement) {
    const overflowY = getComputedStyle(n).overflowY;
    const scrolls = overflowY === 'auto' || overflowY === 'scroll';
    if (scrolls && n.scrollTop < n.scrollHeight - n.clientHeight - 1) return false;
  }
  const page = document.scrollingElement;
  return page.scrollTop >= page.scrollHeight - page.clientHeight - 1;
};

/* JS adds the hiding class at runtime, so no-JS keeps the content visible.
   Reduced motion skips the hide entirely rather than zeroing a duration. */
export function initReveal() {
  if (reducedMotion() || !('IntersectionObserver' in window)) return;

  const targets = [...document.querySelectorAll('[data-reveal]')].filter(el => once(el, 'uiReveal'));
  if (!targets.length) return;
  targets.forEach(el => el.classList.add('reveal'));   // hiding class added by JS, never authored

  /* The stagger belongs to what arrives TOGETHER, so it is applied at reveal time
     rather than at init. A document-order index makes a section that crosses the
     trigger on its own wait for a position the reader cannot see: measured on the
     sheet, section 5 first moved at 250ms and settled at 399, its neighbour 6
     moved at 60 and settled at 211, on no grouping reason. 40ms, capped at six. */
  const land = els => els.forEach((el, i) => {
    el.style.transitionDelay = Math.min(i, 5) * 40 + 'ms';
    el.classList.add('in');
  });
  const settle = watchEntrance(targets, land);

  /* The net covers an observer that never fired, so it reveals only what is ON
     SCREEN when it lands. Revealing every target instead settles the whole page
     before the reader reaches any of it: measured on the rendered sheet, 44 of
     46 sections were off screen at 1500ms, so no section could ever animate. */
  setTimeout(() => settle(targets.filter(el => {
    const r = el.getBoundingClientRect();
    return r.top < innerHeight && r.bottom > 0;
  })), 1500);
}

/* ============================= chart entrance ============================= */

/* JS adds the hiding class at runtime, so a page with no controller paints its
   marks instead of nothing. `.is-drawn` lands once, when the chart intersects
   the viewport, and the observer unobserves it: the entrance never replays on a
   second scroll past. */
/* A card whose whole surface is the control cannot be a `<button>`: its content
   is block-level, and a button may not hold a heading or a paragraph. So it is a
   div with `role="button"` and a tabindex, and a div gets no activation for
   free: Enter and Space are wired here, and Space's own default is refused
   because it scrolls the page. Reaching the card is the consumer's half of the
   contract (the two attributes); activating it is this system's. */
function initCardButtons() {
  document.querySelectorAll('.card-interactive[role="button"]').forEach(card => {
    if (!once(card, 'uiCardButton')) return;
    if (!card.hasAttribute('tabindex')) card.tabIndex = 0;
    card.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      card.click();
    });
  });
}

/* A legend built from buttons is a control: unwired, every key is inert text
   beside a swatch. The toggle names its slot with the same
   `chart-series-N` class the mark carries, so the pair cannot drift, and it
   finds its chart by walking up to the first ancestor holding one, which lets a
   legend sit either side of the figure with nothing to wire. */
function initLegend() {
  document.querySelectorAll('.legend-toggle').forEach(btn => {
    const slot = [...btn.classList].find(c => /^chart-series-\d+$/.test(c));
    if (!slot || !once(btn, 'uiLegend')) return;
    let chart = null;
    for (let p = btn.parentElement; p && !chart; p = p.parentElement) chart = p.querySelector('.chart');
    if (!chart) return;
    btn.addEventListener('click', () => {
      const on = btn.getAttribute('aria-pressed') !== 'false';
      btn.setAttribute('aria-pressed', String(!on));
      chart.querySelectorAll(`.chart-series.${slot}`).forEach(s => s.classList.toggle('is-off', on));
    });
  });
}

/* A line's area and its end point are the line's own geometry, so a page writes
   the polyline and this derives the other two: the flat tint down to the plot's
   floor, under the line, and the round mark on its last point, over it. Both are
   read off the `points` attribute rather than kept, so a page that redraws a line
   rewrites that one attribute and the pair follows; an emptied or removed line
   takes its pair with it, or a tint would outlive the line it stood under. A write through
   the `SVGPointList` API fires no mutation, measured in Chrome, so it redraws
   nothing. A sparkline takes the same pair. A `<path>` line has no point list to
   read, and gets neither. */
let lineMarks = null;
function drawLineMarks(line) {
  const n = line.points?.numberOfItems;
  const box = line.ownerSVGElement?.viewBox.baseVal;
  const parent = line.parentNode;
  if (!parent) return;
  if (!n || !box?.height) {
    parent.querySelectorAll(':scope > .chart-area, :scope > .chart-point.chart-end').forEach(m => m.remove());
    return;
  }
  const pts = Array.from({ length: n }, (_, i) => line.points.getItem(i));
  const floor = box.y + box.height;
  const first = pts[0];
  const last = pts[n - 1];
  const area = ownChild(parent, 'chart-area', { tag: 'polygon', svg: true, first: true });
  area.setAttribute('points',
    [...pts.map(p => `${p.x},${p.y}`), `${last.x},${floor}`, `${first.x},${floor}`].join(' '));
  const end = ownChild(parent, 'chart-point chart-end', { tag: 'line', svg: true });
  end.setAttribute('x1', last.x);
  end.setAttribute('y1', last.y);
  end.setAttribute('x2', last.x);
  end.setAttribute('y2', last.y);
}
function initLineMarks() {
  document.querySelectorAll('.chart-series > .chart-line, .stat-spark svg > polyline').forEach(line => {
    if (!once(line, 'uiLineMarks')) return;
    lineMarks ||= new MutationObserver(records => records.forEach(r => {
      if (r.type === 'attributes') return drawLineMarks(r.target);
      if (![...r.removedNodes].some(n => n.matches?.('.chart-line, polyline'))) return;
      if (r.target.querySelector(':scope > .chart-line, :scope > polyline')) return;
      r.target.querySelectorAll(':scope > .chart-area, :scope > .chart-point.chart-end').forEach(m => m.remove());
    }));
    drawLineMarks(line);
    lineMarks.observe(line, { attributes: true, attributeFilter: ['points'] });
    lineMarks.observe(line.parentNode, { childList: true });
  });
}

export function initChart() {
  initLegend();
  initLineMarks();
  const charts = [...document.querySelectorAll('.chart')].filter(el => once(el, 'uiChart'));
  if (!charts.length) return;

  // the hiding class lands in this same synchronous task, before the first paint
  charts.forEach(el => el.classList.add('will-draw'));

  if (!('IntersectionObserver' in window)) {
    charts.forEach(el => el.classList.add('is-drawn'));
    return;
  }
  watchEntrance(charts, els => els.forEach(el => el.classList.add('is-drawn')));
}

/* ========================== popovers and menus ========================== */

/* Any `.popover` opened by a button that names it with `aria-controls` AND
   `aria-haspopup`. Covers the table's filter menu and any popover a button names, and it is
   what `.popover` needed to stop being an entrance with no exit: the exit runs the
   `.closing` costume for the popover's own animation duration.

   THE GLOBAL HANDLERS TOUCH ONLY THE PAIRS THIS CONTROLLER WIRED. `.popover` is
   also the shell the palette and the select panel are built from, so a handler
   written against every `.popover` on the page reaches into components that own
   their own open state: it hid the palette's panel behind its own backdrop, and
   the next open showed an empty dialog that swallowed every click on the page. */
const popoverPairs = [];

export function initPopovers() {
  // a swap replaces the trigger, and every oob facet rider swaps one in: a pair
  // left in the registry would retain the detached subtree for the page's life
  for (let i = popoverPairs.length - 1; i >= 0; i -= 1) {
    if (!popoverPairs[i].btn.isConnected) popoverPairs.splice(i, 1);
  }
  const close = (menu, btn) => {
    if (menu.hidden || menu.classList.contains('closing')) return;
    // on a shared menu the button that closes it need not be the button holding it open
    document.querySelectorAll(`[aria-haspopup][aria-controls="${CSS.escape(menu.id)}"]`)
      .forEach(opener => opener.setAttribute('aria-expanded', 'false'));
    menu.querySelectorAll('.menu-item.focus').forEach(r => r.classList.remove('focus'));
    menu.uiPopoverExit = runExit(menu, null, () => animMs(menu));
    menu.uiPopoverExitBy = btn;
  };

  document.querySelectorAll('[aria-controls][aria-haspopup]').forEach(btn => {
    const menu = document.getElementById(btn.getAttribute('aria-controls'));
    if (!menu || !menu.classList.contains('popover') || !once(btn, 'uiPopover')) return;
    popoverPairs.push({ btn, menu, close });

    const show = () => {
      clearTimeout(menu.uiPopoverExit);
      dropExit(menu);
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      // tabs inside take their wiring and their first real geometry now: a page
      // fills a popover late, and one shut at load placed its pill on no box
      initTabs(menu);
    };

    // a checkbox row has to survive several picks, so an input inside the
    // item keeps the menu open; a button row is an action, and an action
    // row that opens a modal leaves a menu open behind the dialog, whose
    // Escape handler then eats the dialog's
    menu.addEventListener('click', e => {
      const item = e.target.closest?.('.menu-item');
      if (!item || (isControl(e.target) && !e.target.closest?.('button.menu-item'))) return;
      close(menu, btn);
      btn.focus({ preventScroll: true });
    });
    // a press mid-exit reopens what this button closed, as the keys and the select do;
    // on a shared menu the press outside one pair has already closed it for that pair,
    // and this press means shut, so the exit is this button's from here on
    btn.addEventListener('click', () => {
      const reopens = menu.classList.contains('closing') && menu.uiPopoverExitBy === btn;
      if (menu.hidden || reopens) { show(); return; }
      close(menu, btn);
      menu.uiPopoverExitBy = btn;
    });

    // the keyboard model and the row focus belong to the menu costume alone;
    // a bare popover keeps the base open / outside-click / Escape / exit
    if (!menu.classList.contains('popover-menu')) return;

    const rows = [...menu.querySelectorAll('.menu-item')];
    // the menu-button pattern: the button is the one Tab stop, rows are focusable
    // by script only, and a checkbox row's input is never a second target; the
    // box stays the state and the row's aria-checked mirrors it
    rows.forEach(row => {
      row.tabIndex = -1;
      const input = row.querySelector('input');
      if (input) {
        input.tabIndex = -1;
        // the menuitemcheckbox row is the one checkbox a screen reader hears;
        // the input stays the state and is never announced or Tab-stopped
        input.setAttribute('aria-hidden', 'true');
        const sync = () => row.setAttribute('aria-checked', String(input.checked));
        sync();
        input.addEventListener('change', sync);
      }
    });
    let focusIdx = 0;
    const isOpen = () => !menu.hidden && !menu.classList.contains('closing');
    const activeIndex = () => {
      const at = rows.findIndex(r => r.classList.contains('active'));
      return at >= 0 ? at : 0;
    };
    const focusRow = idx => {
      if (!rows.length) return;
      focusIdx = ((idx % rows.length) + rows.length) % rows.length;
      rows[focusIdx].focus();
    };
    // the .focus mark follows the real focus wherever it lands, and the row is
    // the only thing that ever holds focus: a pointer click focuses the checkbox
    // input, which is aria-hidden, so focus moves to its row instead
    menu.addEventListener('focusin', e => {
      const row = e.target.closest?.('.menu-item');
      if (!row) return;
      if (e.target.matches?.('input')) { row.focus(); return; }
      const pos = rows.indexOf(row);
      if (pos >= 0) {
        focusIdx = pos;
        rows.forEach(r => r.classList.toggle('focus', r === rows[pos]));
      }
    });
    // Enter/Space fire the row's own click, so a consumer's listener on it runs;
    // the menu's click listener above then closes it. A checkbox row toggles its
    // box and stays open.
    const activate = () => {
      const row = rows[focusIdx];
      if (!row) return;
      const input = row.querySelector('input');
      if (input) { input.click(); return; }
      row.click();
    };
    const open = (toLast = false) => {
      if (isOpen()) return;
      show();
      focusRow(toLast ? rows.length - 1 : activeIndex());
    };

    // focus is on the button: closed keys open, and a pointer-opened menu moves
    // focus into the rows on the first arrow
    btn.addEventListener('keydown', e => {
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); isOpen() ? focusRow(activeIndex()) : open(false); break;
        case 'ArrowUp':   e.preventDefault(); isOpen() ? focusRow(rows.length - 1) : open(true); break;
        case 'Home':      if (isOpen()) { e.preventDefault(); focusRow(0); } break;
        case 'End':       if (isOpen()) { e.preventDefault(); focusRow(rows.length - 1); } break;
        case 'Enter':
        case ' ':         e.preventDefault(); isOpen() ? close(menu, btn) : open(false); break;
        case 'Tab':       close(menu, btn); break;
      }
    });
    // focus is on a row: the arrows walk it, Enter/Space activate, Escape is the
    // global handler's, and Tab closes while the default moves focus on
    menu.addEventListener('keydown', e => {
      switch (e.key) {
        case 'ArrowDown': e.preventDefault(); focusRow(focusIdx + 1); break;
        case 'ArrowUp':   e.preventDefault(); focusRow(focusIdx - 1); break;
        case 'Home':      e.preventDefault(); focusRow(0); break;
        case 'End':       e.preventDefault(); focusRow(rows.length - 1); break;
        case 'Enter':
        case ' ':         e.preventDefault(); activate(); break;
        case 'Tab':       close(menu, btn); break;
      }
    });
  });
  if (!once(document.body, 'uiPopoverGlobal')) return;

  const openPairs = () => popoverPairs.filter(p => p.menu.isConnected && !p.menu.hidden);
  document.addEventListener('pointerdown', e => {
    openPairs().forEach(({ btn, menu }) => {
      if (menu.contains(e.target) || btn.contains(e.target)) return;
      close(menu, btn);
      // focus moves into the rows now, so an outside press must not leave it on
      // a row the exit is about to hide
      if (menu.contains(document.activeElement)) btn.focus({ preventScroll: true });
    });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const open = openPairs();
    if (!open.length) return;
    e.stopPropagation();          // a menu's Escape belongs to the menu, not to a dialog behind it
    open.forEach(({ btn, menu }) => { close(menu, btn); btn.focus({ preventScroll: true }); });
  });
}

/* ============================== tables ============================= */

/* The DOM half of sort, selection and paging. The data half belongs to the page,
   which renders rows and listens for these events:
     `table:sort`      {key, dir}   dir is 'asc' | 'desc' | 'none'
     `table:selection` {selected}   the data-name values currently checked
     `table:page`      {page}
   Every one of them bubbles from the `.table-wrap`. Nothing here needs to know
   what a row holds, which is why it can wire every table on every page. */
const ROW_BOX = 'input[type="checkbox"][data-name]';

/* A `<fieldset disabled>` around a table kills every row box from outside its
   wrap, and re-enabling it fires nothing inside, so the fieldsets a table sits in
   are watched too. ONE observer for every table, never one per table: a fieldset
   outlives the tables a page swaps inside it, and a per-table observer on it kept
   each replaced table, its rows and its closure alive, re-checked on every toggle
   (50 checks for 1 live table after 50 swaps, measured). The fieldset holds weak
   references only, so a replaced table is collectable and is pruned when it
   goes; a detached one is skipped, and one put back inside the same fieldset is
   synced again on the next toggle. A fieldset added around a table after it was
   wired is not watched. */
const fieldsetTables = new WeakMap();   // fieldset -> Set of WeakRef(wrap)
const tableSync = new WeakMap();        // wrap -> its select-all sync
let fieldsetWatch = null;
const watchFieldsets = wrap => {
  fieldsetWatch ??= new MutationObserver(records => {
    for (const f of new Set(records.map(r => r.target))) {
      for (const ref of fieldsetTables.get(f) ?? []) {
        const w = ref.deref();
        if (!w) fieldsetTables.get(f).delete(ref);
        else if (w.isConnected && f.contains(w)) tableSync.get(w)?.();
      }
    }
  });
  for (let f = wrap.parentElement?.closest('fieldset'); f; f = f.parentElement?.closest('fieldset')) {
    if (!fieldsetTables.has(f)) {
      fieldsetTables.set(f, new Set());
      fieldsetWatch.observe(f, { attributes: true, attributeFilter: ['disabled'] });
    }
    fieldsetTables.get(f).add(new WeakRef(wrap));
  }
};

export function initTables() {
  const ariaSort = { asc: 'ascending', desc: 'descending' };

  document.querySelectorAll('.table-wrap').forEach(wrap => {
    // outside the once() guard, so a table that re-renders its head is wrapped again.
    // A sortable cell's text lives in the button, not the cell, so both are offered.
    wrap.querySelectorAll('thead th, thead .th-sort').forEach(el => ownLabel(el, 'th-label'));
    if (!once(wrap, 'uiTable')) return;
    const state = { key: null, dir: 'none' };

    wrap.querySelectorAll('.th-sort').forEach(btn => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sort;
        const th = btn.closest('th');
        if (state.key === key) {
          state.dir = state.dir === 'none' ? 'asc' : state.dir === 'asc' ? 'desc' : 'none';
        } else { state.key = key; state.dir = 'asc'; }
        wrap.querySelectorAll('th[aria-sort]').forEach(h => {
          h.setAttribute('aria-sort', h === th && state.dir !== 'none' ? ariaSort[state.dir] : 'none');
        });
        wrap.dispatchEvent(new CustomEvent('table:sort', { bubbles: true, detail: { ...state } }));
      });
    });

    const selectAll = wrap.querySelector('input[type="checkbox"][data-select-all], thead input[type="checkbox"]');
    const boxes = () => [...wrap.querySelectorAll(`tbody ${ROW_BOX}`)];
    // a disabled row box keeps whatever state the page gave it: select-all drives
    // and counts the boxes that can act, so ticking every one of them reads
    // all-checked whatever a disabled box holds. `:disabled`, never the
    // property, so a box a `<fieldset disabled>` holds is as dead here as it is
    // to the stylesheet and to the row's own click.
    const live = () => boxes().filter(b => !b.matches(':disabled'));
    // a disabled-but-selected row is still selected
    const selected = () => boxes().filter(b => b.checked).map(b => b.dataset.name);
    // the select-all is this controller's once its box carries `data-select-all`
    // or the body has held a row box: a bare header box over rows the page
    // selects by itself (no `data-name`) is the page's, written and announced by
    // the page alone, and an empty body can only be read as empty by a table
    // that has said it runs on row boxes
    let owned = !!selectAll?.hasAttribute('data-select-all');
    const owns = () => (owned ||= boxes().length > 0);
    /* WITH NO ROW BOX THAT CAN ACT (an empty body included) SELECT-ALL IS DEAD,
       AND DEAD IS `aria-disabled`, NEVER `disabled`. A focused control that goes
       `disabled` drops focus to the body, and the next Tab starts the page over
       from its skip link: emptying the body from a shortcut, select-all still
       focused, did exactly that. `aria-disabled` keeps it in the tab order,
       announced as unavailable, wearing the disabled costume, and its click is
       refused below. `disabled` stays the page's own, so the two never overwrite
       each other: select-all is out of use when either holds. */
    let deadHere = false;
    const syncAll = () => {
      if (!selectAll || !owns()) return;
      const acting = live();
      const n = acting.filter(b => b.checked).length;
      selectAll.checked = acting.length > 0 && n === acting.length;
      selectAll.indeterminate = n > 0 && n < acting.length;
      const dead = acting.length === 0;
      if (dead && !deadHere) selectAll.setAttribute('aria-disabled', 'true');
      if (!dead && deadHere) selectAll.removeAttribute('aria-disabled');
      deadHere = dead;
    };
    const announce = () => wrap.dispatchEvent(new CustomEvent('table:selection',
      { bubbles: true, detail: { selected: selected() } }));

    // Space on a focused dead select-all is a click; refusing it leaves the box
    // unchanged and fires no `change`
    selectAll?.addEventListener('click', e => { if (deadHere) e.preventDefault(); });
    selectAll?.addEventListener('change', () => {
      if (!owns()) return;
      live().forEach(b => {
        b.checked = selectAll.checked;
        // the class toggles in place, so the selection tint transitions
        b.closest('tr')?.classList.toggle('row-selected', b.checked);
      });
      syncAll();
      announce();
    });
    wrap.addEventListener('change', e => {
      const b = e.target.closest?.(`tbody ${ROW_BOX}`);
      if (!b) return;
      b.closest('tr')?.classList.toggle('row-selected', b.checked);
      syncAll();
      announce();
    });
    // the row is the target, the same ruling the setting row runs on: a click
    // anywhere on a selectable row that missed a control drives its own box
    wrap.addEventListener('click', e => {
      if (isControl(e.target)) return;
      e.target.closest('tr')?.querySelector(ROW_BOX)?.click();
    });

    // a re-rendered body arrives with its own checked state, and a row box can be
    // disabled or enabled in place: re-derive rather than carry the last count.
    // This one dies with the wrap; the fieldsets around it share `watchFieldsets`.
    new MutationObserver(syncAll).observe(wrap,
      { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    tableSync.set(wrap, syncAll);
    watchFieldsets(wrap);
    syncAll();
  });

  /* A pager usually sits OUTSIDE the .table-wrap it drives, so an event dispatched
     from it bubbles past the wrap and never reaches a listener there. Name the
     table with `aria-controls` and the event lands on that table's wrap, next to
     `table:sort` and `table:selection`. With no `aria-controls` it fires on the
     pager itself, which is then where the page has to listen. */
  document.querySelectorAll('.pagination').forEach(pager => {
    if (!once(pager, 'uiPager')) return;
    pager.addEventListener('click', e => {
      const b = e.target.closest('button[data-page]');
      if (!b || b.disabled) return;
      const named = pager.getAttribute('aria-controls');
      const target = (named && document.getElementById(named)?.closest('.table-wrap'))
        || b.closest('.table-wrap') || pager;
      target.dispatchEvent(new CustomEvent('table:page',
        { bubbles: true, detail: { page: Number(b.dataset.page) } }));
    });
  });
}

/* ============================= code copy =========================== */

/* A page on plain http has no `navigator.clipboard`, and a write the browser refuses
   rejects, so both fall back to a hidden field the copy command reads. The field sits
   inside the block: a dialog's trap leaves every child of the body but its own inert,
   and an inert field takes no selection. A path that throws rather than rejecting or
   answering false is the same failure: the field still comes out and the
   failed state still shows. */
const clipboardWrite = text => {
  try {
    return navigator.clipboard?.writeText(text).then(() => true, () => false) ?? Promise.resolve(false);
  } catch {
    return Promise.resolve(false);
  }
};
const fieldCopy = (text, host) => {
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.tabIndex = -1;
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  host.append(field);
  const back = document.activeElement;
  field.focus({ preventScroll: true });
  field.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch { /* a document that refuses the command outright */ }
  field.remove();
  back?.focus?.({ preventScroll: true });
  return copied;
};

/* Copies the block's text and swaps to a check for a beat; a copy no path could make
   shows the failed glyph for the same beat, visible without the pointer, and both
   outcomes are announced. The glyphs are SVG, which has no `hidden` property, so the
   attribute is what moves. The beat ends on the label the button had before it. */
export function initCodeCopy() {
  document.querySelectorAll('.code-copy').forEach(btn => {
    const body = btn.closest('.code-body');
    const code = body?.querySelector('code');
    if (!code || !once(btn, 'uiCopy')) return;
    let timer = 0;
    let resting = null;
    const show = state => {
      btn.querySelector('.icon-copy')?.toggleAttribute('hidden', state !== 'rest');
      btn.querySelector('.icon-check')?.toggleAttribute('hidden', state !== 'copied');
      // a page may write its own failed glyph beside the other two; one is built when it has none
      let failed = btn.querySelector(':scope > .icon-failed');
      if (!failed && state === 'failed') {
        failed = btn.appendChild(document.createElementNS(SVG_NS, 'svg'));
        failed.classList.add('icon-failed');
        failed.setAttribute('aria-hidden', 'true');
        failed.appendChild(document.createElementNS(SVG_NS, 'use')).setAttribute('href', '#i-error');
      }
      failed?.toggleAttribute('hidden', state !== 'failed');
      btn.classList.toggle('is-failed', state === 'failed');
    };
    const status = () => {
      const have = body.querySelector(':scope > [data-copy-status]');
      if (have) return have;
      const region = ownChild(body, 'sr-only', { tag: 'span', reuse: false, ariaHidden: false });
      region.setAttribute('data-copy-status', '');
      region.setAttribute('role', 'status');
      return region;
    };
    btn.addEventListener('click', async () => {
      if (resting === null) resting = btn.getAttribute('aria-label') ?? '';
      const text = code.textContent;
      const copied = await clipboardWrite(text) || fieldCopy(text, body);
      const said = copied ? label(btn, 'copied', 'Copied') : label(btn, 'failed', "Couldn't copy");
      show(copied ? 'copied' : 'failed');
      btn.setAttribute('aria-label', said);
      const region = status();
      region.textContent = '';
      requestAnimationFrame(() => { region.textContent = said; });
      clearTimeout(timer);
      timer = setTimeout(() => {
        show('rest');
        btn.setAttribute('aria-label', resting || label(btn, 'copy', 'Copy code'));
        resting = null;
      }, 1200);
    });
  });
}

/* ======================= typed placeholder ======================= */

/* The third sanctioned ambient effect. An overlay sitting on the field types one
   real example, holds it, deletes it, and moves to the next. Ported from the
   contact form it was built for; the timings are that build's, unchanged.

   A field declares its own examples and nothing else:
     <input class="input" data-typed='["you@example.com", "discord: cool_person"]'>

   Three things the obvious version gets wrong:
   - It renders REAL example values, so it is content rather than decoration, and
     it takes a text colour that clears the text floor rather than a placeholder
     grey.
   - A value in the field hides the overlay, so the loop parks at the frame before
     the next example instead of running invisibly, and resumes on the next clear.
     Resuming moves forward, so the interrupted example does not replay.
   - Autofill never fires `input`, so a value already present at boot is checked. */
const TYPE_CHAR = 80, TYPE_ERASE = 50, TYPE_HOLD = 5000, TYPE_GAP = 400, TYPE_START = 600;

export function initTypedPlaceholder() {
  // ambient motion is off under reduced motion, and this one has no reduced form:
  // a typed line with the typing removed is just a placeholder the field already has
  if (reducedMotion()) return;

  document.querySelectorAll('input[data-typed], textarea[data-typed]').forEach(input => {
    if (!once(input, 'uiTyped')) return;
    let examples;
    try {
      examples = JSON.parse(input.dataset.typed);
    } catch {
      console.warn('data-typed is not JSON on', input);
      return;
    }
    if (!Array.isArray(examples) || !examples.length) return;

    const wrap = ownWrap(input, 'typed-wrap');
    // a marker this module owns, aria-hidden like the inks: the field's own
    // label names it, so the typed examples need no second voice
    const overlay = ownChild(wrap, 'typed-overlay');

    let idx = 0, timer = 0, paused = false, gated = false;

    // one span per character, so each one fades on its own clock
    const build = text => {
      overlay.textContent = '';
      const frag = document.createDocumentFragment();
      for (const ch of text) {
        const span = document.createElement('span');
        span.className = 'typed-char';
        span.textContent = ch;
        frag.appendChild(span);
      }
      overlay.appendChild(frag);
      return [...overlay.children];
    };

    const type = (spans, i, done) => {
      if (i >= spans.length) { timer = setTimeout(done, TYPE_HOLD); return; }
      spans[i].style.opacity = '1';
      timer = setTimeout(() => type(spans, i + 1, done), TYPE_CHAR);
    };
    const erase = (spans, i, done) => {
      if (i < 0) { done(); return; }
      spans[i].style.opacity = '0';
      timer = setTimeout(() => erase(spans, i - 1, done), TYPE_ERASE);
    };
    const cycle = () => {
      const spans = build(examples[idx]);
      new Promise(done => type(spans, 0, done))
        .then(() => new Promise(done => erase(spans, spans.length - 1, done)))
        .then(() => {
          idx = (idx + 1) % examples.length;
          timer = setTimeout(cycle, TYPE_GAP);
        });
    };

    const pause = () => {
      paused = true;
      clearTimeout(timer);
      overlay.textContent = '';
      idx = (idx + 1) % examples.length;   // resume moves forward, never replays
    };
    const resume = () => { paused = false; timer = setTimeout(cycle, TYPE_GAP); };

    input.addEventListener('input', () => {
      const filled = !!input.value;
      overlay.hidden = filled;
      if (filled && !paused) pause();
      else if (!filled && paused && !gated) resume();
    });

    /* The sheet hides this overlay under reduced motion, so a session that flips it
       on stops the typing with the mark: `pause` is the loop's own stop, and its
       advance keeps the interrupted example from replaying when the gate reopens.
       A page booted under reduced motion never wires a placeholder at all. */
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', e => {
      gated = e.matches;
      if (gated && !paused) pause();
      else if (!gated && paused && !input.value) resume();
    });

    if (input.value) { overlay.hidden = true; pause(); }
    else timer = setTimeout(cycle, TYPE_START);
  });
}

/* ============================ scroll fade =========================== */

/* The cue that a scroller has more. The scrollers carry it themselves, so no
   consumer opts in: this one selector names which of them, and the controller
   writes the cue class onto each. That set is the modal body, the pagination
   row and the two navs; `pre`, `.diff-well`, `.table-wrap`, `.chart-scroll` and
   `.log-view` are out: the drawn bar already marks their overflow, and this mask fades the
   box's own straight edge, so on a
   sticky-column table it dims the frozen column rather than what slides under
   it, and it cannot follow a corner radius. The axis is derived from what the
   element actually scrolls, never from a class the author wrote.
   A consumer scroller opts in with `data-scroll-fade`; `no-scroll-fade` on any
   scroller is the one opt-out. Floating panels never carry it: the select menu
   and the palette scroll bare. Off at rest, so a no-JS
   page paints no cue. The two has-more classes are the CSS's own gate. */
const SCROLL_FADE_SELECTOR = '.modal-body, .pagination-pages, .sidebar-nav, .navbar-nav, [data-scroll-fade]';

/* How far `scrollLeft` sits from the physical left. A flow starting on the right rests at
   0 on its right edge and runs negative: an RTL line, or vertical text stacking its
   lines right to left, whatever its `direction`. The page's own scroller takes the
   body's flow, inherited from the root or its own. */
const startsOnRight = ({ direction, writingMode }) =>
  (writingMode === 'horizontal-tb' ? direction === 'rtl' : writingMode.endsWith('-rl'));
const leftEdgeOffset = el => {
  const flow = getComputedStyle(el === document.scrollingElement ? document.body : el);
  return startsOnRight(flow) ? el.scrollWidth - el.clientWidth : 0;
};

/* One resize listener and one observer serve every scroller on the page. A
   consumer that swaps markup (an htmx partial on every tick) replaces a
   scroller each time, and a per-element listener plus observation would hold
   every replaced node in memory for the page's life. */
const fadeSyncs = new Map();
/* The content changes size inside a box that does not: a nav row grows, a
   transcript appends a turn. Each scroller's own children are observed too, so
   a child's resize re-reads the scroller around it, and the child list is
   watched so a child that arrives is observed and one that leaves is let go.
   A child's border box is what it adds to the scroll extent, padding included. */
const CHILD_BOX = { box: 'border-box' };
const fadeObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    fadeSyncs.get(target)?.();
    fadeSyncs.get(target.parentElement)?.();
  }
});
const fadeChildren = new MutationObserver(records => {
  for (const { target, addedNodes, removedNodes } of records) {
    for (const n of removedNodes) if (n.nodeType === 1 && !fadeSyncs.has(n)) fadeObserver.unobserve(n);
    for (const n of addedNodes) if (n.nodeType === 1) fadeObserver.observe(n, CHILD_BOX);
    fadeSyncs.get(target)?.();
  }
});
let fadeResizeBound = false;

export function initScrollFade() {
  document.querySelectorAll(SCROLL_FADE_SELECTOR).forEach(el => {
    if (el.classList.contains('no-scroll-fade') || !once(el, 'uiFade')) return;
    el.classList.add('scroll-fade');
    const sync = () => {
      const y = el.scrollHeight > el.clientHeight + 1;
      el.classList.toggle('scroll-fade-y', y);
      const view = y ? el.clientHeight : el.clientWidth;
      const full = y ? el.scrollHeight : el.scrollWidth;
      // the mask and the hairline paint physical edges
      const pos = y ? el.scrollTop : el.scrollLeft + leftEdgeOffset(el);
      el.classList.toggle('has-more-start', pos > 1);
      el.classList.toggle('has-more-end', pos + view < full - 1);
    };
    fadeSyncs.set(el, sync);
    el.addEventListener('scroll', sync, { passive: true });
    /* The box changes size with no scroll and no window resize: the rail collapse
       takes this nav's clientHeight 756 to 722, which left the cue saying nothing
       was below with 34px still there, until the next scroll. */
    fadeObserver.observe(el);
    for (const child of el.children) fadeObserver.observe(child, CHILD_BOX);
    fadeChildren.observe(el, { childList: true });
    sync();
  });
  if (!fadeResizeBound) {
    addEventListener('resize', () => {
      for (const [el, sync] of fadeSyncs) if (el.isConnected) sync();
    });
    /* A descendant's transform moves the content's edge with no box resizing
       and no scroll: the tab panel's 4px rise in a card's content box took its
       scrollHeight from 130 to 126 after the last sync, which left the end cue
       on a box with nothing below. The motion's own end is the event: it
       bubbles from the node that moved, so every fading scroller around it
       re-reads, and the capture phase gets it before any consumer stops it. */
    const settle = e => {
      for (let n = e.target; n; n = n.parentElement) fadeSyncs.get(n)?.();
    };
    for (const type of ['animationend', 'animationcancel', 'transitionend', 'transitioncancel'])
      document.addEventListener(type, settle, { capture: true, passive: true });
    fadeResizeBound = true;
  }
  for (const [el, sync] of fadeSyncs) {
    if (el.isConnected) continue;
    el.removeEventListener('scroll', sync);
    fadeObserver.unobserve(el);
    for (const child of el.children) fadeObserver.unobserve(child);
    fadeSyncs.delete(el);
  }
}

/* ============================ scrollbar =========================== */

/* The page draws its own, because `cursor: none` cannot reach a native
   scrollbar's shadow tree and the platform pointer paints over the ring for as
   long as one is dragged. `components.css` hides the native bars; this puts a
   real element back, so the ring paints over it like any other surface.

   ONE bar per axis for the whole page, moved onto whichever scroller is active,
   which is what an overlay scrollbar already is. Per-scroller bars would need a
   positioned wrapper around every scrolling component in the system.

   It appears on any pointer move inside a scroller and on a scroll, and retires
   `SCROLLBAR_IDLE` after both stop. Two things hold it past
   that: a drag, and the pointer resting on the thumb itself, or the bar would
   retire out from under a pointer on its way to grab it. */
const SCROLLBAR_IDLE = 900;
const SCROLLBAR_MIN = 28;    // a thumb shorter than this stops reading as a handle
const SCROLLBAR_GAP = 2;     // the scroller's own edge to the thumb's outer edge
const SCROLLBAR_LANE = 8;    // and on to its inner edge: the 6px thumb plus that gap.
                             // The lane is where the bar is placed, hit-tested and held
const SCROLLBAR_HOLD = 10;   // slop around a 6px thumb, so the hold is reachable
const SCROLLBAR_Z = 999;     // the bar's own slot in the stacking ladder
const SCROLLBAR_CHAIN = 1;   // px of gap a cover chain still composes through:
                             // sub-pixel rounding in a stuck header's rect, never
                             // a real strip of visible page

export function initScrollbars() {
  if (!once(document.documentElement, 'uiScrollbars')) return;
  const root = document.scrollingElement || document.documentElement;
  const bars = {
    y: ownChild(document.body, 'ui-scrollbar ui-scrollbar-y'),
    x: ownChild(document.body, 'ui-scrollbar ui-scrollbar-x'),
  };
  // the stylesheet hides the platform's bars only once these two exist
  document.documentElement.classList.add('has-drawn-scrollbars');

  const view = (el, axis) => axis === 'y'
    ? (el === root ? innerHeight : el.clientHeight)
    : (el === root ? innerWidth : el.clientWidth);
  const full = (el, axis) => axis === 'y' ? el.scrollHeight : el.scrollWidth;
  const at = (el, axis) => axis === 'y' ? el.scrollTop : el.scrollLeft + leftEdgeOffset(el);

  const scrolls = (el, axis) => {
    /* `no-scrollbar` opts a scroller out of the drawn bar: it keeps scrolling,
       and the bar keeps riding the page or column it belongs to. A surface
       that reads as fixed chrome carries it, so it never grows a bar of its
       own. */
    if (el.closest('.no-scrollbar')) return false;
    /* A fading scroller already says it holds more: the bar skips that element
       alone, so a scroller inside it keeps its own bar. */
    if (el.classList.contains('scroll-fade')) return false;
    if (full(el, axis) <= view(el, axis) + 1) return false;
    if (el === root) return true;
    const ov = getComputedStyle(el)[axis === 'y' ? 'overflowY' : 'overflowX'];
    return ov === 'auto' || ov === 'scroll';
  };
  /* The INNERMOST scroller ON THIS AXIS under a node, so a table inside a modal
     wins and a table that scrolls only x leaves the y bar with the page. Asking
     one question for both axes answered the wrong one: a wide table inside a
     tall page took BOTH bars, and the page's own y bar went with it. */
  const scrollerFrom = (node, axis) => {
    for (let el = node; el instanceof Element; el = el.parentElement) {
      if (scrolls(el, axis)) return el;
    }
    return root;
  };
  const boxOf = el => el === root
    ? { top: 0, left: 0, right: innerWidth, bottom: innerHeight }
    : el.getBoundingClientRect();

  /* A rounded panel takes its own corner out from under the thumb, so a track
     running the full length leaves the thumb's last pixels outside the paint.
     The corner is often not the scroller's own: a modal body scrolls inside the
     modal's radius and declares none itself, so the radius comes from every box
     that shares the edge the bar runs along. The thumb's outer edge sits
     SCROLLBAR_GAP in from that edge, and a corner of radius r is inset by more
     than the gap for the first r - sqrt(2*r*gap - gap^2) px along it: 11.28px on
     the 20px corner of --r-2 at a 2px gap. The track gives that up at each end.

     Read on every call: a box inside another scroller shares its edge only
     while that scroller stands where the two meet. */
  const inset = r => (r <= SCROLLBAR_GAP ? 0
    : r - Math.sqrt(2 * r * SCROLLBAR_GAP - SCROLLBAR_GAP * SCROLLBAR_GAP));
  const corner = (el, axis) => {
    const pads = [0, 0];
    if (el !== root) {
      const own = el.getBoundingClientRect();
      const px = v => (v.includes('px') ? parseFloat(v) || 0 : 0);
      const same = (a, b) => Math.abs(a - b) <= 1;
      for (let a = el; a instanceof Element; a = a.parentElement) {
        const r = a.getBoundingClientRect();
        const cs = getComputedStyle(a);
        if (axis === 'y' && same(r.right, own.right)) {
          if (same(r.top, own.top)) pads[0] = Math.max(pads[0], inset(px(cs.borderTopRightRadius)));
          if (same(r.bottom, own.bottom)) pads[1] = Math.max(pads[1], inset(px(cs.borderBottomRightRadius)));
        } else if (axis === 'x' && same(r.bottom, own.bottom)) {
          if (same(r.left, own.left)) pads[0] = Math.max(pads[0], inset(px(cs.borderBottomLeftRadius)));
          if (same(r.right, own.right)) pads[1] = Math.max(pads[1], inset(px(cs.borderBottomRightRadius)));
        }
      }
    }
    return pads;
  };

  /* The rectangle a scroller can show anything in: the window, cut by every
     ancestor that clips it. Both bars hang off the body, so nothing but this
     keeps the thumb of a box that is half scrolled away from painting past the
     edge its own content stops at. A fixed box is clipped by none of them, and
     an absolute one only from its containing block up. */
  const sightOf = el => {
    const seen = { top: 0, left: 0, right: innerWidth, bottom: innerHeight };
    if (el === root) return seen;
    let { position } = getComputedStyle(el);
    for (let a = el.parentElement; a && a !== document.body && position !== 'fixed'; a = a.parentElement) {
      const cs = getComputedStyle(a);
      if (position === 'absolute' && cs.position === 'static' && cs.transform === 'none') continue;
      position = cs.position;
      if (cs.display === 'inline' || cs.display === 'contents') continue;   // `overflow` clips nothing there
      const r = a.getBoundingClientRect();
      if (cs.overflowX !== 'visible') {
        seen.left = Math.max(seen.left, r.left + a.clientLeft);
        seen.right = Math.min(seen.right, r.left + a.clientLeft + a.clientWidth);
      }
      if (cs.overflowY !== 'visible') {
        seen.top = Math.max(seen.top, r.top + a.clientTop);
        seen.bottom = Math.min(seen.bottom, r.top + a.clientTop + a.clientHeight);
      }
    }
    return seen;
  };

  /* Chrome pinned over the scrollport hides the track under it, and a thumb
     drawn there marks a position nobody can scroll to. The covers are DERIVED
     rather than named: every visible fixed or sticky box
     is a candidate, and one counts against this bar only where it overlaps the
     bar's own lane, sits below the bar in the stacking ladder, and stays put
     through the whole of this scroll (`staysPut`, below).

     A cover counts only CONTIGUOUS with the run it joins: it may start no
     further than SCROLLBAR_CHAIN past the end already given up, which is what
     lets a toolbar pinned flush under a navbar extend the run the navbar
     started. A navbar floating clear of the viewport edge as a card counts
     for nothing, because the strip of page above it is fully visible and the
     thumb's origin must not move with the viewport width. The ambient
     layer drops out by taking no pointer, the scroller's own pinned ancestors
     by containment: the sidebar is fixed and spans its nav's whole
     scrollport. */
  /* The stylesheets name which selectors CAN pin, so the candidates come from one
     `querySelectorAll` rather than a computed read of every element: that read
     forces rendering inside any `content-visibility` subtree it crosses, and this
     system's collapsed rows all carry one. Selectors are proved usable once,
     because one bad one poisons the whole list. The list itself is static, since
     stylesheets do not change; the VERDICTS are not, so they are re-read every
     time. An earlier version cached them per interaction burst on the claim that
     an overlay can only mount between bursts. That claim was false: the move that
     carries a pointer to a control arms the timer, so the click that opens the
     overlay always lands inside a live burst, and the stale verdict shipped for up
     to a full idle period. Reading the verdicts costs 0.37ms on a full component
     page (16 selectors, 18 matches, 9 kept), which buys nothing worth being wrong
     for; the candidate query is the part worth caching, below.

     One cover this can never name: a pseudo-element. `collectPropSelectors` drops
     any selector holding `::`, so the navbar's fixed `body::before` dock strip is
     outside the derivation by construction. It is subsumed today, since the
     navbar band above it already covers that strip's whole height, and the next
     such cover may not be. */
  let pinned = null;
  const pinnedList = () => {
    if (pinned === null) pinned = collectPropSelectors(document.styleSheets, 'position', ['fixed', 'sticky'])
      .filter(sel => { try { bars.y.matches(sel); return true; } catch { return false; } })
      .join(', ');
    return pinned;
  };
  /* The CANDIDATES change only when the page's nodes or attributes do, so the query
     runs again only after such a mutation; the verdicts below are still re-read on
     every call. Run per frame, the query was the bar's largest cost: measured
     2026-11-01 on a full component page at a 6x CPU throttle, 945ms of 3s of pointer
     moves. A consumer selector can still match on a state that changes with no
     mutation (`:checked`, `:popover-open`, `:fullscreen`, `:focus-within`), so the
     events that flip those drop the cache and ask for a re-place while a bar
     shows. A script writing `.checked` fires no event, so a cover keyed on that
     alone waits for the next page change.

     This observer is also where every page mutation lands while a bar shows: a
     streamed log line, an opened row, a block grown by style, an overlay toggled
     by a class. The ambient layer's own churn is not page growth, so records under
     the ring, the bloom and the bars are filtered out before either use; a page
     record still drops the cache for everything but an inline style, which no
     pinned selector reads. */
  let candidates = null;
  const ambient = r => {
    const el = r.target instanceof Element ? r.target : r.target.parentElement;
    return el instanceof Element && el.closest('#cursor, #cursor-glow, .ui-scrollbar') !== null;
  };
  new MutationObserver(records => {
    const page = records.filter(r => !ambient(r));
    if (candidates && page.some(r => r.type === 'childList' || r.attributeName !== 'style')) candidates = null;
    if (page.length) grew();
  }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  for (const type of ['change', 'toggle', 'fullscreenchange', 'focusin', 'focusout']) {
    document.addEventListener(type, () => { candidates = null; grew(); }, { capture: true, passive: true });
  }
  const coverList = () => {
    const selectors = pinnedList();
    if (!selectors) return [];
    return (candidates ??= [...document.querySelectorAll(selectors)]).flatMap(c => {
      if (c.classList.contains('ui-scrollbar')) return [];
      const cs = getComputedStyle(c);
      if (cs.position !== 'fixed' && cs.position !== 'sticky') return [];
      if (cs.pointerEvents === 'none') return [];
      const z = parseInt(cs.zIndex, 10);       // `auto` is NaN, which counts as 0
      if (z >= SCROLLBAR_Z) return [];         // paints over the bar, so it hides the bar
      return [{ el: c, z: Number.isNaN(z) ? 0 : z }];
    });
  };

  /* The scroller's own paint slot. A z-index orders siblings inside ONE stacking
     context, so "is this candidate below the bar" answers the wrong question: it
     says whether a cover hides the BAR, never whether it hides the SCROLLER. The
     drawer's scrim sits at 299 and the drawer itself at 300, so the scrim was
     charged against the drawer's own nav, which paints above it, and that nav lost
     its bar entirely at exactly the moment it is on screen. */
  const floorOf = el => {
    for (let n = el; n instanceof Element; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.position === 'static') continue;
      const z = parseInt(cs.zIndex, 10);
      if (!Number.isNaN(z)) return z;
    }
    return 0;
  };

  /* A section heading sticks while its own section passes, and the next section
     pushes it away. A line that started under it would start later and earlier
     as the reader scrolls, and run the thumb backward through every push. So a
     sticky box that this scroller moves counts only where it holds its pin from
     one end of the scroll to the other. Under any other the thumb passes: its
     place stays on the line, and the part the heading covers is not painted.

     That is read off the boxes around it as they stand, because a stuck box's
     own rect no longer says where the flow would put it: at scroll 0 nothing
     before it in the flow may keep it off its pin, and at full scroll the block
     that contains it must still reach past it. A box pinned to the far edge is
     asked the same from the other end. */
  const SIDES = { y: ['top', 'bottom', 'left', 'right'], x: ['left', 'right', 'top', 'bottom'] };
  // a sticky box is contained by the table or the block around these, never by them
  const NO_BLOCK = /^(contents|table-(row|row-group|header-group|footer-group))$/;
  const staysPut = (c, el, axis, only) => {
    const own = getComputedStyle(c);
    if (own.position === 'fixed' || !el.contains(c)) return true;
    for (let n = c.parentElement; n !== el; n = n.parentElement) {
      const { position, overflow } = getComputedStyle(n);
      if (position === 'fixed') return true;
      // it pins to an inner scroller, which this one carries along
      if (n !== document.body && /auto|scroll|hidden/.test(overflow)) return false;
    }
    const [start, end, crossStart, crossEnd] = SIDES[axis];
    const contentOf = p => {
      const b = boxOf(p), cs = getComputedStyle(p);
      const edge = side => parseFloat(cs[`border-${side}-width`]) + parseFloat(cs[`padding-${side}`]);
      return { [start]: b[start] + edge(start), [end]: b[end] - edge(end) };
    };
    // a sticky box pins inside its scroller's own padding (measured in Chromium 159)
    const port = el === root ? boxOf(root) : contentOf(el);
    const scrolled = at(el, axis), rest = full(el, axis) - view(el, axis) - scrolled;
    const r = c.getBoundingClientRect();
    /* `lo` and `hi` measure away from the side it pins to, so both sides ask one
       question; `before` is how far the scroll is from the end that side holds */
    const holds = (side, far, before, after) => {
      const sign = side === start ? 1 : -1;
      const lo = b => sign * b[side], hi = b => sign * b[far];
      const pin = lo(port) + parseFloat(own[side]);
      if (Number.isNaN(pin)) return false;                      // `auto`: it does not pin to this side
      const next = side === start ? 'previousElementSibling' : 'nextElementSibling';
      const free = n => {
        const a = n.getBoundingClientRect();
        for (let s = n[next]; s; s = s[next]) {
          const b = s.getBoundingClientRect();
          if (!b.width && !b.height) continue;
          if (b[crossEnd] <= a[crossStart] + 1 || b[crossStart] >= a[crossEnd] - 1) continue;   // beside it
          if (hi(b) + before <= pin + 1) continue;
          const { position } = getComputedStyle(s);
          if (position === 'absolute' || position === 'fixed') continue;
          // a neighbour pinned to the same side does not move with the scroll; asked of
          // that side alone, or two boxes pinned to both would ask each other for good
          if (position === 'sticky' && hi(b) <= pin + 1 && staysPut(s, el, axis, side)) continue;
          return false;
        }
        return true;
      };
      let n = c;
      for (;; n = n.parentElement) {
        if (!free(n)) return false;
        if (!NO_BLOCK.test(getComputedStyle(n.parentElement).display)) break;
      }
      const block = n.parentElement;
      // directly in the scroller, it is contained by everything the scroller scrolls
      if (block === el && el !== root) return true;
      const b = contentOf(block);
      return lo(b) + before <= pin + 1 && hi(b) - after >= pin + r[end] - r[start] - 1;
    };
    return (only !== end && holds(start, end, scrolled, rest))
      || (only !== start && holds(end, start, rest, scrolled));
  };

  /* `pads` is what the track gives up at each end of the scroller's box, and
     `open` the stretch of the lane, from that box's start, that nothing pinned
     covers at this moment, a stuck heading included. Null where the lane is not
     in sight at all. */
  const trackOf = (el, axis) => {
    const box = boxOf(el);
    const sight = sightOf(el);
    const lane = axis === 'y' ? [box.right - SCROLLBAR_LANE, box.right - SCROLLBAR_GAP]
                              : [box.bottom - SCROLLBAR_LANE, box.bottom - SCROLLBAR_GAP];
    const [start, end, crossStart, crossEnd] = SIDES[axis];
    if (lane[0] < sight[crossStart] || lane[1] > sight[crossEnd]) return null;
    const spans = [];
    /* `checkVisibility` is guarded because this runs inside an rAF callback, and a
       TypeError there reaches the ring's `window.onerror` bail, which drops the
       hidden cursor for the life of the page: a missing method would cost the
       whole ambient layer, not the bar. Every other newer capability in this
       system is guarded the same way. `getClientRects().length` is the fallback,
       which answers the same question for a `display: none` subtree. The bare
       call answers for display only: a `visibility: hidden` backdrop still
       counts, and a cover whose box measures the viewport suppressed the bar
       over every scroller beneath it (measured 2026-10-31: a closed drawer's
       backdrop zeroed the room). `visibilityProperty` adds the visibility
       test; opacity is still never consulted, so a fading-in cover keeps its
       say. */
    const shown = c => {
      if (typeof c.checkVisibility !== 'function') return c.getClientRects().length > 0;
      try {
        return c.checkVisibility({ visibilityProperty: true });
      } catch (e) {
        return c.checkVisibility();
      }
    };
    const floor = floorOf(el);
    for (const { el: c, z } of coverList()) {
      if (c === el || c.contains(el) || z < floor || !shown(c)) continue;
      const r = c.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r[crossStart] >= lane[1] || r[crossEnd] <= lane[0]) continue;
      spans.push({ a: r[start], b: r[end], stays: staysPut(c, el, axis) });
    }
    // each pass admits the covers the previous one brought within reach
    const run = (spans, from, forward) => {
      for (let pass = 0; pass < spans.length; pass++) {
        let next = from;
        for (const { a, b } of spans) {
          if (forward) { if (a <= from + SCROLLBAR_CHAIN && b > next) next = b; }
          else if (b >= from - SCROLLBAR_CHAIN && a < next) next = a;
        }
        if (next === from) return from;
        from = next;
      }
      return from;
    };
    const [cornerA, cornerB] = corner(el, axis);
    const from = Math.max(box[start], sight[start]), to = Math.min(box[end], sight[end]);
    const staying = spans.filter(s => s.stays);
    return {
      pads: [Math.max(cornerA, run(staying, from, true) - box[start]),
             Math.max(cornerB, box[end] - run(staying, to, false))],
      open: [run(spans, from, true) - box[start], run(spans, to, false) - box[start]],
    };
  };

  /* THE THUMB'S PLACE IS A FUNCTION OF WHAT THE PAGE IS NOW: the scroll offset,
     the scroll range and the ends of the track. It goes from one end to the
     other in proportion to the scroll, and nothing is carried over from an
     earlier frame, so a swap, a resize or a drag that arrives at one state
     draws one thumb. The drag reads the same line backward.

     The length is the share of the content in view, taken of the TRACK. Taken of
     the scrollport it reached the track's whole length wherever pinned chrome
     hid more than there was to scroll: 22px of scroll under a 56px bar drew a
     thumb that never moved, and one pixel of drag ran the whole 22.

     Null where there is nothing to draw: no range, a lane out of sight, or
     pinned chrome over so much of the scrollport that the track has no room for
     a handle, which would be a mark and not a bar. */
  const thumbOf = (el, axis) => {
    if (!el.isConnected || !scrolls(el, axis)) return null;
    const [start, end] = SIDES[axis];
    const box = boxOf(el);
    const now = trackOf(el, axis);
    if (!now) return null;
    /* A DRAG HOLDS THE TRACK IT PRESSED. Chrome that docks once the page leaves
       scroll 0 moves the track's start, and no line is one to one with the hand
       through that jump: the thumb slipped 48px under a navbar docking mid-drag.
       So the ends stay as they were at the press while the drag's own scroll is
       what moves the page, and are read again when the window or another
       scroller moves. */
    const held = drag && drag.axis === axis && drag.el === el;
    const pads = held ? (drag.pads ??= now.pads) : now.pads;
    const track = box[end] - box[start] - pads[0] - pads[1];
    if (track < SCROLLBAR_MIN) return null;
    const v = view(el, axis), max = full(el, axis) - v;
    const len = Math.max(SCROLLBAR_MIN, track * v / full(el, axis));
    // an elastic overscroll reads past either end
    const share = Math.min(1, Math.max(0, at(el, axis) / max));
    const run = pads[0] + share * (track - len);
    const cut = [now.open[0] - run, run + len - now.open[1]].map(px => Math.min(len, Math.max(0, px)));
    return { box, len, max, run, cut, pads, travel: track - len };
  };

  /* ONE OWNER PER AXIS. A page scroll used to hand both bars to the document, so
     a wide table's x bar lost its scroller in the middle of a wheel: `place`
     returns before it repositions, and the bar then fades out over four frames
     wherever it last painted. Measured on a full component page, one 240px wheel
     with the pointer inside the table: the bar held top 545.1 while the table's
     bottom went 553.1 to 313.1, so it sat 240px low, outside the card, over the
     section under it. Per axis it keeps its owner and tracks the table instead. */
  const active = { x: root, y: root };
  let hideAt = 0;
  let retireTimer = 0;
  let drag = null;
  let frame = 0;
  let pointer = null;

  /* Growth under a showing bar has no event of the growth itself, so every
     source that reports it asks for one frame: a page mutation (the observer
     above), a decoded image, a font swap, an animation or transition that
     started or ended, and the state events that flip a cover with no mutation.
     A bar on its way out still shows until its fade ends. */
  const fading = new Set();
  const showing = () => Boolean(drag) || fading.size > 0
    || bars.y.classList.contains('is-on') || bars.x.classList.contains('is-on');
  const grew = () => { if (!showing()) return; sync(); };
  /* A connected image's `load` reaches document capture, never window's (measured
     2026-11-27 in Chromium 157), so the listener sits on the document. */
  document.addEventListener('load', grew, { capture: true, passive: true });
  document.fonts?.addEventListener('loadingdone', grew);
  for (const type of ['animationstart', 'animationend', 'animationcancel', 'transitionrun', 'transitionend', 'transitioncancel'])
    document.addEventListener(type, e => {
      const bar = Object.values(bars).find(b => b === e.target);
      if (bar && e.propertyName === 'opacity') {
        if (type === 'transitionrun' && !bar.classList.contains('is-on')) fading.add(bar);
        else fading.delete(bar);
      }
      stale = true;
      grew();
    }, { capture: true, passive: true });

  /* Every scheduled frame places both bars; one that changes neither the class
     nor a style value must touch no DOM. A classList write emits a class
     attribute mutation even where the token is already absent (measured in
     Chromium 2026-10-31), and the thumb's travel rides `transform` so the
     compositor can move it without invalidating style or layout: the cross-axis
     offset and the length are written only when they change. */
  const setOn = (bar, on) => {
    if (bar.classList.contains('is-on') !== on) bar.classList.toggle('is-on', on);
  };
  // the cache holds the string this controller last wrote, because the CSSOM rounds a
  // float on the way in and reading it back never matches the value just set
  const lastWritten = new WeakMap();
  const paint = (bar, prop, value) => {
    let c = lastWritten.get(bar);
    if (!c) lastWritten.set(bar, c = {});
    if (c[prop] === value) return;
    c[prop] = value;
    bar.style[prop] = value;
  };

  const place = axis => {
    const bar = bars[axis];
    const el = drag && drag.axis === axis ? drag.el : active[axis];
    const thumb = thumbOf(el, axis);
    /* With nowhere to stand it goes out at once: the sheet's fade would leave it
       lit, for as long as the fade runs, at a place the page no longer has. */
    paint(bar, 'visibility', thumb ? '' : 'hidden');
    if (!thumb) { setOn(bar, false); return; }
    const { box, len, run, cut } = thumb;
    // the bar's slot is over all pinned chrome, so what passes under it is cut off
    paint(bar, 'clipPath', !cut[0] && !cut[1] ? ''
      : axis === 'y' ? `inset(${cut[0]}px 0 ${cut[1]}px)` : `inset(0 ${cut[1]}px 0 ${cut[0]}px)`);
    if (axis === 'y') {
      paint(bar, 'top', `${box.top}px`);
      paint(bar, 'left', `${box.right - SCROLLBAR_LANE}px`);
      paint(bar, 'height', `${len}px`);
      paint(bar, 'transform', `translateY(${run}px)`);
    } else {
      paint(bar, 'top', `${box.bottom - SCROLLBAR_LANE}px`);
      paint(bar, 'left', `${box.left}px`);
      paint(bar, 'width', `${len}px`);
      paint(bar, 'transform', `translateX(${run}px)`);
    }
    // the thumb's own box, padded: a bar that retired under a pointer reaching
    // for it would take the grab with it
    const near = pointer && (axis === 'y'
      ? pointer.x >= box.right - SCROLLBAR_LANE - SCROLLBAR_HOLD && pointer.x <= box.right - SCROLLBAR_GAP + SCROLLBAR_HOLD
        && pointer.y >= box.top + run - SCROLLBAR_HOLD && pointer.y <= box.top + run + len + SCROLLBAR_HOLD
      : pointer.y >= box.bottom - SCROLLBAR_LANE - SCROLLBAR_HOLD && pointer.y <= box.bottom - SCROLLBAR_GAP + SCROLLBAR_HOLD
        && pointer.x >= box.left + run - SCROLLBAR_HOLD && pointer.x <= box.left + run + len + SCROLLBAR_HOLD);
    const on = drag ? drag.axis === axis : Boolean(near) || performance.now() < hideAt;
    const wasOn = bar.classList.contains('is-on');
    setOn(bar, on);
    /* THE MOVE THAT ARMS A RETIRED BAR is hit-tested while the bar still
       computes `pointer-events: none`, so `e.target` named the page and the
       ring derived nothing it can hover; a press with no further move then
       read no hover and painted neither the pressed costume nor the release
       pulse. The bar is what a real move would hit now that it takes a
       pointer, so the pointermove path is re-run with the BAR as the target.
       The bubbled event reaches five handlers, all traced: this controller's
       own move handler, which leaves `active` alone for a bar target; the
       bar's drag handler, inert without a held drag; the sky's pointer
       handler, which re-sets the clouds' spring targets from the point the
       last real move already set; and cursor.js's ring handler and its late
       look for its sheet, of which only the ring's state moves, to `hover`.
       Dispatching on window instead would re-derive the scroller off
       `document` and hand the bar to the page. */
    if (on && !wasOn && !drag && pointer
        && document.elementFromPoint(pointer.x, pointer.y) === bar) {
      bar.dispatchEvent(new PointerEvent('pointermove',
        { pointerType: 'mouse', clientX: pointer.x, clientY: pointer.y, bubbles: true }));
    }
  };

  /* A running animation that moves a box is the one growth source with no event
     of the growth itself: a CSS height animation runs with no mutation and no
     input. Paint-only animations cannot move the thumb, except a transform that
     moves a box past its scroller's overflow: that does grow the scroll area
     (measured: a child's translateY(300px) grew a scroller 200 -> 400px), and
     the thumb follows at the animation's end event, not through it. That follow
     is the accepted residual; counting transforms would hold the loop through
     every infinite transform animation on a page. The sheets keep several
     running for the life of the page (measured on a full component page:
     29 animations at rest, 4 running, all transform-only), so the test is per
     animation, never a bare count. The keyframe read is bounded per animation
     kind: a transition names its property, a CSS animation's property set
     belongs to its name, and only a WAAPI animation keeps a per-object read;
     new transitions make new objects per run, so a per-event scan read their
     keyframes for every one (measured: 300-476 ms of native `getKeyframes` at
     6x across one workstation scroll phase). An unknown property and a throwing
     keyframe read count as moving; an effect-less or non-running animation
     cannot move a box and reads false. A target cut off from the active
     scroller by fixed chrome never changes its scroll area and is not counted
     (measured in Chromium 157: a fixed block grown 2000 -> 3000 px leaves
     documentElement.scrollHeight at 1000, a sticky one grows it to 3000); a
     sidebar's nav-dot height transition would otherwise hold
     the loop through every section-crossing scroll. A target under neither active
     scroller is still counted. */
  const PAINT = new Set(['transform', 'translate', 'scale', 'rotate', 'opacity', 'filter',
    'backdropFilter', 'clipPath', 'boxShadow', 'textShadow', 'stroke', 'fill',
    'strokeDashoffset', 'strokeDasharray', 'visibility']);
  // every colour paints, and a transition names the longhand (`border-top-color`)
  const COLOUR = /(^|-)color$|Color$/;
  const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const propMoves = p => p !== 'offset' && p !== 'easing' && p !== 'composite'
    && p !== 'computedOffset' && !COLOUR.test(p) && !PAINT.has(p) && !PAINT.has(camel(p));
  const keys = a => { try { return a.effect.getKeyframes().flatMap(k => Object.keys(k)); } catch (e) { return null; } };
  const anyMove = a => { const k = keys(a); return k === null ? true : k.some(propMoves); };
  const named = new Map(), trs = new Map(), moves = new WeakMap();
  const movesBox = a => {
    if (!a.effect || a.playState !== 'running') return false;
    let hit;
    if (a.transitionProperty) {
      hit = trs.get(a.transitionProperty);
      if (hit === undefined) trs.set(a.transitionProperty, hit = propMoves(a.transitionProperty));
    } else if (a.animationName) {
      hit = named.get(a.animationName);
      if (hit === undefined) named.set(a.animationName, hit = anyMove(a));
    } else {
      hit = moves.get(a);
      if (hit === undefined) moves.set(a, hit = anyMove(a));
    }
    return hit && matters(a);
  };
  const matters = a => {
    const t = a.effect && a.effect.target;
    if (!(t instanceof Element)) return true;
    let fixed = false;
    for (let n = t; n instanceof Element; n = n.parentElement) {
      if (n === active.x || n === active.y) return !fixed;
      if (getComputedStyle(n).position === 'fixed') fixed = true;
    }
    return true;
  };
  /* Whether a box-moving animation is running. A show and every animation or
     transition event mark the answer stale, and the frame that needs it reads it
     again, once however many events came before it: every read lists all of the
     page's animations, so a read per event cost their product
     (measured 2026-12-23 on a full component page: one theme switch held the
     main thread for 4.3 s). */
  let live = false;
  let stale = true;
  const moving = () => {
    if (stale) { stale = false; live = document.getAnimations().some(movesBox); }
    return live;
  };

  /* One coalesced frame per event batch, and every scheduled frame places both
     bars. The loop keeps running only while a drag holds the thumb or a
     box-moving animation runs before the deadline; the idle tail costs no
     frames, and the deadline timeout asks for the one frame that flips the bar
     off. A bar held on because the pointer rests on the thumb needs no frames,
     and `place` has already run for that state; the next pointermove is what
     changes it. An rAF that never stops is ambient motion with a battery cost,
     which this system bans everywhere else. */
  const tick = () => {
    frame = 0;
    place('y');
    place('x');
    if (drag || (performance.now() < hideAt && moving())) sync();
  };
  const sync = () => { frame ||= requestAnimationFrame(tick); };
  /* The deadline asks for one flip frame instead of running every frame: the
     bar flips at the deadline, at most a frame or two off the old loop's
     crossing frame. */
  const retire = () => {
    retireTimer = 0;
    const left = hideAt - performance.now();
    if (left > 0) { retireTimer = setTimeout(retire, Math.ceil(left)); return; }
    sync();
  };
  // every route that shows the bar restarts its retirement from now
  const arm = () => {
    hideAt = performance.now() + SCROLLBAR_IDLE;
    clearTimeout(retireTimer);
    retireTimer = setTimeout(retire, SCROLLBAR_IDLE);
    if (!showing()) stale = true;
    sync();
  };

  addEventListener('scroll', e => {
    const el = e.target === document || e.target === root ? root : e.target;
    if (!(el instanceof Element) && el !== root) return;
    if (drag && el !== drag.el) drag.pads = null;
    // a bare or fading scroller never claims the bar, nor arms it for the page behind it
    if (el.closest('.no-scrollbar') || el.classList.contains('scroll-fade')) return;
    // the event names the element that scrolled and never the axis, so it takes
    // the axes it can actually drive and leaves the other bar with its owner
    if (!drag) for (const axis of ['x', 'y']) if (scrolls(el, axis)) active[axis] = el;
    arm();
  }, { capture: true, passive: true });

  addEventListener('pointermove', e => {
    pointer = { x: e.clientX, y: e.clientY };
    /* THE BAR IS ITS OWN POINTER TARGET while it is on, so a move onto the thumb
       makes `e.target` the bar and `scrollerFrom` walks bar -> body -> the root,
       which scrolls. Measured on a full component page: the sidebar nav's thumb sat
       at left 243 and jumped to 1432 on the first move that reached it, and the
       press that then landed dragged the page. No inner scroller's bar could be
       grabbed, and the native one is already hidden. A move ON the bar says
       nothing about which scroller is under the pointer: the bar belongs to
       `active` by construction, so leave it alone. */
    const onBar = e.target instanceof Element && e.target.classList.contains('ui-scrollbar');
    if (!drag && !onBar) {
      active.x = scrollerFrom(e.target, 'x');
      active.y = scrollerFrom(e.target, 'y');
    }
    // the move is what arms the timer: a resting pointer retires the bar
    arm();
  }, { passive: true });

  /* `pointer` was write-only, and the Y bar's hold band runs to `innerWidth + 8`,
     so a pointer leaving the window to the right exits THROUGH it and its last
     move is inside it: the bar then stayed lit for the life of the page. Measured
     parked at x 1439, still on after 3s. The ring's own host does the same thing
     for the same reason. */
  document.documentElement.addEventListener('pointerleave', () => { pointer = null; sync(); });

  addEventListener('resize', () => { if (drag) drag.pads = null; sync(); });

  for (const axis of ['y', 'x']) {
    const along = e => (axis === 'y' ? e.clientY : e.clientX);
    bars[axis].addEventListener('pointerdown', e => {
      const el = active[axis];
      if (!scrolls(el, axis)) return;
      // the page bar under a locked page is the one scroller the dialog forbids: a
      // drag scrolls it from script, which `overflow: hidden` does not stop
      if (el === root && pageLock.size) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;   // middle and right are not a drag
      if (drag) return;                 // one bar at a time: a second press would
      e.preventDefault();               // orphan the first bar's capture and is-drag
      const thumb = thumbOf(el, axis);
      if (!thumb) return;
      bars[axis].setPointerCapture(e.pointerId);
      bars[axis].classList.add('is-drag');
      drag = {
        axis, el,
        pads: thumb.pads,   // held for the drag, see `thumbOf`
        // the point of the thumb under the pointer, from the thumb's start
        grab: along(e) - thumb.box[SIDES[axis][0]] - thumb.run,
      };
      sync();
    });
    bars[axis].addEventListener('pointermove', e => {
      if (!drag || drag.axis !== axis) return;
      /* The thumb goes where its grabbed point is under the pointer, and the page
         to the offset that puts it there: the thumb's own line, read backward, on
         the page as it is now, so content that arrives under a held thumb keeps
         the two together. `instant`, because a page that scrolls smoothly would
         have the thumb trail the hand by the length of its easing. */
      const thumb = thumbOf(drag.el, axis);
      if (thumb && thumb.travel > 0) {
        const run = along(e) - thumb.box[SIDES[axis][0]] - drag.grab;
        const to = (run - thumb.pads[0]) / thumb.travel * thumb.max;
        drag.el.scrollTo(axis === 'y' ? { top: to, behavior: 'instant' }
          : { left: to - leftEdgeOffset(drag.el), behavior: 'instant' });
      }
      arm();
    });
    const end = () => {
      if (!drag || drag.axis !== axis) return;
      drag = null;
      bars[axis].classList.remove('is-drag');
      arm();
    };
    bars[axis].addEventListener('pointerup', end);
    bars[axis].addEventListener('pointercancel', end);
  }

  /* The bars are hidden at rest and only show on an arm (scroll, pointer move,
     drag), which requests a frame itself; measuring a thumb nobody can see at
     boot spent a frame and the selector sweep on nothing. */
}

/* ============================= dropzone =========================== */

/* The native input stays the accessible control and the label keeps opening the
   picker, but the input no longer covers the zone: a stretched one paints the
   platform pointer straight through the ring's `cursor: none`, because its UA
   shadow tree is out of the page's reach. The zone takes the drop instead and
   hands the files over. Drag counting is by depth, since a dragleave fires for
   every child the pointer crosses.

   The rows follow ONE render on the input's `change`, which the picker and the
   zone's drop both reach. The picked set lives here as well as in the input,
   because a picker REPLACES `input.files` and a second choice has to keep the
   files already shown: every change merges the input's files into the set and
   writes the set back through a `DataTransfer`, so the control and the rows
   cannot disagree. The set is keyed by file NAME: a second file under a name
   already shown takes its place, so one row never carries two remove controls
   with one accessible name between them. A single-file input holds one file and
   its picker offers one, so a choice replaces the set there. The zone owns every
   row's remove through one delegated listener, since a page writes rows of the
   same shape and can render one after this controller ran. */

/* The sheet's own size style, so every row reads alike: a lowercase unit after
   one space, and a whole number, which rounding can carry into the next unit. */
const fileSize = bytes => {
  const units = ['b', 'kb', 'mb', 'gb'];
  let n = bytes, u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u += 1; }
  let shown = Math.round(n);
  if (shown === 1024 && u < units.length - 1) { shown = 1; u += 1; }
  return `${shown} ${units[u]}`;
};

/* A picked file's row, built to the sheet's `what arrived` markup. The file's
   name goes in as text, never as markup. Its remove is the zone's delegated
   listener's, so a built row and a page's own row share one path. */
const fileRow = (file, zone) => {
  const row = document.createElement('li');
  row.className = 'dropzone-file is-done';
  const icon = document.createElement('span');
  icon.className = 'dropzone-file-icon';
  icon.innerHTML = '<svg aria-hidden="true"><use href="#i-success"/></svg>';
  const body = document.createElement('div');
  body.className = 'dropzone-file-body';
  const name = document.createElement('div');
  name.className = 'dropzone-file-name truncate';
  name.textContent = file.name;
  const meta = document.createElement('div');
  meta.className = 'dropzone-file-meta';
  meta.textContent = fileSize(file.size);
  body.append(name, meta);
  const remove = document.createElement('button');
  remove.className = 'close';
  remove.type = 'button';
  remove.setAttribute('aria-label', label(zone, 'remove', 'Remove {name}', { name: file.name }));
  remove.innerHTML = '<svg aria-hidden="true"><use href="#i-x"/></svg>';
  row.append(icon, body, remove);
  return row;
};

export function initDropzone() {
  document.querySelectorAll('.dropzone').forEach(zone => {
    const input = zone.querySelector('.dropzone-input');
    if (!input || !once(zone, 'uiDropzone')) return;
    let depth = 0;
    const clear = () => { depth = 0; zone.classList.remove('is-over'); };

    const lede = zone.querySelector('.dropzone-lede');
    const rest = lede ? [...lede.childNodes].map(node => node.cloneNode(true)) : [];
    let picked = [];              // the input's own set, in the order rendered
    const rows = new Map();       // a file's name to its row and the file it shows

    const write = files => {
      const dt = new DataTransfer();
      files.forEach(f => dt.items.add(f));
      input.files = dt.files;
    };

    /* A row is kept by the name it shows, so a file already on screen holds its
       node through a change and only a new file plays the row's entrance. A file
       replaced under its own name is rebuilt, since its size is read at build. */
    const render = () => {
      let list = zone.querySelector('.dropzone-list');
      if (!list) {
        list = document.createElement('ul');
        list.className = 'dropzone-list';
        zone.append(list);
      }
      const names = new Set(picked.map(f => f.name));
      for (const [name, entry] of rows) {
        if (!names.has(name)) { entry.el.remove(); rows.delete(name); }
      }
      let prev = null;
      for (const file of picked) {
        let entry = rows.get(file.name);
        if (entry && entry.file !== file) { entry.el.remove(); entry = null; }
        if (!entry) {
          entry = { el: fileRow(file, zone), file };
          rows.set(file.name, entry);
        }
        const at = prev ? prev.nextSibling : list.firstChild;
        if (at !== entry.el) list.insertBefore(entry.el, at);
        prev = entry.el;
      }
      if (lede && !picked.length) lede.replaceChildren(...rest.map(node => node.cloneNode(true)));
      else if (lede) {
        const count = { count: picked.length };
        const action = Object.assign(document.createElement('span'), {
          className: 'dropzone-browse',
          textContent: input.multiple ? label(zone, 'add-more', 'add more') : label(zone, 'replace', 'replace'),
        });
        lede.replaceChildren(picked.length === 1
          ? label(zone, 'picked-one', '{count} file selected', count)
          : label(zone, 'picked', '{count} files selected', count), ' · ', action);
      }
    };

    /* Removing the focused row destroys it, so focus moves to the row that took
       its place, the last row when it was the last, and the input when none is
       left: the keyboard never lands on the document body. */
    const removeFile = file => {
      const at = picked.findIndex(f => f.name === file.name);
      if (at < 0) return;
      picked.splice(at, 1);
      write(picked);
      input.dispatchEvent(new Event('change', { bubbles: true }));
      const next = picked[at] ?? picked[picked.length - 1];
      const entry = next ? rows.get(next.name) : null;
      (entry ? entry.el.querySelector('.close') : input).focus({ preventScroll: true });
    };

    /* A single-file control holds one file, so a new choice replaces the set and
       a drop keeps only its first file: the count never outgrows what the picker
       itself could have offered. `multiple` is read here rather than at init,
       since a page can toggle it between choices. */
    const change = () => {
      if (input.disabled) return;
      const chosen = input.multiple ? [...picked, ...input.files] : [...input.files].slice(0, 1);
      const merged = [];
      const at = new Map();          // a name to its place in the merged set
      for (const f of chosen) {
        const i = at.get(f.name);
        if (i === undefined) { at.set(f.name, merged.length); merged.push(f); }
        else merged[i] = f;          // a file re-chosen under its name takes its place
      }
      picked = merged;
      const same = input.files.length === merged.length
        && merged.every((f, i) => input.files[i].name === f.name);
      if (!same) write(merged);
      render();
    };
    input.addEventListener('change', change);

    /* A form reset clears the input with no `change`, so rows left alone would
       outlive the files they show. It fires BEFORE the browser restores the
       fields, and a page's own reset listener can cancel it, so this defers one
       task and rebuilds from the control: a cancelled reset leaves its files,
       and the rows stay with them. */
    input.form?.addEventListener('reset', () => setTimeout(() => {
      picked = [...input.files];
      render();
    }, 0));

    /* One listener owns every row's `×` in the zone, the rows this builds and a
       row a page writes (its own error or upload row), since a page renders
       those after this ran. A row whose file is in the set takes the remove
       path; a row holding no picked file is the page's alone, so it leaves the
       DOM and fires no `change`, the file never having been in the control. A
       page's own listener on that `×` runs first, being nearer the target, and
       this never stops it. */
    const removeRow = row => {
      const name = row.querySelector('.dropzone-file-name')?.textContent.trim();
      const file = picked.find(f => f.name === name);
      if (!file) {
        const closes = [...zone.querySelectorAll('.dropzone-file .close')];
        const at = closes.indexOf(row.querySelector('.close'));
        row.remove();
        const remaining = [...zone.querySelectorAll('.dropzone-file .close')];
        (remaining[at] ?? remaining[at - 1] ?? input).focus({ preventScroll: true });
        return;
      }
      const own = rows.get(file.name)?.el === row;
      removeFile(file);
      if (!own) row.remove();
    };
    zone.addEventListener('click', e => {
      const row = e.target instanceof Element
        ? e.target.closest('.close')?.closest('.dropzone-file')
        : null;
      if (row) removeRow(row);
    });

    /* a disabled input takes no files from the keyboard, so the zone must not
       take them from the pointer either: refusing the dragenter and dragover
       defaults also keeps the browser from marking the dead zone a target */
    zone.addEventListener('dragenter', e => {
      if (input.disabled) return;
      e.preventDefault();
      if (++depth === 1) zone.classList.add('is-over');
    });
    zone.addEventListener('dragover', e => {
      if (input.disabled) return;
      e.preventDefault();
    });
    zone.addEventListener('dragleave', () => { if (--depth <= 0) clear(); });
    zone.addEventListener('drop', e => {
      if (input.disabled) { clear(); return; }   // a drag that began live can end disabled
      e.preventDefault();
      clear();
      if (!e.dataTransfer?.files.length) return;
      input.files = e.dataTransfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });
}

/* ============================== stepper =========================== */

/* Both bounds are read off the value, so an authored `disabled` is overwritten on
   the first sync: the state belongs to the component. A NaN loses both comparisons,
   which is what carries an empty field and an undeclared bound: neither can be at a
   floor or a ceiling, so neither button goes dead. */
const syncParts = ({ input, minus, plus }) => {
  const n = input.valueAsNumber;
  minus.disabled = n <= parseFloat(input.min);
  plus.disabled = n >= parseFloat(input.max);
};

/* The parts each wired wrap's listeners actually hold, so the reset writes bounds
   onto the same buttons a press does: a fresh lookup diverges the moment a wrap
   grows a third `.input-step`, and the button the user clicks then stays live at
   its own ceiling while an inert one goes dead. Weak, so a wrap a page drops is
   collectable rather than held by this file, which is what the per-form listener
   this replaced got wrong. Membership is also the only honest answer to "did THIS
   controller wire it": `once`'s mark is an attribute, and an attribute survives the
   clone that a repeated form row is built from, listeners and all left behind. */
const wiredSteppers = new WeakMap();

/* The number stepper's two routes into one value: the buttons and the keyboard.
   `stepUp` and `stepDown` ARE the bounded move, so nothing here restates the grid
   snap, the clamp or the number formatting. They throw where the field declares no
   allowed value step, and a throw inside a listener reaches the cursor's `error`
   handler and takes the page's ring down with it, so a field that cannot step is
   left unwired rather than caught on every press. */
const STEPPER = '[data-stepper]';

export function initStepper() {
  /* A form reset restores its fields with no event on any of them, so the bounds
     would stay where the old values left them and a `+` could sit dead over a
     mid-range number for the life of the page. `reset` bubbles, and the restore
     lands after it, on the NEXT TASK rather than on a microtask: measured on one
     instrumented handler, a trusted press reads the old value at the first and
     second microtask tick and the restored one at a timeout and a frame, while a
     scripted `.click()` reads it restored at the first tick. So the activation a
     person performs is exactly the one a microtask is too early for, and a probe
     that drives the button from inside the page cannot see it.

     ONE page-level listener, never one per stepper on its own form. A listener on a
     node outside the once() mark outlives the markup it was wired for: measured, a
     wrap replaced inside a persisting form left the detached generation still being
     synced. A reset is rare and user-driven, so the sweep asks no question about
     which form owns which field, which is also what carries a field associated by
     `form=""` from outside the form's own subtree. What it does ask is whether this
     controller wired the wrap, so a stepper it refused cannot take a bound costume
     from a reset elsewhere on the page and still answer no press. */
  if (once(document.body, 'uiStepperReset')) {
    document.addEventListener('reset', () => setTimeout(() =>
      document.querySelectorAll(STEPPER).forEach(wrap => {
        const parts = wiredSteppers.get(wrap);
        if (parts) syncParts(parts);
      }), 0));
  }

  // the field and its two controls, from the wrap alone: a `.input-step` before the
  // field decrements and one after it increments
  document.querySelectorAll(STEPPER).forEach(wrap => {
    const kids = [...wrap.children];
    const input = kids.find(el => el.matches('input[type="number"]'));
    if (!input) return;
    const at = kids.indexOf(input);
    const minus = kids.slice(0, at).findLast(el => el.matches('.input-step'));
    const plus = kids.slice(at + 1).find(el => el.matches('.input-step'));
    if (!minus || !plus) return;
    if (input.step.trim().toLowerCase() === 'any' || !once(wrap, 'uiStepper')) return;
    const parts = { input, minus, plus };
    wiredSteppers.set(wrap, parts);
    const sync = () => syncParts(parts);

    // a programmatic value write fires neither event, so a consumer would hear a
    // press and a keystroke differently
    const notify = () => input.dispatchEvent(new Event('input', { bubbles: true }));
    const commit = () => {
      notify();
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const press = (btn, move) => btn.addEventListener('click', () => {
      if (input.disabled) return;   // the group's :has() rule refuses the pointer, never the keyboard
      const before = input.value;
      move();
      sync();
      if (input.value !== before) commit();
    });
    press(minus, () => input.stepDown());
    press(plus, () => input.stepUp());

    /* Typing is the route the platform leaves open: a number field holds 99 under
       max="12" and only reports itself invalid. `min` is the one floor the markup
       declares, so an empty or unparseable field falls back to it, and to nothing
       where no min is declared rather than to a zero this file would be inventing.

       This one only NOTIFIES: the commit it corrects is the change still dispatching
       around it, and that one carries the clamped value to every listener after this
       file's, because the write above lands before they run. A second dispatch here
       would run the whole listener list a second time nested, and the outer dispatch
       would then resume into the same consumer, so one keystroke would commit twice. */
    input.addEventListener('change', () => {
      const before = input.value;
      const n = input.valueAsNumber;
      if (Number.isNaN(n)) { if (input.min !== '') input.value = input.min; }
      else if (n < parseFloat(input.min)) input.value = input.min;
      else if (n > parseFloat(input.max)) input.value = input.max;
      sync();
      if (input.value !== before) notify();
    });

    sync();
  });
}

/* =========================== touch press =========================== */

/* iPhone Safari matches `:active` on a tap only on a page that listens for
   touches, so one passive listener with no work in it lets every control show
   the press components.css paints; the phone's own tap box is off in
   tokens.css. */
export function initTouchPress() {
  if (!once(document.documentElement, 'uiTouchPress')) return;
  document.addEventListener('touchstart', () => {}, { passive: true });
}

/* ============================== boot ============================== */

export function init() {
  initViewportWidth();
  initTabs();
  initNavbar();
  initSidebar();
  initDrawer();
  initToggles();
  initDisclosures();
  initSelect();
  initDaterange();
  initSlider();
  initPalette();
  initTooltip();
  initPopovers();
  initModal();
  initDismiss();
  initTheme();
  initSky();
  initBoot();
  initSticky();
  initReveal();
  initChart();
  initCardButtons();
  initTables();
  initCodeCopy();
  initTypedPlaceholder();
  initScrollFade();
  initScrollbars();
  initDropzone();
  initStepper();
}

// a module script is deferred, so the document is parsed by the time this runs.
// The move's listeners and the touch listener go on before any component's
// init: components.css holds an arriving page's transition for a ui.js that
// runs late, and an `init*` that throws must not leave that hold with no script
// to take it over (the same reason the hold sits behind `scripting: enabled`
// for a page that has none), nor a pressed state with no `touchstart`.
initMoves();
initTouchPress();
init();
