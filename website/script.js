(() => {
"use strict";
const y=document.getElementById("year"); if(y) y.textContent=String(new Date().getFullYear());
const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
/* Interactive tour */
const copy={
 now:["Now Playing — artwork that bleeds","The cover floats in and fills the screen. Controls stay clean, pause actually sticks on the lock screen too.","505","Arctic Monkeys"],
 lyrics:["Lyrics — synced, shareable","Line by line with the song. Long-press, pick your lines, share the card to your story.","California Love","Cheema Y, Gur Sidhu"],
 recap:["Re'cap — your story","Minutes, top song, top artist as bold 9:16 cards. Tap, swipe, hold to pause, share.","December 2026 Re'cap","LumaMusic"],
 artist:["Artist — everything up top","Hero, top songs, albums and share without scrolling forever. Artwork your way, even circular.","Rubbers","Nanku, Karun"]
};
const tabs=[...document.querySelectorAll(".tab-bar button")];
const pages=[...document.querySelectorAll(".tour-img")];
const title=document.getElementById("tour-title"),text=document.getElementById("tour-text");
const mt=document.getElementById("mini-title"),ma=document.getElementById("mini-artist");
tabs.forEach(tab=>tab.addEventListener("click",()=>{
  tabs.forEach(t=>{const on=t===tab;t.classList.toggle("is-active",on);t.setAttribute("aria-pressed",String(on));});
  pages.forEach(p=>p.classList.toggle("is-active",p.dataset.page===tab.dataset.tab));
  const c=copy[tab.dataset.tab];
  if(c){if(title)title.textContent=c[0];if(text)text.textContent=c[1];if(mt)mt.textContent=c[2];if(ma)ma.textContent=c[3];}
}));
const play=document.getElementById("mini-play");
if(play)play.addEventListener("click",()=>{play.textContent=play.textContent==="▶"?"⏸":"▶";});
/* Scroll reveals + rating count-up */
const io=new IntersectionObserver(es=>es.forEach(e=>{
  if(!e.isIntersecting)return;e.target.classList.add("in");io.unobserve(e.target);
  const rc=e.target.querySelector&&e.target.querySelector("#rating-count");
  if(rc&&!reduced){const t0=performance.now();const tick=t=>{const k=Math.min(1,(t-t0)/900);rc.textContent=(9.2*k).toFixed(1);if(k<1)requestAnimationFrame(tick);};requestAnimationFrame(tick);}
}),{threshold:.15});
document.querySelectorAll(".reveal").forEach(el=>reduced?el.classList.add("in"):io.observe(el));
/* Hero parallax tilt (desktop, motion-safe) */
const hero=document.querySelector(".hero-phones");
if(hero&&!reduced&&matchMedia("(pointer:fine)").matches){
  hero.addEventListener("mousemove",e=>{
    const r=hero.getBoundingClientRect(),x=(e.clientX-r.left)/r.width-.5,y2=(e.clientY-r.top)/r.height-.5;
    hero.style.transform=`rotateY(${x*4}deg) rotateX(${-y2*3}deg)`;
  });
  hero.addEventListener("mouseleave",()=>hero.style.transform="");
}
})();
