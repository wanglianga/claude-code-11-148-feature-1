// 一般文法最小编辑修复（grammar-guided minimum edit repair）
//
// 目标：给定冻结基础文法 Grammar 与原文（Unicode 标量序列），求到文法语言
// （起始符产生的任一整串）的最少编辑数，编辑操作仅允许：
//   - 插入一个 Unicode 标量（字符只能取本文法终结符全集 Σ，按产生式源顺序、
//     右侧顺序首次出现的次序为“终结符声明次序”）
//   - 删除一个原文标量
//   - 替换一个原文标量为 Σ 中的一个标量
// 每种操作代价 1；保留代价 0；交换不是操作。
//
// 算法不是枚举少量例句，也不是把文法降成有界正则：
//   1) 标量最小代价 DP：在有限状态 (非终结符 A, 输入区间 [i,j)) 上做 min-plus
//      不动点松弛。产生式右部用一个“对齐匹配器”递归枚举：任意 RHS 位置都可先
//      删除若干原文码点；终结符可对齐（保留/替换）或插入；非终结符子项引用
//      已驻留的区间单元。递归/空推导环以非负代价松弛到不动点，绝不展开循环树。
//   2) 以精确最小距离 δ 为界，在同一有限图上枚举“可观测修复签名”
//      （代价向量 + 输出串 + 规范化脚本），每个签名只保留 (产生式应用数最少、
//      规则身份/分裂序最优) 的一棵有限修复树；零代价环的重复展开因签名相同、
//      树更大而被丢弃。
//   3) 裁决键（在真正最少编辑数不被牺牲的前提下）：
//      (cost, 偏好计数1, 偏好计数2, 输出串按终结符声明次序的字典序,
//       有限树产生式应用数, 规则身份与分裂序的先序序列, 脚本签名)。
//      insert-first: (ins, del)；delete-first: (del, ins)。
//   4) 独立校验：重放脚本核算代价与输出，再把输出交给冻结基础解析器 ForestParser
//      做整串接受核验并展开第 0 棵有限树比对逐叶还原；两者皆过才 verified。
//
// 三种“无解/未完”必须区分：
//   - language-empty：起始符在文法结构上无任何有限推导（语言为空），对任意 k 无解；
//   - none-within-k：标量 DP 已到不动点，δ 精确且 δ > k，所有 cost≤k 路径被排除；
//   - search-budget/cancelled：计算预算/取消使枚举未穷尽，只保候选并标未证最优，
//     绝不能把“没找到”说成“不可能”。

import { ForestParser } from './parser';
import { computeFiniteInfo, unrankTree } from './tree';
import { tokenizeScalars } from './tokens';
import type { Grammar, InputToken } from './types';

export type RepairPreference = 'insert-first' | 'delete-first';

export type RepairStatus =
  | 'optimal' // 已精确求出 δ≤k，赢家按偏好裁决且枚举完整
  | 'none-within-k' // δ 精确且 δ>k：上限 k 内无修复（已穷尽）
  | 'language-empty' // 起始符无有限推导：语言为空，与 k 无关的证明无解
  | 'search-budget' // 计算预算/轮数/片段上限耗尽：仅候选，最优性未证
  | 'cancelled' // 用户取消：保留已得候选
  | 'invalid-input'; // 输入含孤立代理项等，无法按标量修复

export type RepairOpKind = 'keep' | 'insert' | 'delete' | 'replace';

export interface RepairStep {
  seq: number;
  op: RepairOpKind;
  /**
   * 输入类操作（keep/replace/delete）：被消费原文标量的序号 i（0..n-1）。
   * insert：插入间隙位置 gap（0=首部，n=末尾），表示位于原 #gap-1 与 #gap 之间。
   */
  anchorIndex: number;
  sourceScalar?: string;
  sourceCodePoint?: number;
  outputScalar?: string;
  outputCodePoint?: number;
  /** 按原码点锚定的中文解释，供界面逐步呈现 */
  label: string;
}

export interface RepairTreeNode {
  kind: 'nt' | 'term';
  symbol: string | null;
  productionId: string | null;
  ruleOrder: number;
  /** RHS 相邻项边界处的输入游标（绝对标量下标），长度 = RHS 长度 - 1 */
  split: number[];
  /** 该子树内产生式应用数 */
  apps: number;
  children: RepairTreeNode[];
  terminalValue: string | null;
  origin: 'keep' | 'replace' | 'insert' | null;
  inputIndex: number | null;
}

export interface RepairVerification {
  ok: boolean;
  replayMatches: boolean;
  costMatches: boolean;
  parserAccepted: boolean;
  treeReconstructs: boolean;
  recomputedCost: number;
  errors: string[];
}

export interface RepairCandidate {
  id: string;
  cost: number;
  inserts: number;
  deletes: number;
  replaces: number;
  keeps: number;
  output: string;
  outputScalars: string[];
  script: RepairStep[];
  tree: RepairTreeNode;
  productionApplications: number;
  /** 裁决用：输出串的终结符声明次序秩序列 */
  outRanks: number[];
  /** 裁决用：先序规则节点令牌序列，每个令牌 = [规则源序, ...分裂游标] */
  ruleKey: number[][];
  scriptSignature: string;
  verified: boolean;
  verification: RepairVerification | null;
  /** 是否满足用户 k（cost<=k） */
  withinK: boolean;
  /** 该候选所属代价是否为已证明的全局最小 δ */
  provenOptimal: boolean;
}

export interface RepairProof {
  scalarProven: boolean;
  enumerationComplete: boolean;
  rounds: number;
  generated: number;
  truncated: boolean;
  languageNonEmpty: boolean;
}

export interface RepairBinding {
  grammarFingerprint: string;
  inputFingerprint: string;
  k: number;
  preference: RepairPreference;
}

export interface RepairResult {
  status: RepairStatus;
  message: string;
  k: number;
  preference: RepairPreference;
  inputScalarCount: number;
  alphabet: string[];
  /** 到整个文法语言的精确最少编辑数 δ；语言为空/未证时为 null */
  distance: number | null;
  /** 按本次偏好排序后的 δ 最优候选（已按输出串去重并限量） */
  candidates: RepairCandidate[];
  /** 本次偏好下的裁决赢家（candidates[0] 的未去重等价最优） */
  primary: RepairCandidate | null;
  /** 另一偏好（少插优先 ↔ 少删优先）下的最优候选 */
  alternative: RepairCandidate | null;
  /** δ>k 时的 δ 最优参考修复（超出上限） */
  nearest: RepairCandidate | null;
  proof: RepairProof;
  binding: RepairBinding;
}

export interface RepairCancelToken {
  cancelled: boolean;
}

