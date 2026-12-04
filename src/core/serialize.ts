import type { DerivationResult, Grammar, Production, RHSItem } from './types';
import { compileGrammar } from './compiler';
import { tokenizeScalars } from './tokens';
import { ForestParser } from './parser';
import { computeFiniteInfo, unrankTree, selectTreeByPath, type TreeExtraction } from './tree';

export const PROJECT_FORMAT = 'grammar-forest-workbench/project';
export const PROJECT_FORMAT_VERSION = 1;

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  formatVersion: number;
  name: string;
  draft: string;
  input: string;
  exportedAt: string;
}

export interface TreeExportFile {
  format: 'grammar-forest-workbench/tree';
  formatVersion: 1;
  projectName: string;
  grammarDraft: string;
  input: string;
  rank: string; // bigint 以字符串保存
  selectionPath: TreeExtraction['path'];
  leaves: TreeExtraction['leaves'];
  reconstructed: string;
  reconstructMatchesRoot: boolean;
  exportedAt: string;
}

// ---- bigint 安全的 JSON 编解码 ----

export function safeStringify(value: unknown, indent = 2): string {
  return JSON.stringify(
    value,
    (_key, v) => (typeof v === 'bigint' ? { __bigint: v.toString() } : v),
    indent,
  );
}

export function safeParse(text: string): unknown {
  return JSON.parse(text, (_key, v) =>
    v && typeof v === 'object' && typeof v.__bigint === 'string'
      ? BigInt(v.__bigint)
      : v,
  );
}

export function buildProjectFile(name: string, draft: string, input: string, nowIso: string): ProjectFile {
  return {
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_FORMAT_VERSION,
    name,
    draft,
    input,
    exportedAt: nowIso,
  };
}

/** 读回工程文件：只校验结构，森林由调用方重算，绝不复用旧结果 */
export function parseProjectFile(data: unknown): { ok: true; file: ProjectFile } | { ok: false; error: string } {
  if (!data || typeof data !== 'object') return { ok: false, error: '工程文件不是 JSON 对象' };
  const f = data as Partial<ProjectFile>;
  if (f.format !== PROJECT_FORMAT) {
    return { ok: false, error: `格式标识不匹配：${String(f.format)}` };
  }
  if (typeof f.draft !== 'string' || typeof f.input !== 'string') {
    return { ok: false, error: '工程文件缺少 draft / input 文本字段' };
  }
  return {
    ok: true,
    file: {
      format: PROJECT_FORMAT,
      formatVersion: f.formatVersion ?? PROJECT_FORMAT_VERSION,
      name: typeof f.name === 'string' ? f.name : '导入的实验',
      draft: f.draft,
      input: f.input,
      exportedAt: typeof f.exportedAt === 'string' ? f.exportedAt : '',
    },
  };
}

// ---- 文法快照（仅用于 IndexedDB 内的运行留档，工程交换仍以 draft 文本为准）----

interface RHSItemDTO { k: 'nt' | 't'; v: string }
interface ProductionDTO { id: string; lhs: string; rhs: RHSItemDTO[]; sourceLine: number; sourceText: string; explicitId: boolean }
export interface GrammarSnapshot {
  nonterminals: string[];
  startSymbol: string;
  productions: ProductionDTO[];
  draftVersion: number;
  draftFingerprint: string;
}

function rhsToDTO(rhs: RHSItem[]): RHSItemDTO[] {
  return rhs.map((i) => (i.kind === 'nt' ? { k: 'nt' as const, v: i.name } : { k: 't' as const, v: i.value }));
}

function dtoToRHS(dto: RHSItemDTO[]): RHSItem[] {
  return dto.map((i) => (i.k === 'nt' ? { kind: 'nt' as const, name: i.v } : { kind: 't' as const, value: i.v }));
}

/** 规则身份指纹：显式编号 + 行号编号 + 内容，改任何一条规则都会变 */
export function grammarFingerprint(draft: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < draft.length; i++) {
    const ch = draft.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (x: number) => (x >>> 0).toString(16).padStart(8, '0');
  return hex(h1) + hex(h2);
}

