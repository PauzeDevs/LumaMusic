(() => {
"use strict";
const y=document.getElementById("year"); if(y) y.textContent=String(new Date().getFullYear());
const copy={
 home:["Home — picked for you","On-repeat hero, recently played, mixes from what you actually play. The mini-player lives right above the tabs, just like this."],
 search:["Search — find anything","Songs, albums, artists and playlists — including Punjabi tracks other players dedupe away. Moods and genres when you don't know what you want."],
 library:["Library — yours","Liked songs and playlists, stored on your device. Import from Spotify, Apple Music or YouTube Music with one pasted link."],
 profile:["Profile — stats & modules","Edit your name, play your Re'cap, flip module toggles, add your lossless key. Everything in one place."]
};
const tabs=[...document.querySelectorAll(".tab-bar button")];
const pages=[...document.querySelectorAll(".tour-page")];
const title=document.getElementById("tour-title"), text=document.getElementById("tour-text");
tabs.forEach(tab=>tab.addEventListener("click",()=>{
  tabs.forEach(t=>t.classList.toggle("is-active",t===tab));
  pages.forEach(p=>p.classList.toggle("is-active",p.dataset.page===tab.dataset.tab));
  const c=copy[tab.dataset.tab]; if(c&&title&&text){title.textContent=c[0];text.textContent=c[1];}
}));
const play=document.getElementById("mini-play");
if(play) play.addEventListener("click",()=>{play.textContent=play.textContent==="▶"?"⏸":"▶";});
})();
