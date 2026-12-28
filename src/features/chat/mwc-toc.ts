export interface TocDeps {
  isEnabled: () => boolean;
  isChatPromptActive: () => boolean;
  currentRouteKey: () => string;
  $: (selector: string, root?: ParentNode) => Element | null;
  $$: (selector: string, root?: ParentNode) => Element[];
}

export interface TocController {
  update: () => void;
  syncActive: () => void;
  detach: () => void;
  reset: () => void;
  cancelPendingJump: () => void;
  onDomAdded: () => void;
}

const VISIBLE_DASHES = 9;
const POPOVER_WINDOW = 40;
const HOVER_CLOSE_DELAY_MS = 120;
const BUFFERED_TURN_SELECTOR = 'ms-chat-turn[data-sl-buffered-turn]';

function isBufferedTurnHidden(element: Element | null): boolean {
  return !!element?.closest(BUFFERED_TURN_SELECTOR);
}

function cleanTurnTitle(raw: string | null, index: number): string {
  if (!raw) return `Prompt ${index + 1}`;
  const clean = raw
    .replace(/^[#\s*>-]+/gm, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || `Prompt ${index + 1}`;
}

function prefersReducedMotion(): boolean {
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

export function createTocController({
  isEnabled,
  isChatPromptActive,
  currentRouteKey,
  $,
  $$,
}: TocDeps): TocController {
  let lastTocButtonCount = 0;
  let lastActiveTocIndex = -1;
  let lastWindowStart = -1;
  let tocScroller: Element | null = null;
  let tocScrollHandler: EventListener | null = null;
  let tocResizeHandler: EventListener | null = null;
  let tocScrollFrame: number | null = null;
  let tocResizeFrame: number | null = null;
  let hoverTimeout: ReturnType<typeof setTimeout> | null = null;
  let focusCloseTimeout: ReturnType<typeof setTimeout> | null = null;
  let lastTocNativeButtons: HTMLElement[] = [];
  let lastTocTitles = '';
  let cachedTitles: string[] = [];
  let popoverOpen = false;
  let popoverExpandedAll = false;
  let activeTocRoot: HTMLElement | null = null;
  let pendingTurnJump: { controlsId: string; nativeButton: HTMLElement; wasDeferred: boolean; route: string } | null = null;
  let pendingTurnJumpFrame: number | null = null;

  function clearHoverTimers(): void {
    if (hoverTimeout !== null) {
      clearTimeout(hoverTimeout);
      hoverTimeout = null;
    }
    if (focusCloseTimeout !== null) {
      clearTimeout(focusCloseTimeout);
      focusCloseTimeout = null;
    }
  }

  function detachTocScrollListener(): void {
    if (tocScroller && tocScrollHandler) tocScroller.removeEventListener('scroll', tocScrollHandler);
    if (tocScrollFrame !== null) cancelAnimationFrame(tocScrollFrame);
    tocScroller = null;
    tocScrollHandler = null;
    tocScrollFrame = null;
  }

  function cancelPendingTurnJump(): void {
    pendingTurnJump = null;
    if (pendingTurnJumpFrame !== null) cancelAnimationFrame(pendingTurnJumpFrame);
    pendingTurnJumpFrame = null;
    window.removeEventListener('__sl_chatRenderCommitted', schedulePendingTurnJump);
    window.removeEventListener('popstate', cancelPendingTurnJump);
  }

  function detach(): void {
    cancelPendingTurnJump();
    detachTocScrollListener();
    clearHoverTimers();
    if (tocResizeHandler) window.removeEventListener('resize', tocResizeHandler);
    if (tocResizeFrame !== null) cancelAnimationFrame(tocResizeFrame);
    tocResizeHandler = null;
    tocResizeFrame = null;
  }

  function reset(): void {
    detach();
    const toc = $('.sl-chatgpt-toc');
    if (toc) toc.remove();
    activeTocRoot = null;
    popoverOpen = false;
    popoverExpandedAll = false;
    lastTocButtonCount = 0;
    lastActiveTocIndex = -1;
    lastWindowStart = -1;
    lastTocNativeButtons = [];
    lastTocTitles = '';
    cachedTitles = [];
  }

  function shouldShowTurnNavigator(): boolean {
    if (!isEnabled()) return false;
    if (window.innerWidth <= 768) return false;
    return isChatPromptActive();
  }

  function jumpToTurn(controlsId: string | null, nBtn: HTMLElement | undefined): void {
    cancelPendingTurnJump();
    if (!nBtn) return;
    let target = controlsId ? document.getElementById(controlsId) : null;
    const wasDeferred = !target || isBufferedTurnHidden(target);

    // Reveal buffered native hosts before Angular scrolls to the target turn.
    if (window.StudioLab && typeof window.StudioLab.restoreDetached === 'function') {
      window.StudioLab.restoreDetached();
    }
    window.dispatchEvent(new CustomEvent('__sl_restoreAllTurns'));
    target = controlsId ? document.getElementById(controlsId) : null;

    if (!controlsId) return;
    if (!target || isBufferedTurnHidden(target)) {
      pendingTurnJump = { controlsId, nativeButton: nBtn, wasDeferred, route: currentRouteKey() + window.location.search };
      window.addEventListener('__sl_chatRenderCommitted', schedulePendingTurnJump);
      window.addEventListener('popstate', cancelPendingTurnJump);
      return;
    }
    finishTurnJump(controlsId, nBtn, wasDeferred);
  }

  function schedulePendingTurnJump(): void {
    if (!pendingTurnJump || pendingTurnJumpFrame !== null) return;
    pendingTurnJumpFrame = requestAnimationFrame(() => {
      pendingTurnJumpFrame = null;
      resumePendingTurnJump();
    });
  }

  function resumePendingTurnJump(): void {
    const pending = pendingTurnJump;
    if (!pending) return;
    if (!isEnabled() || pending.route !== currentRouteKey() + window.location.search) {
      cancelPendingTurnJump();
      return;
    }
    const target = document.getElementById(pending.controlsId);
    if (!target || isBufferedTurnHidden(target)) return;
    cancelPendingTurnJump();
    finishTurnJump(pending.controlsId, pending.nativeButton, pending.wasDeferred);
  }

  function finishTurnJump(controlsId: string, nBtn: HTMLElement | null, wasDeferred: boolean): void {
    const nativeButton = nBtn?.isConnected && nBtn.getAttribute('aria-controls') === controlsId ? nBtn
      : ($$('ms-items-scrollbar .items-scrollbar-item button') as HTMLElement[])
        .find(button => button.getAttribute('aria-controls') === controlsId);
    // The native button updates Angular's active-turn state once the target exists.
    if (nativeButton) {
      try { nativeButton.click(); } catch (_) { }
    }
    const target = document.getElementById(controlsId);
    if (!target || isBufferedTurnHidden(target)) return;

    const scroller = $('ms-autoscroll-container');
    if (!scroller) return;

    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const isAlreadyVisible = targetRect.bottom > scrollerRect.top + 60 && targetRect.top < scrollerRect.bottom - 60;

    if (isAlreadyVisible) {
      target.classList.add('sl-turn-highlight');
      setTimeout(() => target.classList.remove('sl-turn-highlight'), 2000);
      return;
    }

    const scrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
    target.scrollIntoView({ behavior: scrollBehavior, block: wasDeferred ? 'start' : 'nearest' });
    target.classList.add('sl-turn-highlight');
    setTimeout(() => target.classList.remove('sl-turn-highlight'), 2000);
  }

  function getActiveTurnIndex(nativeBtns: HTMLElement[], scroller: Element | null): number {
    if (!nativeBtns.length || !scroller) return 0;
    const distFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (distFromBottom < 80) return nativeBtns.length - 1;

    const targetScroll = scroller.scrollTop + 140;
    let activeIdx = -1;
    for (let i = 0; i < nativeBtns.length; i++) {
      const cid = nativeBtns[i].getAttribute('aria-controls');
      const el = cid ? document.getElementById(cid) : null;
      if (!el || isBufferedTurnHidden(el)) continue;
      if (activeIdx === -1) activeIdx = i;
      if (el.offsetTop <= targetScroll) activeIdx = i;
      else break;
    }
    return Math.max(0, activeIdx);
  }

  function computeWindowStart(total: number, activeIndex: number, size: number): number {
    if (total <= size) return 0;
    const half = Math.floor(size / 2);
    return Math.max(0, Math.min(total - size, activeIndex - half));
  }

  function updateDashWindow(toc: HTMLElement, activeIndex: number): void {
    const total = lastTocNativeButtons.length;
    if (!total) return;
    const visibleCount = Math.min(total, VISIBLE_DASHES);
    const windowStart = computeWindowStart(total, activeIndex, VISIBLE_DASHES);
    const dashes = toc.querySelectorAll<HTMLButtonElement>('.sl-toc-dash');
    const dashesList = toc.querySelector<HTMLElement>('.sl-toc-dashes-list');
    if (dashesList && dashesList.style.transform) dashesList.style.transform = '';
    const windowChanged = windowStart !== lastWindowStart;
    lastWindowStart = windowStart;

    for (let offset = 0; offset < visibleCount; offset++) {
      const dash = dashes[offset];
      if (!dash) continue;
      const idx = windowStart + offset;
      if (windowChanged || dash.dataset.index !== String(idx)) {
        dash.dataset.index = String(idx);
        dash.setAttribute('aria-label', cachedTitles[idx] || `Prompt ${idx + 1}`);
      }
      dash.classList.toggle('active', idx === activeIndex);
    }
  }

  function createPopoverItem(idx: number, activeIndex: number): HTMLLIElement {
    const li = document.createElement('li');
    const pBtn = document.createElement('button');
    pBtn.type = 'button';
    pBtn.className = idx === activeIndex ? 'sl-toc-item active' : 'sl-toc-item';
    pBtn.dataset.index = String(idx);

    const txtSpan = document.createElement('span');
    txtSpan.className = 'sl-toc-item-text';
    txtSpan.textContent = cachedTitles[idx] || `Prompt ${idx + 1}`;

    pBtn.appendChild(txtSpan);
    pBtn.onclick = (e) => {
      e.stopPropagation();
      const nBtn = lastTocNativeButtons[idx];
      jumpToTurn(nBtn?.getAttribute('aria-controls') || null, nBtn);
    };
    li.appendChild(pBtn);
    return li;
  }

  function renderPopoverList(toc: HTMLElement, scrollToActive: boolean): void {
    const popoverList = toc.querySelector<HTMLUListElement>('.sl-toc-popover-list');
    if (!popoverList) return;
    const total = lastTocNativeButtons.length;
    const activeIndex = Math.max(0, Math.min(total - 1, lastActiveTocIndex < 0 ? 0 : lastActiveTocIndex));
    popoverList.textContent = '';

    const target = typeof document.createDocumentFragment === 'function'
      ? document.createDocumentFragment()
      : popoverList;
    const shouldExpand = popoverExpandedAll || total <= POPOVER_WINDOW;
    const start = shouldExpand ? 0 : computeWindowStart(total, activeIndex, POPOVER_WINDOW);
    const end = shouldExpand ? total : start + POPOVER_WINDOW;

    for (let idx = start; idx < end; idx++) {
      target.appendChild(createPopoverItem(idx, activeIndex));
    }

    if (!shouldExpand) {
      const expandLi = document.createElement('li');
      expandLi.className = 'sl-toc-expand-item';
      const expandBtn = document.createElement('button');
      expandBtn.type = 'button';
      expandBtn.className = 'sl-toc-expand-btn';
      expandBtn.textContent = `Show all (${total})`;
      expandBtn.onclick = (e) => {
        e.stopPropagation();
        popoverExpandedAll = true;
        renderPopoverList(toc, true);
        const activeBtn = popoverList.querySelector<HTMLButtonElement>('.sl-toc-item.active')
          || popoverList.querySelector<HTMLButtonElement>('.sl-toc-item');
        activeBtn?.focus({ preventScroll: true });
      };
      expandLi.appendChild(expandBtn);
      target.appendChild(expandLi);
    }

    if (target !== popoverList) popoverList.appendChild(target);
    if (scrollToActive) {
      const activeItem = popoverList.querySelector('.sl-toc-item.active');
      if (activeItem) {
        activeItem.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    }
  }

  function openPopover(toc: HTMLElement): void {
    clearHoverTimers();
    toc.classList.add('sl-hovered');
    if (!popoverOpen) {
      popoverOpen = true;
      renderPopoverList(toc, true);
    } else {
      const activeItem = toc.querySelector('.sl-toc-item.active');
      if (activeItem) {
        activeItem.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    }
  }

  function closePopover(toc: HTMLElement, force = false): void {
    clearHoverTimers();
    if (!force && toc.matches(':focus-within')) return;
    toc.classList.remove('sl-hovered');
    popoverOpen = false;
    popoverExpandedAll = false;
    const popoverList = toc.querySelector('.sl-toc-popover-list');
    if (popoverList) popoverList.textContent = '';
  }

  function buildTocElement(nativeBtns: HTMLElement[]): HTMLElement {
    const toc = document.createElement('div');
    toc.className = 'sl-chatgpt-toc';

    const wrapper = document.createElement('div');
    wrapper.className = 'sl-toc-wrapper';

    const dashesContainer = document.createElement('div');
    dashesContainer.className = 'sl-toc-dashes-container';

    const visibleCount = Math.min(nativeBtns.length, VISIBLE_DASHES);
    dashesContainer.style.height = `${visibleCount * 3 + (visibleCount - 1) * 5}px`;

    const dashesList = document.createElement('div');
    dashesList.className = 'sl-toc-dashes-list';

    for (let offset = 0; offset < visibleCount; offset++) {
      const dash = document.createElement('button');
      dash.type = 'button';
      dash.className = 'sl-toc-dash';
      dash.dataset.index = String(offset);
      dash.setAttribute('aria-label', cachedTitles[offset] || `Prompt ${offset + 1}`);
      dash.onclick = (e) => {
        e.stopPropagation();
        const idx = Number(dash.dataset.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= lastTocNativeButtons.length) return;
        const nBtn = lastTocNativeButtons[idx];
        jumpToTurn(nBtn?.getAttribute('aria-controls') || null, nBtn);
      };
      dashesList.appendChild(dash);
    }

    const popover = document.createElement('div');
    popover.className = 'sl-toc-popover';

    const popoverList = document.createElement('ul');
    popoverList.className = 'sl-toc-popover-list';

    dashesContainer.appendChild(dashesList);
    popover.appendChild(popoverList);
    wrapper.appendChild(dashesContainer);
    wrapper.appendChild(popover);
    toc.appendChild(wrapper);

    toc.addEventListener('mouseenter', () => openPopover(toc));
    toc.addEventListener('focusin', () => openPopover(toc));
    toc.addEventListener('mouseleave', () => {
      if (hoverTimeout !== null) clearTimeout(hoverTimeout);
      hoverTimeout = setTimeout(() => {
        hoverTimeout = null;
        closePopover(toc, false);
      }, HOVER_CLOSE_DELAY_MS);
    });
    toc.addEventListener('focusout', () => {
      if (focusCloseTimeout !== null) clearTimeout(focusCloseTimeout);
      focusCloseTimeout = setTimeout(() => {
        focusCloseTimeout = null;
        if (!toc.matches(':focus-within') && !toc.matches(':hover')) {
          closePopover(toc, true);
        }
      }, 0);
    });
    toc.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      const activeDash = toc.querySelector<HTMLButtonElement>('.sl-toc-dash.active')
        || toc.querySelector<HTMLButtonElement>('.sl-toc-dash');
      closePopover(toc, true);
      if (activeDash && toc.contains(document.activeElement)) {
        activeDash.focus({ preventScroll: true });
      }
    });

    return toc;
  }

  function syncActive(): void {
    const existingToc = $('.sl-chatgpt-toc') as HTMLElement | null;
    if (!existingToc || existingToc.style.display === 'none') return;

    const nativeBtns = $$('ms-items-scrollbar .items-scrollbar-item button') as HTMLElement[];
    if (!nativeBtns.length) return;
    if (nativeBtns.length !== lastTocNativeButtons.length) {
      update();
      return;
    }

    const scroller = $('ms-autoscroll-container');
    const activeIndex = getActiveTurnIndex(nativeBtns, scroller);

    if (activeIndex !== lastActiveTocIndex) {
      lastActiveTocIndex = activeIndex;
      updateDashWindow(existingToc, activeIndex);
      if (popoverOpen) {
        const items = existingToc.querySelectorAll<HTMLElement>('.sl-toc-item');
        items.forEach((item) => {
          item.classList.toggle('active', Number(item.dataset.index) === activeIndex);
        });
      }
    }
  }

  function update(): void {
    const tocEl = $('.sl-chatgpt-toc') as HTMLElement | null;

    if (!isEnabled()) return;
    if (!tocResizeHandler) {
      tocResizeHandler = () => {
        if (!isEnabled() || tocResizeFrame !== null) return;
        tocResizeFrame = requestAnimationFrame(() => {
          tocResizeFrame = null;
          if (isEnabled()) update();
        });
      };
      window.addEventListener('resize', tocResizeHandler);
    }

    if (!shouldShowTurnNavigator()) {
      detachTocScrollListener();
      if (tocEl) tocEl.style.display = 'none';
      return;
    }

    const chatSession = $('ms-chat-session');
    if (!chatSession) {
      detachTocScrollListener();
      clearHoverTimers();
      if (tocEl) tocEl.remove();
      activeTocRoot = null;
      popoverOpen = false;
      popoverExpandedAll = false;
      lastTocButtonCount = 0;
      lastActiveTocIndex = -1;
      lastWindowStart = -1;
      lastTocNativeButtons = [];
      lastTocTitles = '';
      cachedTitles = [];
      return;
    }

    const nativeBtns = $$('ms-items-scrollbar .items-scrollbar-item button') as HTMLElement[];
    if (nativeBtns.length <= 1) {
      detachTocScrollListener();
      clearHoverTimers();
      if (tocEl) tocEl.remove();
      activeTocRoot = null;
      popoverOpen = false;
      popoverExpandedAll = false;
      lastTocButtonCount = 0;
      lastActiveTocIndex = -1;
      lastWindowStart = -1;
      lastTocNativeButtons = [];
      lastTocTitles = '';
      cachedTitles = [];
      return;
    }

    const scroller = $('ms-autoscroll-container');
    let existingToc = $('.sl-chatgpt-toc') as HTMLElement | null;
    const titles = nativeBtns.map((button) => button.getAttribute('aria-label') || '').join('\n');
    const prevVisibleCount = Math.min(lastTocButtonCount, VISIBLE_DASHES);
    const nextVisibleCount = Math.min(nativeBtns.length, VISIBLE_DASHES);
    const needsRebuild = !existingToc || existingToc !== activeTocRoot || existingToc.parentElement !== chatSession ||
      prevVisibleCount !== nextVisibleCount;
    const dataChanged = nativeBtns.length !== lastTocButtonCount || titles !== lastTocTitles ||
      nativeBtns.some((button, index) => button !== lastTocNativeButtons[index]);

    if (needsRebuild || dataChanged) {
      lastTocButtonCount = nativeBtns.length;
      lastTocNativeButtons = nativeBtns;
      lastTocTitles = titles;
      cachedTitles = nativeBtns.map((nBtn, idx) => cleanTurnTitle(nBtn.getAttribute('aria-label'), idx));
      lastWindowStart = -1;
      lastActiveTocIndex = -1;

      if (needsRebuild) {
        clearHoverTimers();
        if (existingToc) existingToc.remove();
        popoverOpen = false;
        popoverExpandedAll = false;
        const toc = buildTocElement(nativeBtns);
        chatSession.appendChild(toc);
        activeTocRoot = toc;
        existingToc = toc;
      } else if (popoverOpen && existingToc) {
        renderPopoverList(existingToc, false);
      }
    }

    if (existingToc) existingToc.style.display = '';
    syncActive();

    let lastTocScrollCheck = 0;
    if (scroller !== tocScroller) {
      detachTocScrollListener();
      tocScroller = scroller;
    }
    if (!tocScrollHandler && scroller) {
      tocScrollHandler = () => {
        if (!isEnabled()) return;
        const now = Date.now();
        if (now - lastTocScrollCheck < 80) return;
        lastTocScrollCheck = now;
        if (tocScrollFrame !== null) return;
        tocScrollFrame = requestAnimationFrame(() => {
          tocScrollFrame = null;
          if (isEnabled()) syncActive();
        });
      };
      scroller.addEventListener('scroll', tocScrollHandler, { passive: true });
    }
  }

  return {
    update,
    syncActive,
    detach,
    reset,
    cancelPendingJump: cancelPendingTurnJump,
    onDomAdded: () => {
      if (pendingTurnJump) schedulePendingTurnJump();
    },
  };
}