export function snapshotGrammar(grammar: Grammar, draftVersion: number, draft: string): GrammarSnapshot {
  return {
    nonterminals: [...grammar.nonterminals],
    startSymbol: grammar.startSymbol,
    productions: grammar.productions.map((p) => ({
      id: p.id,
      lhs: p.lhs,
      rhs: rhsToDTO(p.rhs),
      sourceLine: p.sourceLine,
      sourceText: p.sourceText,
      explicitId: p.explicitId,
    })),
    draftVersion,
    draftFingerprint: grammarFingerprint(draft),
  };
}

export function restoreGrammar(snap: GrammarSnapshot): Grammar {
  const productions: Production[] = snap.productions.map((p) => ({
    id: p.id,
    lhs: p.lhs,
    rhs: dtoToRHS(p.rhs),
    sourceLine: p.sourceLine,
    sourceText: p.sourceText,
    explicitId: p.explicitId,
  }));
  const byNT = new Map<string, Production[]>();
  for (const nt of snap.nonterminals) byNT.set(nt, []);
  for (const p of productions) byNT.get(p.lhs)?.push(p);
  return { nonterminals: [...snap.nonterminals], startSymbol: snap.startSymbol, productions, productionsByNT: byNT };
}

/** 校验快照与当前 draft 的规则身份是否仍然一致 */
export function snapshotMatchesDraft(snap: GrammarSnapshot, draft: string): boolean {
  return snap.draftFingerprint === grammarFingerprint(draft);
}

// ---- 运行结果快照（IndexedDB 留档；bigint 已安全编码）----

export interface StoredRun {
  id: string;
  experimentId: string;
  createdAt: string;
  draftVersion: number;
  inputVersion: number;
  draftSnapshot: string; // 本次运行绑定的文法稿文本
  inputSnapshot: string; // 旧任务自带输入快照，永不回填新文本
  grammarSnapshot: GrammarSnapshot;
  result: DerivationResult;
}

// ---- 树导出 ----

export function buildTreeExport(
  projectName: string,
  draft: string,
  input: string,
  extraction: TreeExtraction,
  rank: bigint,
  nowIso: string,
): TreeExportFile {
  return {
    format: 'grammar-forest-workbench/tree',
    formatVersion: 1,
    projectName,
    grammarDraft: draft,
    input,
    rank: rank.toString(),
    selectionPath: extraction.path,
    leaves: extraction.leaves,
    reconstructed: extraction.reconstructed,
    reconstructMatchesRoot: extraction.reconstructMatchesRoot,
    exportedAt: nowIso,
  };
}

/** 从工程文件重算森林并按导出文件中的选择路径还原同一棵树 */
export function recomputeTreeFromExport(
  treeFile: TreeExportFile,
): { ok: true; extraction: TreeExtraction } | { ok: false; error: string } {
  const compiled = compileGrammar(treeFile.grammarDraft, 0);
  if (!compiled.eligible || !compiled.grammar) {
    return { ok: false, error: '导出文件附带的文法已无法编译：' + compiled.diagnostics.map((d) => d.message).join('；') };
  }
  const tz = tokenizeScalars(treeFile.input);
  if (!tz.ok) return { ok: false, error: '导出文件附带的输入无法分词：' + tz.error.message };
  const result = new ForestParser(compiled.grammar, tz.tokens).runToEnd();
  if (result.rootId === null) return { ok: false, error: '重算后不存在起始根节点，无法还原树' };
  const info = computeFiniteInfo(result.nodes);
  const choices = new Map<number, number>();
  for (const step of treeFile.selectionPath) choices.set(step.symbolNodeId, step.alternativeIndex);
  const extraction = selectTreeByPath(result.rootId, result.nodes, choices, info, tz.tokens);
  if (extraction.reconstructed !== treeFile.reconstructed) {
    return { ok: false, error: '重算还原的叶子串与导出记录不一致' };
  }
  return { ok: true, extraction };
}

/** 便捷：按秩直接展开（用于当前会话内切换树） */
export function unrankFromResult(
  result: DerivationResult,
  tokens: Parameters<typeof unrankTree>[4],
  rank: bigint,
): TreeExtraction {
  const info = computeFiniteInfo(result.nodes);
  if (result.rootId === null) throw new Error('无根节点');
  return unrankTree(result.rootId, result.nodes, rank, info, tokens);
}
