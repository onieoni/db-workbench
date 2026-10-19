'use strict';
window.EditorCompletion={attach(editor,popup,list){
  let index=null,items=[],selected=0,composing=false;
  function close(){items=[];popup.hidden=true;list.replaceChildren();editor.removeAttribute('aria-activedescendant');}
  function highlight(){
    Array.from(list.children).forEach((option,i)=>option.setAttribute('aria-selected',String(i===selected)));
    const active=list.children[selected];
    if(active){editor.setAttribute('aria-activedescendant',active.id);const a=active.getBoundingClientRect(),r=list.getBoundingClientRect();if(a.bottom>r.bottom)list.scrollTop+=a.bottom-r.bottom;else if(a.top<r.top)list.scrollTop-=r.top-a.top;}
  }
  function accept(i){
    const item=items[i];if(!item||editor.disabled||composing)return;
    if(editor.maxLength>0&&editor.value.length-(item.to-item.from)+item.insertText.length>editor.maxLength){close();return;}
    editor.setRangeText(item.insertText,item.from,item.to,'end');close();editor.focus();
    // Notify preview invalidation without immediately reopening the popup.
    editor.dispatchEvent(new Event('input',{bubbles:true}));close();
  }
  function update(manual=false){
    if(!index||composing||editor.disabled||editor.selectionStart!==editor.selectionEnd||document.activeElement!==editor){close();return;}
    items=SqlCompletion.suggest({text:editor.value,cursor:editor.selectionStart,index,manual});selected=0;
    list.replaceChildren();popup.hidden=!items.length;
    const kinds={function:'함수',keyword:'SQL',schema:'DB / 스키마',table:'테이블',column:'컬럼'};
    items.forEach((item,i)=>{
      const option=document.createElement('div');option.id='sql-option-'+i;option.className='completion-option';option.setAttribute('role','option');
      const kind=document.createElement('span');kind.className='completion-kind';kind.textContent=kinds[item.kind]||item.kind;
      const label=document.createElement('strong');label.textContent=item.label;
      const detail=document.createElement('small');detail.textContent=item.detail;option.title=item.detail;
      option.append(kind,label,detail);option.addEventListener('pointerdown',event=>event.preventDefault());option.onclick=()=>accept(i);list.append(option);
    });
    if(items.length){place();highlight();}else editor.removeAttribute('aria-activedescendant');
  }
  // Below the cursor's line when that fits inside the editor box (so it never covers the run buttons), else above
  // it when the window has room, else below. The editor never soft-wraps, so the line index gives the position.
  function place(){
    const style=getComputedStyle(editor),line=parseFloat(style.lineHeight)||20,pad=parseFloat(style.paddingTop)||0;
    // Fixed to the window so no scrolling/overflow-hidden container (the one-screen layout has several) can clip it.
    list.style.maxHeight='';const box=editor.getBoundingClientRect();
    popup.style.position='fixed';popup.style.left=Math.round(box.left+8)+'px';popup.style.width=Math.round(Math.min(650,box.width-16))+'px';
    const row=editor.value.slice(0,editor.selectionStart).split('\n').length;
    const lineTop=Math.min(Math.max(box.top+pad+(row-1)*line-editor.scrollTop,box.top),box.bottom-line),lineBottom=lineTop+line;
    const below=box.bottom-lineBottom-4,above=lineTop-4,chrome=popup.offsetHeight-list.offsetHeight;
    const up=popup.offsetHeight>below&&above>below,room=up?above:below;
    // Too tall for the chosen side: the list scrolls instead of spilling over the toolbar.
    if(popup.offsetHeight>room)list.style.maxHeight=Math.max(48,room-chrome)+'px';
    popup.style.bottom='auto';popup.style.top=Math.round(Math.max(0,up?lineTop-popup.offsetHeight-4:lineBottom+4))+'px';
  }
  editor.addEventListener('input',()=>update());
  editor.addEventListener('compositionstart',()=>{composing=true;close();});
  editor.addEventListener('compositionend',()=>{composing=false;update();});
  editor.addEventListener('blur',close);
  editor.addEventListener('scroll',()=>{if(!popup.hidden)place();});window.addEventListener('resize',()=>{if(!popup.hidden)place();});
  editor.addEventListener('click',()=>{if(!popup.hidden)update();});
  editor.addEventListener('keydown',event=>{
    if(event.isComposing||composing||event.keyCode===229)return;
    if(event.ctrlKey&&event.code==='Space'){event.preventDefault();update(true);return;}
    if(event.metaKey||event.ctrlKey||event.altKey){close();return;}
    if(popup.hidden)return;
    if(event.key==='Escape'){event.preventDefault();close();}
    else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();selected=(selected+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;highlight();
    }else if(event.key==='Enter'||event.key==='Tab'){
      if(event.shiftKey){close();return;}event.preventDefault();accept(selected);
    }else if(['ArrowLeft','ArrowRight','Home','End'].includes(event.key))close();
  });
  return {close,get composing(){return composing;},setIndex(value){index=value;close();}};
}};
