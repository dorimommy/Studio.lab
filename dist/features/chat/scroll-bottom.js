"use strict";
(() => {
  // src/features/chat/scroll-bottom.ts
  (function() {
    "use strict";
    if (!window.StudioLab || typeof window.StudioLab.registerModule !== "function") return;
    const { $, $$, el, scope } = window.StudioLabCore;
    let scrollerScope = null;
    let cancelStopGenerating = null;
    let ctxRef = null;
    let scrollButton = null;
    let activeScroller = null;
    let resizeObserver = null;
    let isGenerating = false;
    let startRetryTimeout = null;
    let routeTimeout = null;
    window.StudioLab.registerModule({
      id: "scroll-bottom",
      group: "tweaks",
      order: 10,
      title: "Scroll to Bottom Button",
      subtitle: "jump-back-down-control",
      icon: "south",
      stateKey: "scrollBottomEnabled",
      defaults: {
        scrollBottomEnabled: true
      },
      details: [
        { icon: "south", text: "Shows a floating button when the chat is scrolled away from the bottom." }
      ],
      init(ctx) {
        ctxRef = ctx;
        start();
      },
      onStateChange(ctx) {
        if (ctx) ctxRef = ctx;
        if (!isActive()) {
          if (scrollButton) scrollButton.classList.remove("visible");
          return;
        }
        if (!resizeObserver) start();
        else tick();
      },
      onRouteChange() {
        if (scrollButton) {
          scrollButton.remove();
          scrollButton = null;
        }
        stopResizeObserver();
        clearTimeout(startRetryTimeout ?? void 0);
        clearTimeout(routeTimeout ?? void 0);
        routeTimeout = setTimeout(start, 500);
      },
      dispose() {
        clearTimeout(routeTimeout ?? void 0);
        clearTimeout(startRetryTimeout ?? void 0);
        stopResizeObserver();
        if (scrollButton) scrollButton.remove();
        scrollButton = null;
      }
    });
    function isActive() {
      return !!(ctxRef && ctxRef.state.scrollBottomEnabled);
    }
    function start() {
      if (resizeObserver) return;
      const scroller = findActiveScroller();
      if (!scroller) {
        clearTimeout(startRetryTimeout ?? void 0);
        startRetryTimeout = setTimeout(start, 1e3);
        return;
      }
      resizeObserver = new ResizeObserver(() => {
        if (!isActive()) return;
        setGenerating(true);
        scheduleStopGenerating();
        tick();
      });
      activeScroller = scroller;
      scrollerScope = scope();
      scrollerScope.on(activeScroller, "scroll", handleScroll, { passive: true });
      const content = scroller.firstElementChild || scroller;
      resizeObserver.observe(content);
      tick();
    }
    function stopResizeObserver() {
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      scrollerScope?.dispose();
      scrollerScope = null;
      cancelStopGenerating = null;
      activeScroller = null;
      setGenerating(false);
    }
    function scheduleStopGenerating() {
      cancelStopGenerating?.();
      cancelStopGenerating = scrollerScope?.timeout(() => {
        cancelStopGenerating = null;
        setGenerating(false);
      }, 2e3) || null;
    }
    function tick() {
      if (!isActive()) {
        if (scrollButton) scrollButton.classList.remove("visible");
        return;
      }
      if (!$(".sl-scroll-bottom-btn")) {
        createButton();
      }
      handleScroll();
    }
    function createButton() {
      const promptSel = window.StudioLab.SELECTORS ? window.StudioLab.SELECTORS.PROMPT_BOX : "ms-prompt-box";
      const anchor = $(promptSel);
      if (!anchor || $(".sl-scroll-bottom-btn")) return;
      scrollButton = el('<button type="button" class="sl-scroll-bottom-btn" aria-label="Scroll to bottom"></button>');
      updateButtonIcon(false);
      anchor.appendChild(scrollButton);
      scrollButton.addEventListener("click", (event) => {
        event.stopPropagation();
        if (!activeScroller) return;
        const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        activeScroller.scrollTo({
          top: activeScroller.scrollHeight,
          behavior: reducedMotion ? "auto" : "smooth"
        });
      });
    }
    function updateButtonIcon(generating) {
      if (!scrollButton) return;
      if (generating) {
        scrollButton.innerHTML = `
        <div class="sl-dots">
          <span></span>
          <span></span>
          <span></span>
        </div>
      `;
      } else {
        scrollButton.innerHTML = `
        <svg class="sl-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
          <path d="M11 4v12.175l-5.6-5.6L4 12l8 8 8-8-1.4-1.425-5.6 5.6V4h-2z" fill="currentColor"></path>
        </svg>
      `;
      }
    }
    function handleScroll() {
      if (!activeScroller || !scrollButton || !isActive()) {
        if (scrollButton) scrollButton.classList.remove("visible");
        return;
      }
      const distanceFromBottom = activeScroller.scrollHeight - activeScroller.scrollTop - activeScroller.clientHeight;
      scrollButton.classList.toggle("visible", distanceFromBottom > 40);
    }
    function setGenerating(value) {
      if (isGenerating === value) return;
      isGenerating = value;
      if (scrollButton) {
        scrollButton.classList.toggle("generating", value);
        updateButtonIcon(value);
      }
    }
    function findActiveScroller() {
      const turnSel = window.StudioLab.SELECTORS ? window.StudioLab.SELECTORS.CHAT_TURN : "ms-chat-turn";
      const turns = $$(turnSel);
      if (turns.length > 0) {
        let node = turns[turns.length - 1].parentElement;
        while (node && node !== document.body) {
          if (node.scrollHeight > node.clientHeight + 20) return node;
          node = node.parentElement;
        }
      }
      const autoSel = window.StudioLab.SELECTORS ? window.StudioLab.SELECTORS.AUTOSCROLL_CONTAINER : "ms-autoscroll-container";
      const autoscroll = $(autoSel);
      if (!autoscroll) return null;
      return Array.from(autoscroll.querySelectorAll("div")).find((div) => div.scrollHeight > div.clientHeight + 20) || autoscroll;
    }
  })();
})();
