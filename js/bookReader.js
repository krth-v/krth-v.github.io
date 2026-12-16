// The open book is the 3D volume on the desk; this layer only holds its close
// button, which fades in once the book has settled and out as it closes.
export function buildBookReader({ onLeave }) {
  const el = document.getElementById('book-reader');
  const leave = el ? el.querySelector('[data-book-leave]') : null;
  if (leave) leave.addEventListener('click', () => onLeave && onLeave());
  let hideTimer = 0;

  function show() {
    if (!el) return;
    clearTimeout(hideTimer);
    el.hidden = false;
    // one frame hidden-but-laid-out, so the fade has a start
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('shown')));
  }

  function hide() {
    if (!el || el.hidden) return;
    el.classList.remove('shown');
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { el.hidden = true; }, 400);
  }

  return { el, show, hide };
}
