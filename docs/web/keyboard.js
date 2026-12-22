// Keyboard-aware helpers for foldable iPhones (e.g. iPhone Duo) and any
// device with a soft or hardware keyboard.
//
// 1. Detects soft-keyboard visibility via the Visual Viewport API and toggles
//    a `kb-open` class so the sticky header can get out of the way.
// 2. Scrolls the focused input to the center of the visible area after the
//    keyboard settles, so the field being typed into is never covered.
// 3. Adds a `compact` class on short viewports (Duo folded like a laptop
//    shows roughly half the screen) so chrome shrinks and more console fits.
(function () {
  const root = document.documentElement;

  function updateKb() {
    if (!window.visualViewport) return;
    const vv = window.visualViewport;
    // Keyboard is open when the visible viewport shrinks well below the window.
    const kbOpen = vv.height < window.innerHeight - 100;
    root.classList.toggle('kb-open', kbOpen);
  }

  function updateCompact() {
    root.classList.toggle('compact', window.innerHeight < 520);
  }

  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateKb);
    window.visualViewport.addEventListener('scroll', updateKb);
  }
  window.addEventListener('resize', () => { updateKb(); updateCompact(); });
  window.addEventListener('orientationchange', updateCompact);

  // Keep the focused field visible when the keyboard opens.
  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el || typeof el.matches !== 'function' || !el.matches('input, textarea, select')) return;
    // iOS animates the keyboard; wait for it to settle, then center the field.
    setTimeout(() => {
      try { el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' }); }
      catch { try { el.scrollIntoView(); } catch {} }
    }, 350);
  });

  updateKb();
  updateCompact();
})();