export interface RepairOptions {
  cancel?: RepairCancelToken;
  maxRounds?: number;
  maxFragments?: number;
  maxFragsPerState?: number;
  candidateLimit?: number;
  /** 是否对每个候选跑基础解析器独立核验（默认 true） */
  verify?: boolean;
  /** 由调用方提供的文法指纹（通常是 grammarFingerprint(draft)），缺省用内容哈希 */
  grammarFingerprint?: string;
}

// ---- 内部表示 ----

interface Vec {
  cost: number;
  ins: number;
  del: number;
}

const V_KEEP: Vec = { cost: 0, ins: 0, del: 0 };
const V_INSERT: Vec = { cost: 1, ins: 1, del: 0 };
const V_DELETE: Vec = { cost: 1, ins: 0, del: 1 };
const V_REPLACE: Vec = { cost: 1, ins: 0, del: 0 };

function addVec(a: Vec, b: Vec): Vec {
  return { cost: a.cost + b.cost, ins: a.ins + b.ins, del: a.del + b.del };
}

interface RawStep {
  op: RepairOpKind;
  anchor: number;
  source?: string;
  sourceCp?: number;
  output?: string;
  outputCp?: number;
}

interface RawTree {
  symbol: string | null;
  prodOrder: number | null;
  prodId: string | null;
  split: number[];
  children: RawTree[];
  apps: number;
  key: number[][];
  terminal?: { value: string; origin: 'keep' | 'replace' | 'insert'; inputIndex?: number };
}

interface Way {
  sig: string;
  vec: Vec;
  output: string;
  outRanks: number[];
  rawSteps: RawStep[];
  tree: RawTree;
}

interface Frag {
  vec: Vec;
  output: string;
  ranks: number[];
  steps: RawStep[];
  rhsChildren: RawTree[];
  bounds: number[];
}

const EMPTY_FRAG: Frag = {
  vec: V_KEEP,
  output: '',
  ranks: [],
  steps: [],
  rhsChildren: [],
  bounds: [],
};

const DEFAULT_MAX_ROUNDS = 200;
const DEFAULT_CANDIDATE_LIMIT = 12;
/** 独立核验时交给基础解析器的匹配调用预算（宽松上限，防止超大歧义输入拖死界面） */
const VERIFY_PARSER_BUDGET = 1_000_000;

function cellKey(nt: string, i: number, j: number): string {
  return `${nt}|${i}|${j}`;
}

/** 终结符全集：按文法产生式源顺序、RHS 顺序首次出现去重（“终结符声明次序”） */
export function terminalAlphabet(grammar: Grammar): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const p of grammar.productions) {
    for (const item of p.rhs) {
      if (item.kind === 't' && !seen.has(item.value)) {
        seen.add(item.value);
        order.push(item.value);
      }
    }
  }
  return order;
}

/** 结构性可推导性：哪些非终结符存在至少一棵有限推导树（不动点） */
export function productiveNonterminals(grammar: Grammar): Set<string> {
  const ok = new Set<string>();
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of grammar.productions) {
      if (ok.has(p.lhs)) continue;
      const derivable = p.rhs.every((it) => it.kind === 't' || ok.has(it.name));
      if (derivable) {
        ok.add(p.lhs);
        changed = true;
      }
    }
  }
  return ok;
}

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function cpHex(cp: number): string {
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

function describeStep(r: RawStep, tokens: InputToken[], n: number): string {
  const at = (i: number): InputToken | undefined => tokens[i];
  if (r.op === 'keep') {
    const t = at(r.anchor);
    return `保留原文码点 #${r.anchor}「${r.source ?? ''}」（${cpHex(r.sourceCp ?? t?.codePoint ?? 0)}）：与文法终结符一致，零代价`;
  }
  if (r.op === 'delete') {
    const t = at(r.anchor);
    return `删除原文码点 #${r.anchor}「${r.source ?? ''}」（${cpHex(r.sourceCp ?? t?.codePoint ?? 0)}）：该码点不进入修复串，代价 1`;
  }
  if (r.op === 'replace') {
    return `替换原文码点 #${r.anchor}「${r.source ?? ''}」（${cpHex(r.sourceCp ?? 0)}）为文法终结符「${r.output ?? ''}」（${cpHex(r.outputCp ?? 0)}），代价 1`;
  }
  // insert：anchor 是间隙 gap
  const g = r.anchor;
  const out = `「${r.output ?? ''}」（${cpHex(r.outputCp ?? 0)}）`;
  if (g <= 0) return `在原文首部（#0 之前）插入终结符${out}，代价 1`;
  if (g >= n) {
    const last = at(n - 1);
    return `在原文末尾（#${n - 1}「${last?.scalar ?? ''}」之后）插入终结符${out}，代价 1`;
  }
  const prev = at(g - 1);
  const next = at(g);
  return `在原文 #${g - 1}「${prev?.scalar ?? ''}」（${cpHex(prev?.codePoint ?? 0)}）与 #${g}「${next?.scalar ?? ''}」（${cpHex(next?.codePoint ?? 0)}）之间插入终结符${out}，代价 1`;
}

function finalizeSteps(raw: RawStep[], tokens: InputToken[], n: number): RepairStep[] {
  return raw.map((r, seq) => ({
    seq,
    op: r.op,
    anchorIndex: r.anchor,
    sourceScalar: r.source,
    sourceCodePoint: r.sourceCp,
    outputScalar: r.output,
    outputCodePoint: r.outputCp,
    label: describeStep(r, tokens, n),
  }));
}

function terminalLeaf(value: string, origin: 'keep' | 'replace' | 'insert', inputIndex?: number): RawTree {
  return {
    symbol: null,
    prodOrder: null,
    prodId: null,
    split: [],
    children: [],
    apps: 0,
    key: [],
    terminal: { value, origin, inputIndex },
  };
}

function flattenKeys(children: RawTree[]): number[][] {
  const out: number[][] = [];
  for (const c of children) out.push(...c.key);
  return out;
}

function makeNodeTree(
  symbol: string,
  prodOrder: number,
  prodId: string,
  split: number[],
  children: RawTree[],
): RawTree {
  const apps = 1 + children.reduce((sum, c) => sum + c.apps, 0);
  return {
    symbol,
    prodOrder,
    prodId,
    split,
    children,
    apps,
    key: [[prodOrder, ...split], ...flattenKeys(children)],
  };
}

function treeBetter(a: RawTree, b: RawTree): boolean {
  if (a.apps !== b.apps) return a.apps < b.apps;
  return compareNodeKey(a.key, b.key) < 0;
}

function compareNumArray(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  }
  return a.length - b.length;
}

