// Applies the saved theme before the page paints (no light/dark flash). The choice — 'system', 'light' or 'dark' —
// is also saved in the app preferences; app.js keeps both in sync from the 설정 window.
(function(){
  let choice='system';try{choice=localStorage.getItem('dbw-theme')||'system';}catch(e){}
  const dark=window.matchMedia('(prefers-color-scheme: dark)');
  const apply=()=>{document.documentElement.dataset.theme=choice==='system'?(dark.matches?'dark':'light'):choice;};
  dark.addEventListener('change',()=>{if(choice==='system')apply();});
  window.DbwTheme={get:()=>choice,set(value){choice=['light','dark'].includes(value)?value:'system';try{localStorage.setItem('dbw-theme',choice);}catch(e){}apply();}};
  apply();
})();
