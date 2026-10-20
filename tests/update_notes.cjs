// Release-notes Markdown subset → plain data (rendered as DOM text, never HTML).
const assert=require('node:assert/strict');
const {parseReleaseNotes:parseNotes}=require('../dbworkbench/static/updates.js');
const blocks=parseNotes('# DB Workbench 1.0\r\n\r\n첫 줄\n이어지는 줄\n\n## 조회\n- **정렬:** 헤더 클릭\n- `code` 와 [문서](https://example.com/a)\n  들여쓴 이어짐\n\n1. 하나\n2) 둘\n\n<script>alert(1)</script> **안 닫힘');
assert.deepEqual(blocks[0],{type:'heading',level:1,content:[{text:'DB Workbench 1.0'}]});
assert.deepEqual(blocks[1],{type:'p',content:[{text:'첫 줄'},{text:' '},{text:'이어지는 줄'}]});
assert.deepEqual(blocks[2],{type:'heading',level:2,content:[{text:'조회'}]});
assert.deepEqual(blocks[3],{type:'ul',items:[
  [{text:'정렬:',bold:true},{text:' 헤더 클릭'}],
  [{text:'code',code:true},{text:' 와 '},{text:'문서',href:'https://example.com/a'},{text:' '},{text:'들여쓴 이어짐'}]]});
assert.deepEqual(blocks[4],{type:'ol',items:[[{text:'하나'}],[{text:'둘'}]]});
assert.deepEqual(blocks[5],{type:'p',content:[{text:'<script>alert(1)</script> **안 닫힘'}]},'markup and unmatched markers stay literal text');
assert.deepEqual(parseNotes(''),[]);assert.deepEqual(parseNotes(null),[]);
{const fenced=parseNotes('## 구조\n```json\n{\n  "a": 1\n}\n```\n뒤 문단');
assert.deepEqual(fenced.map(b=>b.type),['heading','pre','p']);assert.deepEqual(parseNotes('> 미확인\n> 확인 필요'),[{type:'quote',content:[{text:'미확인'},{text:' '},{text:'확인 필요'}]}]);assert.equal(fenced[1].text,'{\n  "a": 1\n}');}
console.log('Update notes: headings, paragraphs, lists, fenced code, bold/code/link inlines, literal markup passed');
