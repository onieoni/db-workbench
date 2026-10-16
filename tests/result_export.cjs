// Result downloads: CSV quoting, exact JSON values, and an XLSX that a real ZIP/XML reader accepts.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {toCSV,toJSON,toXLSXFiles,exportBlob,copyAs}=require('../dbworkbench/static/result-grid.js');

const columns=['id','name','note','flag','meta'];
const rows=[[1,'김, "따옴표"','두 줄\r\n값',true,{a:1}],['9007199254740993',null,'',false,null],[2**60,'<&>\u0001','=SUM(A1)',null,[1,2]]];

const csv=toCSV(columns,rows);
assert.ok(csv.startsWith('﻿id,name,note,flag,meta\r\n'),'BOM and header');
assert.ok(csv.includes('1,"김, ""따옴표""","두 줄\r\n값",true,"{""a"":1}"\r\n'),'quotes, commas, newlines, objects');
assert.ok(csv.includes('9007199254740993,,,false,\r\n'),'NULL is empty; exact text kept');

const json=JSON.parse(toJSON(columns,rows));
assert.deepEqual(json[0],{id:1,name:'김, "따옴표"',note:'두 줄\r\n값',flag:true,meta:'{"a":1}'});
assert.equal(json[1].id,'9007199254740993');assert.equal(json[1].name,null);
assert.equal(typeof json[2].id,'string','unsafe integers are not emitted as lossy numbers');

assert.throws(()=>toXLSXFiles(['v'],[['x'.repeat(32768)]]),/32,767/);
assert.throws(()=>exportBlob('pdf',columns,rows),/지원하지 않는/);

// Advanced copy: header row first, NULL empty, CSV without BOM, Markdown escapes pipes/backslashes and line breaks.
const sel=[['1','a|b\\c'],['2',null],['3','두\nl,"q"']];
assert.equal(copyAs('tsv',['id','note'],sel),'id\tnote\r\n1\ta|b\\c\r\n2\t\r\n3\t"두\nl,""q"""');
assert.equal(copyAs('csv',['id','note'],sel),'id,note\r\n1,a|b\\c\r\n2,\r\n3,"두\nl,""q"""');
assert.equal(copyAs('markdown',['id','note'],sel),'| id | note |\n| --- | --- |\n| 1 | a\\|b\\\\c |\n| 2 |  |\n| 3 | 두<br>l,"q" |');
assert.throws(()=>copyAs('html',['a'],[]),/지원하지 않는/);

(async()=>{
  const file=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'dbw-export-')),'r.xlsx');
  fs.writeFileSync(file,Buffer.from(await exportBlob('xlsx',columns,rows).arrayBuffer()));
  // zipfile verifies every CRC; ElementTree rejects malformed XML (e.g. unescaped control characters).
  const out=execFileSync('python3',['-I','-c',`
import sys,zipfile,xml.etree.ElementTree as ET
z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None
for n in z.namelist():ET.fromstring(z.read(n))
ns={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
rows=ET.fromstring(z.read('xl/worksheets/sheet1.xml')).findall('.//m:row',ns)
def val(c):
  t=c.find('.//m:t',ns);v=c.find('m:v',ns)
  return (c.get('t'),t.text if t is not None else v.text)
print(sorted(z.namelist()));print([[(c.get('r'),)+val(c) for c in r] for r in rows])
`,file],{encoding:'utf8'});
  assert.ok(out.includes("'xl/worksheets/sheet1.xml'"));
  assert.ok(out.includes("('A2', None, '1')"),'numbers are numeric cells');
  assert.ok(out.includes("('B2', 'inlineStr', '김, \"따옴표\"')"),'Korean text survives');
  assert.ok(out.includes("('D2', 'b', '1')"),'booleans');
  assert.ok(out.includes("('A3', 'inlineStr', '9007199254740993')"),'exact big integer text');
  assert.ok(!out.includes("('B3'"),'NULL cells are omitted');
  assert.ok(out.includes("('B4', 'inlineStr', '<&>')"),'escaped markup, control character dropped');
  assert.ok(out.includes("('C4', 'inlineStr', '=SUM(A1)')"),'formula-like text stays a string');
  console.log('Result export: CSV quoting/BOM, exact JSON values, valid XLSX ZIP/XML, advanced copy formats passed');
})().catch(e=>{console.error(e);process.exit(1);});
