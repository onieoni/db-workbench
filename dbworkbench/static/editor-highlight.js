/* SQL syntax colors for the editor textarea: a colored copy of the visible lines is drawn behind the (transparent)
   text, so caret, selection, undo, IME and completion stay the textarea's own. Uses the completion tokenizer. */
window.EditorHighlight={attach(editor,layer,engine){
  const BASE='SELECT FROM WHERE AND OR NOT IN IS NULL AS ON JOIN LEFT RIGHT INNER OUTER FULL CROSS GROUP BY ORDER HAVING LIMIT OFFSET UNION ALL DISTINCT INSERT INTO VALUES UPDATE SET DELETE CREATE ALTER DROP TABLE INDEX VIEW TRUNCATE COMMENT RENAME TO ADD COLUMN MODIFY PRIMARY KEY FOREIGN REFERENCES DEFAULT UNIQUE CASE WHEN THEN ELSE END EXISTS BETWEEN LIKE ILIKE ASC DESC WITH TRUE FALSE IF CONSTRAINT CHECK AUTO_INCREMENT RETURNING EXPLAIN';
  let keywords=new Set(BASE.split(' ')),tokens=[],text=null,frame=0;
  const inner=document.createElement('div');layer.append(inner);
  const escape=s=>s.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
  const kind=t=>t.kind==='comment'?'tk-comment':t.kind==='string'?'tk-string':t.kind==='ident'?'tk-ident':t.kind==='word'?(/^\d/.test(t.value)?'tk-number':keywords.has(t.value.toUpperCase())?'tk-keyword':''):'';
  // Same box as the textarea: font, padding and tab size are copied, so every glyph lands under its caret position.
  function syncBox(){const s=getComputedStyle(editor);for(const p of ['font','letterSpacing','tabSize','paddingTop','paddingRight','paddingBottom','paddingLeft','lineHeight'])layer.style[p]=s[p];}
  function paint(){
    frame=0;if(editor.value!==text){text=editor.value;tokens=SqlCompletion.scan(text,engine());}
    const line=parseFloat(getComputedStyle(editor).lineHeight)||20,first=Math.max(0,Math.floor(editor.scrollTop/line)-1),count=Math.ceil(editor.clientHeight/line)+3;
    // Character range of the visible lines.
    let start=0;for(let i=0;i<first&&start>=0;i++)start=text.indexOf('\n',start)+1||-1;
    if(start<0){inner.replaceChildren();return;}
    let end=start;for(let i=0;i<count&&end>=0;i++)end=text.indexOf('\n',end)+1||-1;if(end<0)end=text.length;
    let lo=0,hi=tokens.length;while(lo<hi){const mid=(lo+hi)>>1;if(tokens[mid].to<=start)lo=mid+1;else hi=mid;}
    let html='',at=start;
    for(let i=lo;i<tokens.length&&tokens[i].from<end;i++){
      const t=tokens[i],a=Math.max(t.from,start),b=Math.min(t.to,end),cls=kind(t);if(a>at)html+=escape(text.slice(at,a));
      html+=cls?'<span class="'+cls+'">'+escape(text.slice(a,b))+'</span>':escape(text.slice(a,b));at=b;
    }
    if(at<end)html+=escape(text.slice(at,end));
    inner.innerHTML=html;inner.style.transform='translate('+(-editor.scrollLeft)+'px,'+(first*line-editor.scrollTop)+'px)';
  }
  const schedule=()=>{if(!frame)frame=requestAnimationFrame(paint);};
  for(const event of ['input','scroll','worksheet'])editor.addEventListener(event,schedule);
  new ResizeObserver(()=>{syncBox();schedule();}).observe(editor);syncBox();
  schedule();
  return {refresh:schedule,setKeywords(list){keywords=new Set([...BASE.split(' '),...(list||[])]);text=null;schedule();}};
}};
