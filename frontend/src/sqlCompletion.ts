// The SQL helpers are shared with the current page, which loads the same file as a plain script, so they stay in
// dbworkbench/static until the cutover (plan step 9). That file has no type declarations.
// @ts-ignore TS7016
import shared from '../../dbworkbench/static/sql-completion.js';
import type {Table} from './store';

type Pairs = [string, string][];

export interface TableInfo {
  columns: {position: number; name: string; type: string; nullable: boolean; default?: string | null; primaryKey: boolean; generated?: boolean; collation?: string}[];
  indexes: {name: string; primary?: boolean; unique?: boolean; definition?: string; columns: string[]}[];
  foreignKeys: {target: string; schema: string; table: string; pairs: Pairs}[];
  referencedBy: {source: string; schema: string; table: string; pairs: Pairs}[];
}

export interface TableSql {
  qualified: string;
  count: string;
  select?: string;
  insert?: string;
  update?: string;
  delete?: string;
}

export interface Statement {
  text: string;
  from: number;
  to: number;
  selection?: boolean;
}

export const SqlCompletion = shared as {
  tableInfo(table: Table, tables: Table[] | undefined): TableInfo;
  tableSql(engine: string, table: Table): TableSql;
  buildIndex(input: {connection: unknown; schema: unknown; dialectProfile: unknown}): {keywords: string[]};
  statementAt(engine: string, text: string, start: number, end: number): Statement | null;
  statementRanges(engine: string, text: string): {from: number; to: number}[];
  quoteIdent(engine: string, name: string): string;
  sqlString(engine: string, value: unknown): string;
  editableDefault(engine: string, value: unknown): string;
  alterSql(engine: string, table: Table, draft: StructureDraft): {statements: string[]; errors: string[]};
};

// Structure editor draft: the collected columns and non-primary indexes with the user's changes.
export interface StructureColumn {original: string | null; name: string; type: string; nullable: boolean; default: string; comment: string; drop: boolean; generated?: boolean}
export interface StructureIndex {original: string | null; name: string; columns: string[]; unique: boolean; drop: boolean}
export interface StructureDraft {name: string; columns: StructureColumn[]; indexes: StructureIndex[]}
