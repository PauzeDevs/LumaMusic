(() => {
"use strict";
const y = document.getElementById("year");
if (y) y.textContent = String(new Date().getFullYear());
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
/* Gentle scroll reveals + rating count-up. Nothing else moves. */
const io = new IntersectionObserver(entries => entries.forEach(e => {
  if (!e.isIntersecting) return;
  e.target.classList.add("in");
  io.unobserve(e.target);
  const rc = e.target.querySelector && e.target.querySelector("#rating-count");
  if (rc && !reduced) {
    const t0 = performance.now();
    const tick = t => {
      const k = Math.min(1, (t - t0) / 900);
      rc.textContent = (9.2 * k).toFixed(1);
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}), { threshold: .12 });
document.querySelectorAll(".reveal").forEach(el =>
  reduced ? el.classList.add("in") : io.observe(el));
})();
