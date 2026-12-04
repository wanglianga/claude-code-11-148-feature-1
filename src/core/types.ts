// 核心数据类型：文法、输入记号、共享推导森林（SPPF 风格）、解析结果

export type RHSItem =
  | { kind: 'nt'; name: string }
  | { kind: 't'; value: string }; // 单个 Unicode 标量

export interface Production {
  /** 稳定编号：显式 #id 优先，否则按源行生成 L<行号> */
  id: string;
  lhs: string;
  rhs: RHSItem[]; // 空数组表示空串产生式
  sourceLine: number; // 1 起
  sourceText: string;
  explicitId: boolean;
}

export interface Grammar {
  nonterminals: string[]; // 声明顺序
  startSymbol: string;
  productions: Production[]; // 源顺序
  productionsByNT: Map<string, Production[]>;
}

export interface CompileDiagnostic {
  line: number; // 1 起，0 表示全局
  severity: 'error' | 'warning';
  message: string;
}

export interface CompiledGrammar {
  grammar: Grammar | null;
  diagnostics: CompileDiagnostic[];
  eligible: boolean;
  draftVersion: number;
}

export interface InputToken {
  index: number; // 标量序号 0..n-1
  scalar: string; // 单个 Unicode 标量（UTF-16 下 1 或 2 个码元）
  codePoint: number;
  utf16Start: number; // 原 JS 字符串中的半开偏移
  utf16End: number;
}

export type TokenizeResult =
  | { ok: true; tokens: InputToken[] }
  | { ok: false; error: { message: string; utf16Offset: number } };

// ---- 共享推导森林节点 ----

export interface ForestSymbolNode {
  kind: 'symbol';
  id: number;
  symbol: string;
  start: number; // 标量下标半开区间 [start, end)
  end: number;
  alternatives: number[]; // packed 节点 id
}

export interface ForestTerminalNode {
  kind: 'terminal';
  id: number;
  value: string;
  tokenIndex: number;
  start: number;
  end: number;
}

export interface ForestPackedNode {
  kind: 'packed';
  id: number;
  ownerSymbolId: number; // 所属符号节点
  productionId: string;
  /** 分裂点：RHS 相邻项之间的边界下标，长度 = rhs 长度 - 1 */
  split: number[];
  children: number[]; // 子节点 id（符号/终结），与 RHS 同序
  cyclic: boolean; // 直接回到所属符号节点的环边
  zeroSpan: boolean; // 整树覆盖零长度
}

export type ForestNode = ForestSymbolNode | ForestTerminalNode | ForestPackedNode;

export interface ParseFailure {
  productionId: string;
  start: number;
  end: number;
  rhsIndex: number; // 首个无法继续的右侧位置（rhs.length 表示分裂枚举穷尽仍无整跨覆盖）
  message: string;
}

export interface CycleInfo {
  /** 环上的符号节点 id 序列（首尾相同节点 id 闭合） */
  symbolPath: number[];
  /** 对应的 packed 节点 id 序列，与 symbolPath 前 n-1 项配对 */
  packedPath: number[];
  description: string;
}

export interface CoverageCell {
  start: number;
  end: number;
  symbols: string[]; // 该跨度上已完成的非终结符
}

export interface ParseStats {
  budgetUsed: number;
  budgetLimit: number; // 0 表示不限
  spanAttempts: number;
  closureRounds: number;
  predictEvents: number;
  completeEvents: number;
  symbolNodes: number;
  packedNodes: number;
  terminalNodes: number;
  failuresTruncated: boolean;
}

export type ParseStatus =
  | 'idle'
  | 'running'
  | 'complete'
  | 'incomplete' // 预算用尽：仅表示未完成，绝不表示拒绝
  | 'cancelled';

export interface DerivationResult {
  status: ParseStatus;
  nodes: ForestNode[];
  rootId: number | null; // 起始符 [0,n] 符号节点
  accepted: boolean; // 完整接受整个输入
  finiteTreeCount: bigint;
  finiteTreeCountCapped: boolean;
  infiniteDerivations: boolean;
  cycles: CycleInfo[];
  failures: ParseFailure[];
  coverage: CoverageCell[];
  stats: ParseStats;
  tokenCount: number;
  events: StepEvent[];
}

export interface StepEvent {
  seq: number;
  kind:
    | 'span-start'
    | 'closure-round'
    | 'predict'
    | 'complete'
    | 'failure'
    | 'span-done'
    | 'budget'
    | 'cancelled'
    | 'done';
  start?: number;
  end?: number;
  round?: number;
  productionId?: string;
  symbolNodeId?: number;
  packedNodeId?: number;
  failure?: ParseFailure;
  message?: string;
}
