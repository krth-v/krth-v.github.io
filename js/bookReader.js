// The reader is the blank spread laid over the opened volume: the shelf books
// have no titles or text, so it only shows, fades and hides.
export function buildBookReader({ onLeave }) {
  const el = document.getElementById('book-reader');
  const leave = document.querySelector('[data-book-leave]');
  if (leave) leave.addEventListener('click', () => onLeave && onLeave());

  function show() {
    if (!el) return;
    el.hidden = false;
    el.style.pointerEvents = 'none';
  }

  function hide() {
    if (!el) return;
    el.hidden = true;
    el.style.opacity = '';
    el.style.transition = '';
    el.style.pointerEvents = '';
  }

  function setFade(value, interactive = value >= 0.98) {
    if (!el) return;
    el.style.opacity = String(value);
    el.style.pointerEvents = interactive ? 'auto' : 'none';
  }

  return { el, show, hide, setFade };
}