function compareNodeKey(a: number[][], b: number[][]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const c = compareNumArray(a[i] as number[], b[i] as number[]);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

interface RankKeyLike {
  cost: number;
  inserts: number;
  deletes: number;
  outRanks: number[];
  productionApplications: number;
  ruleKey: number[][];
  scriptSignature: string;
}

/** 完整裁决键比较（小者优先）。cost 必须已由调用方限定为全局最小 δ。 */
export function compareRepairKeys(a: RankKeyLike, b: RankKeyLike, pref: RepairPreference): number {
  if (a.cost !== b.cost) return a.cost - b.cost;
  const fa = pref === 'insert-first' ? a.inserts : a.deletes;
  const fb = pref === 'insert-first' ? b.inserts : b.deletes;
  if (fa !== fb) return fa - fb;
  const sa = pref === 'insert-first' ? a.deletes : a.inserts;
  const sb = pref === 'insert-first' ? b.deletes : b.inserts;
  if (sa !== sb) return sa - sb;
  const oc = compareNumArray(a.outRanks, b.outRanks);
  if (oc !== 0) return oc;
  if (a.productionApplications !== b.productionApplications) {
    return a.productionApplications - b.productionApplications;
  }
  const rk = compareNodeKey(a.ruleKey, b.ruleKey);
  if (rk !== 0) return rk;
  return a.scriptSignature < b.scriptSignature ? -1 : a.scriptSignature > b.scriptSignature ? 1 : 0;
}

// ---- 阶段 1：双偏好标量向量不动点 DP（精确 δ 与每格最优计数向量）----

interface CellVecs {
  ins: Vec; // 按 (cost, ins, del) 字典序最优（少插优先）
  del: Vec; // 按 (cost, del, ins) 字典序最优（少删优先）
}

function compareVec(a: Vec, b: Vec, pref: RepairPreference): number {
  if (a.cost !== b.cost) return a.cost - b.cost;
  const fa = pref === 'insert-first' ? a.ins : a.del;
  const fb = pref === 'insert-first' ? b.ins : b.del;
  if (fa !== fb) return fa - fb;
  const sa = pref === 'insert-first' ? a.del : a.ins;
  const sb = pref === 'insert-first' ? b.del : b.ins;
  return sa - sb;
}

function sameVec(a: Vec, b: Vec): boolean {
  return a.cost === b.cost && a.ins === b.ins && a.del === b.del;
}

function betterCellVecs(cur: CellVecs | null, cand: CellVecs): CellVecs {
  if (!cur) return { ins: { ...cand.ins }, del: { ...cand.del } };
  return {
    ins: compareVec(cand.ins, cur.ins, 'insert-first') < 0 ? { ...cand.ins } : { ...cur.ins },
    del: compareVec(cand.del, cur.del, 'delete-first') < 0 ? { ...cand.del } : { ...cur.del },
  };
}

/**
 * 一条产生式在 [s,e) 上的最优计数向量（两种偏好各一份）。
 * 对齐匹配器与方式枚举同一结构：任意 RHS 位置可先删原文码点；终结符可
 * 保留/替换/插入；非终结符子项引用区间单元的最优向量。向量加法对字典序
 * 比较是保序的（同加一个向量不改变先后），故子问题取各自最优即可。
 */
function productionBestVectors(
  prod: Grammar['productions'][number],
  s: number,
  e: number,
  scalars: string[],
  getCell: (nt: string, i: number, j: number) => CellVecs | undefined,
): CellVecs {
  const rhs = prod.rhs;
  const cache = new Map<string, CellVecs>();
  const INF_VEC: Vec = { cost: Infinity, ins: 0, del: 0 };

  const combineStep = (step: Vec, tail: CellVecs): CellVecs => ({
    ins: addVec(step, tail.ins),
    del: addVec(step, tail.del),
  });
  const combineNT = (child: CellVecs, tail: CellVecs): CellVecs => ({
    ins: addVec(child.ins, tail.ins),
    del: addVec(child.del, tail.del),
  });

  const mv = (q: number, p: number): CellVecs => {
    const ck = `${q}|${p}`;
    const cached = cache.get(ck);
    if (cached !== undefined) return cached;
    let best: CellVecs | null = null;
    const consider = (cv: CellVecs) => {
      best = betterCellVecs(best, cv);
    };

    // 删除当前原文码点（任意 RHS 位置之前都可跳过输入）
    if (p < e) consider(combineStep(V_DELETE, mv(q, p + 1)));

    if (q === rhs.length) {
      if (p === e) consider({ ins: { ...V_KEEP }, del: { ...V_KEEP } });
    } else {
      const item = rhs[q] as Grammar['productions'][number]['rhs'][number];
      if (item.kind === 't') {
        const t = item.value;
        if (p < e) {
          const step = scalars[p] === t ? V_KEEP : V_REPLACE;
          consider(combineStep(step, mv(q + 1, p + 1)));
        }
        // 插入终结符（字符只来自文法 Σ），不移动原文游标
        consider(combineStep(V_INSERT, mv(q + 1, p)));
      } else {
        const name = item.name;
        for (let pp = p; pp <= e; pp++) {
          const cv = getCell(name, p, pp);
          if (!cv) continue;
          consider(combineNT(cv, mv(q + 1, pp)));
        }
      }
    }

    const result = best ?? { ins: { ...INF_VEC }, del: { ...INF_VEC } };
    cache.set(ck, result);
    return result;
  };
  return mv(0, s);
}

/** 对全部 (非终结符, 区间) 单元做 min-plus 字典序不动点松弛，并复核不动点 */
function computeVectorMaps(
  grammar: Grammar,
  scalars: string[],
  n: number,
  maxRounds: number,
  cancel?: RepairCancelToken,
): { vecs: Map<string, CellVecs>; proven: boolean; rounds: number; cancelled: boolean } {
  const vecs = new Map<string, CellVecs>();
  const getCell = (nt: string, i: number, j: number): CellVecs | undefined =>
    vecs.get(cellKey(nt, i, j));

  const relaxPass = (): boolean => {
    let changed = false;
    for (let len = 0; len <= n; len++) {
      for (let s = 0; s + len <= n; s++) {
        const e = s + len;
        for (const nt of grammar.nonterminals) {
          let best = getCell(nt, s, e) ?? null;
          for (const prod of grammar.productionsByNT.get(nt) ?? []) {
            const pv = productionBestVectors(prod, s, e, scalars, getCell);
            if (!Number.isFinite(pv.ins.cost)) continue;
            const merged = betterCellVecs(best, pv);
            if (
              best === null ||
              compareVec(merged.ins, best.ins, 'insert-first') < 0 ||
              compareVec(merged.del, best.del, 'delete-first') < 0
            ) {
              changed = true;
            }
            best = merged;
          }
          if (best) vecs.set(cellKey(nt, s, e), best);
        }
      }
    }
    return changed;
  };

  let rounds = 0;
  let cancelled = false;
  let stable = false;
  for (rounds = 1; rounds <= maxRounds; rounds++) {
    if (cancel?.cancelled) {
      cancelled = true;
      break;
    }
    const changed = relaxPass();
    if (!changed) {
      stable = true;
      break;
    }
  }

  // 不动点复核：再来一轮，任何单元还能字典序下降即未收敛
  let proven = stable && !cancelled;
  if (proven) {
    const before = vecs.size;
    const changed = relaxPass();
    if (changed || vecs.size !== before) proven = false;
  }
  return { vecs, proven, rounds, cancelled };
}

// ---- 阶段 2：在“本偏好最优计数向量”约束下枚举有限修复签名 ----

const MAX_CELL_WAYS = 48;
const DEFAULT_PLANNER_FRAGMENTS = 120_000;
const DEFAULT_PLANNER_FRAGS_PER_STATE = 128;

function compareWayKey(a: Way, b: Way, pref: RepairPreference): number {
  return compareRepairKeys(
    {
      cost: a.vec.cost,
      inserts: a.vec.ins,
      deletes: a.vec.del,
      outRanks: a.outRanks,
      productionApplications: a.tree.apps,
      ruleKey: a.tree.key,
      scriptSignature: a.sig,
    },
    {
      cost: b.vec.cost,
      inserts: b.vec.ins,
      deletes: b.vec.del,
      outRanks: b.outRanks,
      productionApplications: b.tree.apps,
      ruleKey: b.tree.key,
      scriptSignature: b.sig,
    },
    pref,
  );
}

/**
 * 闭包规划器：每个单元只保留“计数向量等于阶段 1 该格最优向量”的可观测签名；
 * 同一签名只保留 (产生式应用数最少、规则身份/分裂序最优) 的一棵有限树。
 * 零代价环的重复展开与 ε/单位链循环因签名相同、树更大而被去重丢弃，
 * 因此不会把循环树展开成无限文本。
 */
class RepairPlanner {
  private readonly grammar: Grammar;
  private readonly scalars: string[];
  private readonly tokens: InputToken[];
  private readonly n: number;
  private readonly rankOf: Map<string, number>;
  private readonly prodOrderById: Map<string, number>;
  private readonly mode: RepairPreference;
  private readonly targets: Map<string, Vec>;
  /** 代价窗口 δ：只有最优代价 ≤ δ 的单元可能出现在 δ 最优根树中 */
  private readonly costWindow: number;
  private readonly maxFragments: number;
  private readonly maxFragsPerState: number;
  private readonly maxRounds: number;
  private readonly cancel?: RepairCancelToken;

  readonly cells = new Map<string, Map<string, Way>>();
  generated = 0;
  truncated = false;
  cellCapped = false;
  cancelled = false;
  rounds = 0;

  constructor(
    grammar: Grammar,
    tokens: InputToken[],
    mode: RepairPreference,
    targets: Map<string, Vec>,
    costWindow: number,
    opts: RepairOptions,
  ) {
    this.grammar = grammar;
    this.tokens = tokens;
    this.scalars = tokens.map((t) => t.scalar);
    this.n = tokens.length;
    this.mode = mode;
    this.targets = targets;
    this.costWindow = costWindow;
    this.rankOf = new Map(terminalAlphabet(grammar).map((t, i) => [t, i]));
    this.prodOrderById = new Map(grammar.productions.map((p, i) => [p.id, i]));
    this.maxFragments = opts.maxFragments ?? DEFAULT_PLANNER_FRAGMENTS;
    this.maxFragsPerState = opts.maxFragsPerState ?? DEFAULT_PLANNER_FRAGS_PER_STATE;
    this.maxRounds = opts.maxRounds ?? DEFAULT_MAX_ROUNDS;
    this.cancel = opts.cancel;
  }

  cell(nt: string, i: number, j: number): Map<string, Way> {
    const k = cellKey(nt, i, j);
    let m = this.cells.get(k);
    if (!m) {
      m = new Map();
      this.cells.set(k, m);
    }
    return m;
  }

  rootWays(start: string, n: number): Way[] {
    return [...(this.cells.get(cellKey(start, 0, n))?.values() ?? [])];
  }

  private noteFragment(): boolean {
    this.generated += 1;
    if (this.generated > this.maxFragments) {
      this.truncated = true;
      return false;
    }
    return true;
  }

  /** 枚举一条产生式在区间 [s,e) 上的全部有限对齐片段 */
  private enumerateProduction(
    prod: Grammar['productions'][number],
    prodOrder: number,
    s: number,
    e: number,
  ): Way[] {
    const rhs = prod.rhs;
    const cache = new Map<string, Frag[]>();
    // 该格在本偏好下的最优代价：完整产生式方式必须恰好等于目标向量；
    // 任一后缀片段的代价都不超过完整代价（其余前缀贡献非负），据此剪枝安全
    const targetCost = this.targets.get(cellKey(prod.lhs, s, e))?.cost ?? Infinity;

    const rawDelete = (p: number): RawStep => ({
      op: 'delete',
      anchor: p,
      source: this.scalars[p],
      sourceCp: this.tokens[p]?.codePoint,
    });
    const rawInsert = (gap: number, t: string): RawStep => ({
      op: 'insert',
      anchor: gap,
      output: t,
      outputCp: cpOf(t),
    });

    const match = (q: number, p: number): Frag[] => {
      const ck = `${q}|${p}`;
      const cached = cache.get(ck);
      if (cached !== undefined) return cached;
      const res: Frag[] = [];
      const push = (f: Frag) => {
        if (f.vec.cost > targetCost) return;
        if (res.length >= this.maxFragsPerState) {
          this.truncated = true;
          return;
        }
        if (!this.noteFragment()) return;
        res.push(f);
      };

      // 分支 A：处理第 q 个 RHS 项前删除原文码点 p
      if (p < e) {
        const step = rawDelete(p);
        for (const tail of match(q, p + 1)) {
          push({
            vec: addVec(tail.vec, V_DELETE),
            output: tail.output,
            ranks: tail.ranks,
            steps: [step, ...tail.steps],
            rhsChildren: tail.rhsChildren,
            bounds: tail.bounds,
          });
        }
      }

      if (q === rhs.length) {
        if (p === e) push(EMPTY_FRAG);
      } else {
        const item = rhs[q] as Grammar['productions'][number]['rhs'][number];
        if (item.kind === 't') {
          const t = item.value;
          const rank = this.rankOf.get(t);
          // 分支 B1：终结符对齐原文码点 p（保留/替换）
          if (p < e) {
            const x = this.scalars[p] as string;
            const same = x === t;
            const step: RawStep = {
              op: same ? 'keep' : 'replace',
              anchor: p,
              source: x,
              sourceCp: this.tokens[p]?.codePoint,
              output: t,
              outputCp: cpOf(t),
            };
            const leaf = terminalLeaf(t, same ? 'keep' : 'replace', p);
            const v = same ? V_KEEP : V_REPLACE;
            for (const tail of match(q + 1, p + 1)) {
              push({
                vec: addVec(v, tail.vec),
                output: t + tail.output,
                ranks: rank === undefined ? tail.ranks : [rank, ...tail.ranks],
                steps: [step, ...tail.steps],
                rhsChildren: [leaf, ...tail.rhsChildren],
                bounds: [p + 1, ...tail.bounds],
              });
            }
          }
          // 分支 B2：插入终结符 t（不消费原文），间隙为当前游标 p
          {
            const step = rawInsert(p, t);
            const leaf = terminalLeaf(t, 'insert');
            for (const tail of match(q + 1, p)) {
              push({
                vec: addVec(V_INSERT, tail.vec),
                output: t + tail.output,
                ranks: rank === undefined ? tail.ranks : [rank, ...tail.ranks],
                steps: [step, ...tail.steps],
                rhsChildren: [leaf, ...tail.rhsChildren],
                bounds: [p, ...tail.bounds],
              });
            }
          }
        } else {
          const name = item.name;
          // 分支 C：非终结符子项覆盖 [p,pp)，引用闭包中已驻留的目标最优签名
          for (let pp = p; pp <= e; pp++) {
            const childMap = this.cells.get(cellKey(name, p, pp));
            if (!childMap) continue;
            for (const cw of childMap.values()) {
              for (const tail of match(q + 1, pp)) {
                push({
                  vec: addVec(cw.vec, tail.vec),
                  output: cw.output + tail.output,
                  ranks: [...cw.outRanks, ...tail.ranks],
                  steps: [...cw.rawSteps, ...tail.steps],
                  rhsChildren: [cw.tree, ...tail.rhsChildren],
                  bounds: [pp, ...tail.bounds],
                });
              }
            }
          }
        }
      }

      cache.set(ck, res);
      return res;
    };

    const frags = match(0, s);
    const rlen = rhs.length;
    const ways: Way[] = [];
    for (const f of frags) {
      const split = f.bounds.slice(0, Math.max(0, rlen - 1));
      const tree = makeNodeTree(prod.lhs, prodOrder, prod.id, split, f.rhsChildren);
      ways.push({
        sig: signatureOf(f.vec, f.output, f.steps),
        vec: f.vec,
        output: f.output,
        outRanks: f.ranks,
        rawSteps: f.steps,
        tree,
      });
    }
    return ways;
  }

  private merge(nt: string, s: number, e: number, ways: Way[]): number {
    const key = cellKey(nt, s, e);
    const target = this.targets.get(key);
    const m = this.cell(nt, s, e);
    let changed = 0;
    for (const w of ways) {
      // 只保留该格在本偏好下的最优计数向量，保证下游组合不引入更差代价
      if (target && !sameVec(w.vec, target)) continue;
      const existing = m.get(w.sig);
      if (!existing) {
        m.set(w.sig, w);
        changed += 1;
      } else if (treeBetter(w.tree, existing.tree)) {
        m.set(w.sig, w);
        changed += 1;
      }
    }
    if (m.size > MAX_CELL_WAYS) {
      const sorted = [...m.values()].sort((a, b) => compareWayKey(a, b, this.mode));
      const keep = new Set(sorted.slice(0, MAX_CELL_WAYS).map((w) => w.sig));
      for (const sig of [...m.keys()]) {
        if (!keep.has(sig)) m.delete(sig);
      }
      this.cellCapped = true;
    }
    return changed;
  }

  run(): { complete: boolean; rounds: number } {
    let complete = true;
    for (this.rounds = 1; this.rounds <= this.maxRounds; this.rounds++) {
      if (this.cancel?.cancelled) {
        this.cancelled = true;
        complete = false;
        break;
      }
      let changed = 0;
      for (let len = 0; len <= this.n; len++) {
        for (let s = 0; s + len <= this.n; s++) {
          const e = s + len;
          for (const nt of this.grammar.nonterminals) {
            // 代价窗口外的单元不可能参与 δ 最优根树，直接跳过
            const target = this.targets.get(cellKey(nt, s, e));
            if (!target || target.cost > this.costWindow) continue;
            const prods = this.grammar.productionsByNT.get(nt) ?? [];
            for (const prod of prods) {
              const order = this.prodOrderById.get(prod.id) ?? 0;
              const ways = this.enumerateProduction(prod, order, s, e);
              changed += this.merge(nt, s, e, ways);
              if (this.truncated) break;
            }
            if (this.truncated) break;
          }
          if (this.truncated) break;
        }
        if (this.truncated) break;
      }
      if (this.truncated) {
        complete = false;
        break;
      }
      if (changed === 0) break;
    }
    if (this.rounds > this.maxRounds && !this.truncated) complete = false;
    if (this.cellCapped) complete = false;
    return { complete, rounds: this.rounds };
  }
}

function cpOf(scalar: string): number {
  const r = tokenizeScalars(scalar);
  return r.ok && r.tokens[0] ? r.tokens[0].codePoint : scalar.charCodeAt(0);
}

function stepSignature(r: RawStep): string {
  const out = r.output ?? '';
  return `${r.op[0]}${r.anchor}:${out}`;
}

function signatureOf(vec: Vec, output: string, steps: RawStep[]): string {
  return `${vec.cost},${vec.ins},${vec.del}|${output}|${steps.map(stepSignature).join('>')}`;
}

// ---- 脚本重放与独立核验（交给基础解析器）----

export interface ReplayResult {
  ok: boolean;
  error?: string;
  output: string;
  cost: number;
  inserts: number;
  deletes: number;
  replaces: number;
  keeps: number;
}

/** 按规范化脚本语义重放：insert 按间隙分组，输入类操作按标量序号锚定 */
export function replayRepairScript(input: string, script: RepairStep[]): ReplayResult {
  const tz = tokenizeScalars(input);
  if (!tz.ok) {
    return { ok: false, error: tz.error.message, output: '', cost: 0, inserts: 0, deletes: 0, replaces: 0, keeps: 0 };
  }
  const xs = tz.tokens.map((t) => t.scalar);
  const n = xs.length;
  const insertsAt = new Map<number, RepairStep[]>();
  const opAt = new Map<number, RepairStep>();
  let inserts = 0;
  let deletes = 0;
  let replaces = 0;
  let keeps = 0;
  let cost = 0;
  for (const s of script) {
    if (s.op === 'insert') {
      const g = Math.max(0, Math.min(n, s.anchorIndex));
      const arr = insertsAt.get(g);
      if (arr) arr.push(s);
      else insertsAt.set(g, [s]);
      inserts += 1;
      cost += 1;
    } else {
      if (s.anchorIndex < 0 || s.anchorIndex >= n) {
        return { ok: false, error: `脚本步骤锚点越界：${s.op} @${s.anchorIndex}`, output: '', cost, inserts, deletes, replaces, keeps };
      }
      opAt.set(s.anchorIndex, s);
      if (s.op === 'delete') {
        deletes += 1;
        cost += 1;
      } else if (s.op === 'replace') {
        replaces += 1;
        cost += 1;
      } else {
        keeps += 1;
      }
    }
  }
  const out: string[] = [];
  const flushInserts = (g: number) => {
    for (const s of insertsAt.get(g) ?? []) out.push(s.outputScalar ?? '');
  };
  flushInserts(0);
  for (let i = 0; i < n; i++) {
    const st = opAt.get(i);
    if (!st || st.op === 'keep') {
      out.push(xs[i] as string);
    } else if (st.op === 'replace') {
      out.push(st.outputScalar ?? '');
    }
    // delete：不产出
    flushInserts(i + 1);
  }
  const output = out.join('');
  return { ok: true, output, cost, inserts, deletes, replaces, keeps };
}

function treeToPublic(t: RawTree): RepairTreeNode {
  if (!t.terminal) {
    return {
      kind: 'nt',
      symbol: t.symbol,
      productionId: t.prodId,
      ruleOrder: t.prodOrder ?? -1,
      split: [...t.split],
      apps: t.apps,
      children: t.children.map(treeToPublic),
      terminalValue: null,
      origin: null,
      inputIndex: null,
    };
  }
  return {
    kind: 'term',
    symbol: null,
    productionId: null,
    ruleOrder: -1,
    split: [],
    apps: 0,
    children: [],
    terminalValue: t.terminal.value,
    origin: t.terminal.origin,
    inputIndex: t.terminal.inputIndex ?? null,
  };
}

/**
 * 独立核验：重放脚本 → 比对输出/代价 → 用冻结基础 ForestParser 整串接受 →
 * 展开第 0 棵有限树并比对逐叶还原。任一环节失败即 ok=false。
 */
export function verifyRepairCandidate(
  grammar: Grammar,
  input: string,
  candidate: Pick<RepairCandidate, 'output' | 'cost' | 'script' | 'inserts' | 'deletes' | 'replaces'>,
): RepairVerification {
  const errors: string[] = [];
  const replay = replayRepairScript(input, candidate.script);
  if (!replay.ok) {
    return {
      ok: false,
      replayMatches: false,
      costMatches: false,
      parserAccepted: false,
      treeReconstructs: false,
      recomputedCost: replay.cost,
      errors: [replay.error ?? '脚本重放失败'],
    };
  }
  const replayMatches = replay.output === candidate.output;
  if (!replayMatches) {
    errors.push(`重放输出 "${replay.output}" 与候选修复串 "${candidate.output}" 不一致`);
  }
  const costMatches =
    replay.cost === candidate.cost &&
    replay.inserts === candidate.inserts &&
    replay.deletes === candidate.deletes &&
    replay.replaces === candidate.replaces;
  if (!costMatches) {
    errors.push(
      `脚本代价核算不一致：重放 cost=${replay.cost} I=${replay.inserts} D=${replay.deletes} R=${replay.replaces}；` +
        `候选 cost=${candidate.cost} I=${candidate.inserts} D=${candidate.deletes} R=${candidate.replaces}`,
    );
  }
  // 插入/替换字符必须来自文法终结符全集
  const alphabet = new Set(terminalAlphabet(grammar));
  for (const s of candidate.script) {
    if ((s.op === 'insert' || s.op === 'replace') && s.outputScalar !== undefined && !alphabet.has(s.outputScalar)) {
      errors.push(`操作 ${s.op} 使用了文法终结符全集之外的字符 ${JSON.stringify(s.outputScalar)}`);
    }
  }

  const tz = tokenizeScalars(replay.output);
  let parserAccepted = false;
  let treeReconstructs = false;
  if (!tz.ok) {
    errors.push('修复串无法按 Unicode 标量分词：' + tz.error.message);
  } else {
    // 独立核验用基础解析器；给一个宽松但有限的计算预算，超长/高度歧义输出下
    // 若预算尽则 status=incomplete，核验不放行（绝不把未算完当接受）
    const parser = new ForestParser(grammar, tz.tokens, { budgetLimit: VERIFY_PARSER_BUDGET });
    const result = parser.runToEnd();
    parserAccepted = result.accepted && result.status === 'complete' && result.rootId !== null;
    if (!parserAccepted) {
      errors.push(
        result.status === 'incomplete'
          ? '基础解析器在核验预算内未算完（incomplete），不能据此确认修复'
          : '基础解析器未整串接受修复串（accepted=false）',
      );
    } else if (result.rootId !== null && result.finiteTreeCount > 0n) {
      try {
        const info = computeFiniteInfo(result.nodes);
        const extraction = unrankTree(result.rootId, result.nodes, 0n, info, tz.tokens);
        treeReconstructs = extraction.reconstructed === replay.output;
        if (!treeReconstructs) {
          errors.push(`基础解析器首棵有限树逐叶还原 "${extraction.reconstructed}" 与修复串不一致`);
        }
      } catch (e) {
        errors.push('基础解析器有限树展开失败：' + (e instanceof Error ? e.message : String(e)));
      }
    } else {
      errors.push('基础解析器虽接受但没有可展开的有限树');
    }
  }

  return {
    ok: replayMatches && costMatches && parserAccepted && treeReconstructs && errors.length === 0,
    replayMatches,
    costMatches,
    parserAccepted,
    treeReconstructs,
    recomputedCost: replay.cost,
    errors,
  };
}

function toCandidate(
  w: Way,
  tokens: InputToken[],
  n: number,
  k: number,
  delta: number,
  index: number,
): RepairCandidate {
  const script = finalizeSteps(w.rawSteps, tokens, n);
  const publicTree = treeToPublic(w.tree);
  return {
    id: `r${index}-${fnv1a(w.sig)}`,
    cost: w.vec.cost,
    inserts: w.vec.ins,
    deletes: w.vec.del,
    replaces: countReplaces(w.rawSteps),
    keeps: countKeeps(w.rawSteps),
    output: w.output,
    outputScalars: Array.from(w.output),
    script,
    tree: publicTree,
    productionApplications: w.tree.apps,
    outRanks: [...w.outRanks],
    ruleKey: w.tree.key.map((t) => [...t]),
    scriptSignature: w.sig,
    verified: false,
    verification: null,
    withinK: w.vec.cost <= k,
    provenOptimal: w.vec.cost === delta,
  };
}

/** 对最终要返回的候选执行独立核验（脚本重放 + 基础解析器整串接受） */
function attachVerification(cands: RepairCandidate[], grammar: Grammar, input: string): void {
  for (const c of cands) {
    c.verification = verifyRepairCandidate(grammar, input, c);
    c.verified = c.verification.ok;
  }
}

function countReplaces(steps: RawStep[]): number {
  return steps.filter((s) => s.op === 'replace').length;
}
function countKeeps(steps: RawStep[]): number {
  return steps.filter((s) => s.op === 'keep').length;
}

function rankCandidates(cands: RepairCandidate[], pref: RepairPreference): RepairCandidate[] {
  return [...cands].sort((a, b) => compareRepairKeys(a, b, pref));
}

/** 供界面在不重算的情况下切换偏好后重新排序同一批已证明最优候选 */
export function rankRepairCandidates(cands: RepairCandidate[], pref: RepairPreference): RepairCandidate[] {
  return rankCandidates(cands, pref);
}

function dedupeByOutput(cands: RepairCandidate[], limit: number): RepairCandidate[] {
  const seen = new Set<string>();
  const out: RepairCandidate[] = [];
  for (const c of cands) {
    if (seen.has(c.output)) continue;
    seen.add(c.output);
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

function inputFingerprint(input: string): string {
  return fnv1a(input);
}

function grammarContentFingerprint(grammar: Grammar): string {
  // 与 grammarFingerprint(draft) 不同源时的兜底：规则身份+右部内容
  const parts = grammar.productions.map((p) => `${p.id}@${p.sourceLine}:${p.sourceText}`);
  return fnv1a(grammar.startSymbol + '|' + grammar.nonterminals.join(',') + '|' + parts.join('||'));
}

function emptyResult(init: Partial<RepairResult> & { status: RepairStatus; message: string }): RepairResult {
  return {
    k: 0,
    preference: 'insert-first',
    inputScalarCount: 0,
    alphabet: [],
    distance: null,
    candidates: [],
    primary: null,
    alternative: null,
    nearest: null,
    proof: { scalarProven: false, enumerationComplete: false, rounds: 0, generated: 0, truncated: false, languageNonEmpty: true },
    binding: { grammarFingerprint: '', inputFingerprint: '', k: 0, preference: 'insert-first' },
    ...init,
  };
}

/**
 * 主入口：计算 grammar 下 input 到文法语言的 k 上限内最小编辑修复。
 * 纯同步计算（内部为有限图 DP/闭包），可选 cancel 令牌与工作预算。
 */
export function computeRepair(
  grammar: Grammar,
  input: string,
  k: number,
  preference: RepairPreference,
  options: RepairOptions = {},
): RepairResult {
  const kk = Number.isFinite(k) ? Math.max(0, Math.floor(k)) : 0;
  const pref: RepairPreference = preference === 'delete-first' ? 'delete-first' : 'insert-first';
  const fingerprint = options.grammarFingerprint ?? grammarContentFingerprint(grammar);
  const binding: RepairBinding = {
    grammarFingerprint: fingerprint,
    inputFingerprint: inputFingerprint(input),
    k: kk,
    preference: pref,
  };

  const tz = tokenizeScalars(input);
  if (!tz.ok) {
    return emptyResult({
      status: 'invalid-input',
      message: `输入含无法分词的 Unicode 代理项，修复按标量进行故无法启动：${tz.error.message}`,
      k: kk,
      preference: pref,
      binding,
      alphabet: terminalAlphabet(grammar),
    });
  }
  const tokens = tz.tokens;
  const n = tokens.length;
  const scalars = tokens.map((t) => t.scalar);
  const alphabet = terminalAlphabet(grammar);
  const languageNonEmpty = productiveNonterminals(grammar).has(grammar.startSymbol);

  const base = {
    k: kk,
    preference: pref,
    inputScalarCount: n,
    alphabet,
    binding,
  };

  if (options.cancel?.cancelled) {
    return emptyResult({
      ...base,
      status: 'cancelled',
      message: '修复计算在启动前已被取消。',
      proof: { scalarProven: false, enumerationComplete: false, rounds: 0, generated: 0, truncated: false, languageNonEmpty },
    });
  }

  // 阶段 1：双偏好向量不动点 DP（精确 δ，及每格在两种偏好下的最优计数向量）
  const vector = computeVectorMaps(
    grammar,
    scalars,
    n,
    options.maxRounds ?? DEFAULT_MAX_ROUNDS,
    options.cancel,
  );
  const rootVecs = vector.vecs.get(cellKey(grammar.startSymbol, 0, n));
  const delta = rootVecs ? rootVecs.ins.cost : Infinity;

  if (vector.cancelled) {
    return emptyResult({
      ...base,
      status: 'cancelled',
      message: '修复计算被取消：已保留取消前的图状态（本次未生成候选）。',
      proof: {
        scalarProven: false,
        enumerationComplete: false,
        rounds: vector.rounds,
        generated: 0,
        truncated: false,
        languageNonEmpty,
      },
      distance: Number.isFinite(delta) ? delta : null,
    });
  }

  // 语言为空：结构性证明，与 k / 预算无关
  if (!languageNonEmpty || !Number.isFinite(delta)) {
    return emptyResult({
      ...base,
      status: 'language-empty',
      distance: null,
      message:
        `起始符 ${grammar.startSymbol} 在当前文法中没有任何有限推导树（语言为空）：` +
        `无论 k 多大、编辑多少次，都不存在能被该文法整串接受的修复串。` +
        `这是由产生式依赖不动点给出的证明，不是搜索预算未完。`,
      proof: {
        scalarProven: vector.proven,
        enumerationComplete: true,
        rounds: vector.rounds,
        generated: 0,
        truncated: false,
        languageNonEmpty: false,
      },
    });
  }

  const verifyEnabled = options.verify !== false;
  const limit = options.candidateLimit ?? DEFAULT_CANDIDATE_LIMIT;
  const verifySet = (list: RepairCandidate[]): void => {
    if (verifyEnabled) attachVerification(list, grammar, input);
  };

  const targetMapFor = (mode: RepairPreference): Map<string, Vec> => {
    const m = new Map<string, Vec>();
    for (const [key, cv] of vector.vecs) m.set(key, mode === 'insert-first' ? cv.ins : cv.del);
    return m;
  };

  /** 用某偏好的目标向量运行受限规划器（代价窗口 δ），返回按该偏好裁决排序的候选 */
  const planMode = (mode: RepairPreference) => {
    const targets = targetMapFor(mode);
    const planner = new RepairPlanner(grammar, tokens, mode, targets, delta, options);
    const run = planner.run();
    const rootTarget = targets.get(cellKey(grammar.startSymbol, 0, n));
    const ways = planner
      .rootWays(grammar.startSymbol, n)
      .filter((w) => (rootTarget ? sameVec(w.vec, rootTarget) : w.vec.cost === delta));
    const cands = rankCandidates(
      ways.map((w, i) => toCandidate(w, tokens, n, kk, delta, i)),
      mode,
    );
    return { planner, run, cands };
  };

  const altPref: RepairPreference = pref === 'insert-first' ? 'delete-first' : 'insert-first';

  // 标量向量 DP 未收敛（安全轮数兜底）：尽力规划并保候选，标未证最优
  if (!vector.proven) {
    const planned = planMode(pref);
    const display = dedupeByOutput(planned.cands, limit);
    verifySet(display);
    return emptyResult({
      ...base,
      status: planned.planner.cancelled ? 'cancelled' : 'search-budget',
      message: planned.planner.cancelled
        ? '修复计算被取消，保留已得到的候选；其最优性未证明。'
        : '向量不动点未在安全轮数内收敛或候选规划触达工作上限：保留已找到的候选并标记“未证最优”，不能据此宣称上限内无修复。',
      distance: delta,
      candidates: display,
      primary: planned.cands[0] ?? null,
      alternative: null,
      nearest: null,
      proof: {
        scalarProven: false,
        enumerationComplete: planned.run.complete && !planned.planner.truncated,
        rounds: planned.planner.rounds,
        generated: planned.planner.generated,
        truncated: planned.planner.truncated || planned.planner.cellCapped,
        languageNonEmpty,
      },
    });
  }

  if (delta <= kk) {
    // 阶段 2：分别按两种偏好的最优计数向量规划；合并两个哲学的最优集合，
    // 使界面切换偏好时能在同一真实候选池上重新裁决（不会只剩单一偏好的子集）
    const planned = planMode(pref);
    const plannedAlt = planMode(altPref);
    const primary = planned.cands[0] ?? null;
    const altWinner = plannedAlt.cands[0] ?? null;

    const unionById = new Map<string, RepairCandidate>();
    for (const c of [...planned.cands, ...plannedAlt.cands]) {
      const existing = unionById.get(c.id);
      if (!existing || compareRepairKeys(c, existing, pref) < 0) unionById.set(c.id, c);
    }
    const union = rankCandidates([...unionById.values()], pref);
    const display = dedupeByOutput(union, limit);

    const verifyTargets: RepairCandidate[] = [...display];
    for (const c of [primary, altWinner]) {
      if (c && !verifyTargets.includes(c)) verifyTargets.push(c);
    }
    verifySet(verifyTargets);

    const plannerIncomplete =
      planned.planner.truncated ||
      planned.planner.cellCapped ||
      !planned.run.complete ||
      plannedAlt.planner.truncated ||
      plannedAlt.planner.cellCapped ||
      !plannedAlt.run.complete;
    const cancelled = planned.planner.cancelled || plannedAlt.planner.cancelled;

    if (cancelled) {
      return emptyResult({
        ...base,
        status: 'cancelled',
        message: '修复计算被取消，保留取消前已生成的候选。',
        distance: delta,
        candidates: display,
        primary,
        alternative: altWinner,
        proof: {
          scalarProven: true,
          enumerationComplete: false,
          rounds: planned.planner.rounds,
          generated: planned.planner.generated,
          truncated: planned.planner.truncated || planned.planner.cellCapped,
          languageNonEmpty,
        },
      });
    }

    if (plannerIncomplete || union.length === 0) {
      return emptyResult({
        ...base,
        status: 'search-budget',
        message:
          union.length === 0
            ? `向量 DP 证明最小距离 δ=${delta}，但最优路规划未在预算内产出候选：结果未证完整，不能下“无修复”结论。`
            : '已找到 δ 最优候选，但规划触达工作/单元上限：候选保留并标记未证最优。',
        distance: delta,
        candidates: display,
        primary,
        alternative: altWinner,
        proof: {
          scalarProven: true,
          enumerationComplete: false,
          rounds: planned.planner.rounds,
          generated: planned.planner.generated,
          truncated: planned.planner.truncated || planned.planner.cellCapped,
          languageNonEmpty,
        },
      });
    }

    const verifiedPrimary = primary?.verified ?? false;
    return emptyResult({
      ...base,
      status: 'optimal',
      message:
        `已由文法关系精确求出到语言任一整串的最少编辑数 δ=${delta}（≤ k=${kk}）。` +
        `按“${pref === 'insert-first' ? '最少编辑后少插入优先、再少删除' : '最少编辑后少删除优先、再少插入'}”裁决；` +
        (verifiedPrimary ? '首选已通过脚本重放与基础解析器整串接受双重核验。' : '首选未通过独立核验，请查看核验错误。'),
      distance: delta,
      candidates: display,
      primary,
      alternative: altWinner,
      proof: {
        scalarProven: true,
        enumerationComplete: true,
        rounds: planned.planner.rounds,
        generated: planned.planner.generated + plannedAlt.planner.generated,
        truncated: false,
        languageNonEmpty,
      },
    });
  }

  // δ > k：向量不动点已精确排除所有 cost≤k 路径（none-within-k 结论只依赖它）；
  // 另按主偏好规划 δ 最优参考候选，规划预算受限只影响参考候选的完整度标记
  const planned = planMode(pref);
  const nearest = planned.cands[0] ?? null;
  if (nearest) attachVerification([nearest], grammar, input);
  const plannerComplete =
    planned.run.complete &&
    !planned.planner.truncated &&
    !planned.planner.cellCapped &&
    !planned.planner.cancelled;
  const provenNone = vector.proven;
  return emptyResult({
    ...base,
    status: provenNone ? 'none-within-k' : 'search-budget',
    message: provenNone
      ? `已在输入位置 × 文法推导的有限状态关系上收敛到不动点，精确全局最少编辑数 δ=${delta} > ${kk}：所有编辑数 ≤ ${kk} 的非负代价路径均被排除，因此上限 k 内不存在修复（这是排除结论，不是没找到）。把 k 提高到至少 ${delta} 可得到下列参考修复。` +
        (plannerComplete ? '' : '（参考修复的最优树规划触达预算，仅作示例，不影响上述排除结论。）')
      : `向量 DP 未在安全轮数内收敛，δ=${delta} 仅供参考：不能据此宣称 k 内无修复。`,
    distance: delta,
    candidates: [],
    primary: null,
    alternative: null,
    nearest,
    proof: {
      scalarProven: vector.proven,
      enumerationComplete: plannerComplete,
      rounds: planned.planner.rounds,
      generated: planned.planner.generated,
      truncated: planned.planner.truncated || planned.planner.cellCapped,
      languageNonEmpty,
    },
  });
}

// ---- 修复留档（IndexedDB；全部为 JSON 安全数据，无 bigint）----

export interface RepairParseBasis {
  status: string;
  accepted: boolean;
  failureCount: number;
  failures: {
    productionId: string;
    start: number;
    end: number;
    rhsIndex: number;
    message: string;
  }[];
}

export interface StoredRepair {
  id: string;
  experimentId: string;
  name: string;
  createdAt: string;
  /** 本次修复绑定的文法稿文本（恢复时按文本复位，不靠高亮位置还原） */
  draftSnapshot: string;
  /** 本次修复绑定的原错误输入文本（永久保留，不被修复串覆盖） */
  inputSnapshot: string;
  draftVersion: number;
  inputVersion: number;
  k: number;
  preference: RepairPreference;
  result: RepairResult;
  /** 修复时主解析的失败依据（若当时已运行解析） */
  parseBasis: RepairParseBasis | null;
  /** 用户确认采用后记录的新输入实验信息 */
  adopted?: { output: string; candidateId: string; experimentRecordId: string; adoptedAt: string };
}
