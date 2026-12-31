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

/* Daytona countdown — 5 Jan 2027, 2:15 PM IST (Asia/Kolkata, UTC+5:30). */
const cd = document.getElementById("daytona-countdown");
if (cd) {
  const target = Date.parse("2027-01-05T14:15:00+05:30");
  const el = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, "0");
  const render = () => {
    let diff = target - Date.now();
    if (diff <= 0) {
      const title = el("daytona-title"), copy = el("daytona-copy");
      if (title) title.textContent = "Daytona Version is here.";
      if (copy) copy.innerHTML = "The newest LumaMusic arrived <strong>5 January 2027 at 2:15 PM IST</strong> (Asia/Kolkata).";
      cd.hidden = true;
      return false;
    }
    const sec = Math.floor(diff / 1000);
    el("cd-days").textContent = String(Math.floor(sec / 86400));
    el("cd-hours").textContent = pad(Math.floor(sec % 86400 / 3600));
    el("cd-mins").textContent = pad(Math.floor(sec % 3600 / 60));
    el("cd-secs").textContent = pad(sec % 60);
    return true;
  };
  if (render()) {
    const timer = setInterval(() => { if (!render()) clearInterval(timer); }, 1000);
  }
}
})();
