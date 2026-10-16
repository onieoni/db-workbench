"""Structure editor SQL (sql-completion.js alterSql) is exact and every generated statement passes the DDL policy."""
import json
import shutil
import subprocess
import unittest
from pathlib import Path
from dbworkbench.sql_policy import analyze

SCRIPT=Path(__file__).resolve().parents[1]/'dbworkbench/static/sql-completion.js'
def alter(engine,table,draft):
    code='const S=require(process.argv[1]);const [e,t,d]=JSON.parse(process.argv[2]);console.log(JSON.stringify(S.alterSql(e,t,d)))'
    out=subprocess.run(['node','-e',code,str(SCRIPT),json.dumps([engine,table,draft])],capture_output=True,text=True,check=True)
    return json.loads(out.stdout)

def column(c,**change):
    base={'original':c['name'],'name':c['name'],'type':c.get('columnType') or c['type'],'nullable':c['nullable'],'default':'' if c['default'] in (None,'NULL') else c['default'],'comment':c.get('comment',''),'drop':False}
    return {**base,**change}

@unittest.skipUnless(shutil.which('node'),'node is required')
class TableAlter(unittest.TestCase):
    maria={'schema':'main','name':'orders','primaryKey':['id'],'columns':[
        {'name':'id','type':'int','columnType':'int(11)','nullable':False,'default':None,'extra':'auto_increment','comment':''},
        {'name':'title','type':'varchar','columnType':'varchar(50)','nullable':True,'default':'NULL','characterSet':'utf8mb4','collation':'utf8mb4_bin','extra':'','comment':'제목'},
        {'name':'updated','type':'datetime','columnType':'datetime','nullable':True,'default':'current_timestamp()','extra':'on update current_timestamp()','comment':''},
        {'name':'old','type':'int','columnType':'int(11)','nullable':True,'default':'NULL','extra':'','comment':''}],
        'indexes':[{'index_name':'PRIMARY','column_name':'id','non_unique':0},{'index_name':'ix_title','column_name':'title','non_unique':1}]}

    def test_unchanged_draft_has_no_sql(self):
        r=alter('mariadb',self.maria,{'name':'orders','columns':[column(c) for c in self.maria['columns']],'indexes':[{'original':'ix_title','name':'ix_title','columns':['title'],'drop':False}]})
        self.assertEqual(r,{'statements':[],'errors':[]})

    def test_mariadb_changes_keep_existing_attributes_and_pass_policy(self):
        id_,title,updated,old=self.maria['columns']
        draft={'name':'orders2','columns':[column(id_,type='bigint'),column(title,name='subject',type='varchar(100)',nullable=False,default="''",comment="it's"),
                column(updated),column(old,drop=True),{'original':None,'name':'note','type':'text','nullable':True,'default':'','comment':'메모','drop':False}],
               'indexes':[{'original':'ix_title','name':'ix_title','columns':['title'],'drop':True},{'original':None,'name':'ix_subject','columns':['subject','id'],'unique':True,'drop':False}]}
        r=alter('mariadb',self.maria,draft)
        self.assertEqual(r['statements'],[
            'ALTER TABLE `main`.`orders` DROP INDEX `ix_title`',
            'ALTER TABLE `main`.`orders` DROP COLUMN `old`',
            'ALTER TABLE `main`.`orders` RENAME COLUMN `title` TO `subject`',
            'ALTER TABLE `main`.`orders` MODIFY COLUMN `id` bigint NOT NULL AUTO_INCREMENT',
            "ALTER TABLE `main`.`orders` MODIFY COLUMN `subject` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '' COMMENT 'it''s'",
            "ALTER TABLE `main`.`orders` ADD COLUMN `note` text NULL COMMENT '메모'",
            'CREATE UNIQUE INDEX `ix_subject` ON `main`.`orders` (`subject`, `id`)',
            'ALTER TABLE `main`.`orders` RENAME TO `main`.`orders2`'])
        for sql in r['statements']:self.assertEqual(analyze(sql,'mariadb',['main'])['kind'],'ddl',sql)
        # Only the comment of `updated` changes: ON UPDATE survives the MODIFY.
        r=alter('mariadb',self.maria,{'name':'orders','columns':[column(id_),column(title),column(updated,comment='수정 시각'),column(old)],'indexes':[]})
        self.assertEqual(r['statements'],["ALTER TABLE `main`.`orders` MODIFY COLUMN `updated` datetime NULL DEFAULT current_timestamp() ON UPDATE current_timestamp() COMMENT '수정 시각'"])
        analyze(r['statements'][0],'mariadb',['main'])

    def test_postgres_uses_alter_column_and_comment_on(self):
        table={'schema':'app','name':'items','columns':[{'name':'code','type':'character varying','columnType':'character varying(32)','nullable':False,'default':"'x'::character varying",'comment':''},
               {'name':'qty','type':'integer','columnType':'integer','nullable':True,'default':None,'comment':'수량'}],
               'indexes':[{'index_name':'items_pkey','indexdef':'CREATE UNIQUE INDEX items_pkey ON app.items USING btree (code)'},{'index_name':'ix_qty','indexdef':'CREATE INDEX ix_qty ON app.items USING btree (qty)'}]}
        code,qty=table['columns']
        r=alter('postgres',table,{'name':'goods','columns':[column(code,type='varchar(64)',default=''),column(qty,nullable=False,default='0',comment='')],
                                  'indexes':[{'original':'ix_qty','name':'ix_qty','columns':['qty'],'drop':True}]})
        self.assertEqual(r['statements'],['DROP INDEX "app"."ix_qty"',
            'ALTER TABLE "app"."items" ALTER COLUMN "code" TYPE varchar(64)','ALTER TABLE "app"."items" ALTER COLUMN "code" DROP DEFAULT',
            'ALTER TABLE "app"."items" ALTER COLUMN "qty" SET NOT NULL','ALTER TABLE "app"."items" ALTER COLUMN "qty" SET DEFAULT 0',
            'COMMENT ON COLUMN "app"."items"."qty" IS \'\'','ALTER TABLE "app"."items" RENAME TO "goods"'])
        for sql in r['statements']:self.assertEqual(analyze(sql,'postgres',['app'])['kind'],'ddl',sql)

    def test_errors_block_sql(self):
        id_=self.maria['columns'][0]
        r=alter('mariadb',self.maria,{'name':'orders','columns':[column(id_),{'original':None,'name':'id','type':'','nullable':True,'default':'','comment':'','drop':False}],'indexes':[]})
        self.assertEqual(r['statements'],[]);self.assertTrue(any('중복' in e for e in r['errors']));self.assertTrue(any('타입' in e for e in r['errors']))

if __name__=='__main__':unittest.main()
