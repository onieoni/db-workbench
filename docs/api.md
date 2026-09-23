# HTTP API (all JSON, errors {error:string})
All API calls use header X-DB-Workbench: 1. POST requests send application/json. GET /api/state returns {connections:[],providers:{codex:bool,claude:bool},defaultSource:string}. Password excluded from GETs.
Connection fields: id (generated), name, company, project, environment (development/staging/production), engine (mariadb/postgres), host, port, database, allowedSchemas (array, MariaDB default database must be included; PostgreSQL defaults public), user, password (write only, omitted retains), savePassword (bool), allowWrites (bool), tls (disable/verify), caFile, sourceRoot, sourcePaths (array of relative paths), ssh:{enabled,host,port,user,keyFile}.
POST /api/connections body connection -> saved connection. DELETE /api/connections/:id removes config/local data, never remote DB/source.
GET /api/connections/:id -> {connection,notes:[{id,title,body}],sources:{files:[],changed:[],removed:[],indexedAt},schema:{tables:[],collectedAt},messages:[],history:[]}
POST /api/connections/:id/test {} -> {ok:true,version:string}
POST /api/connections/:id/schema {} -> schema object; tables [{schema,name,columns:[{name,type,nullable,default}],primaryKey:[],foreignKeys:[],indexes:[]}]
POST /api/connections/:id/sources {} -> {files:[{path,hash}],changed:[],removed:[],indexedAt}
POST /api/connections/:id/notes {title,body,id?} -> saved note
POST /api/connections/:id/chat {question,provider:'codex'|'claude'} -> {message:{role:'assistant',text,sql,kind,sources:[]},result?:{columns:[],rows:[[]],truncated:bool,rowCount:int}}
POST /api/connections/:id/query {sql} -> {columns,rows,truncated,rowCount}
POST /api/connections/:id/preview {sql} -> {token,sql,kind,columns,rows,rowCount,expiresAt (ISO UTC),notice}
POST /api/connections/:id/confirm {token} -> {affectedRows:int}
POST /api/connections/:id/clear-chat {} -> {ok:true}
Chat runs SELECT automatically after validation. Writes return proposal; preview/confirm are UI actions. Long CLI calls may take 180s; UI shows busy. Read result rows not sent back to models. Source folder default only suggested, never attached to all new connections automatically.

Successful execution may include auditWarning if final local history persistence failed. Confirm records pending intent before any write, and a post-commit history error must not become a failed-commit response.
