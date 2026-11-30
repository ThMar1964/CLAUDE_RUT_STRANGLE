// One ONE-window connection for all pages (Thomas 2026-11-21). When a page runs inside the frame page (app.html), it uses
// the frame's shared window instead of sharing its own: one share serves the Calendar and the Bull Call page.
// Opened alone (calendar.html, bullcalldebit.html), a page still shares by itself as before.
(() => {
  let P = null;
  try { P = window.parent !== window && window.parent.ONE ? window.parent.ONE : null; } catch (e) { P = null; }
  if (P) document.documentElement.classList.add('embed');
  window.ONE_LINK = {
    embedded: !!P,
    share: () => P.share(),          // start / stop sharing in the frame page
    stream: () => (P ? P.stream : null),
    onChange: fn => { if (P) P.on(fn); },
  };
  // <a data-frames="call|put">: inside the frame page open the Frames tab on that set; alone, the link opens the page.
  document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a[data-frames]'); if (!a || !P) return;
    let top = null; try { top = window.parent.showFrames; } catch (x) { top = null; }
    if (top) { e.preventDefault(); top(a.dataset.frames); }
  });
})();
