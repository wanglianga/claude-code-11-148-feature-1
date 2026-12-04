import type {
  ForestNode,
  ForestPackedNode,
  ForestSymbolNode,
  ForestTerminalNode,
  InputToken,
} from './types';

// ---- 有限性判定与有限树计数（环边不产生有限树）----

export interface FiniteInfo {
  finite: Map<number, boolean>;
  counts: Map<number, bigint>; // 每个符号/packed 节点的有限树数
  capped: boolean;
}

const CAP = 1_000_000n;

export function computeFiniteInfo(nodes: ForestNode[]): FiniteInfo {
  const finite = new Map<number, boolean>();
  const counts = new Map<number, bigint>();
  const state = new Map<number, 0 | 1 | 2>(); // 0=访问中 1=完成 2
  let capped = false;

  const visit = (id: number): bigint => {
    const node = nodes[id];
    if (!node) return 0n;
    if (node.kind === 'terminal') {
      finite.set(id, true);
      counts.set(id, 1n);
      state.set(id, 2);
      return 1n;
    }
    const st = state.get(id);
    if (st === 0) {
      // 回到栈上：环边，无有限树
      finite.set(id, false);
      return 0n;
    }
    if (st === 2) return counts.get(id) ?? 0n;
    state.set(id, 0);

    if (node.kind === 'packed') {
      let prod = 1n;
      let allFinite = true;
      for (const cid of node.children) {
        const child = nodes[cid];
        if (child && child.kind === 'symbol' && state.get(cid) === 0) {
          allFinite = false;
          prod = 0n;
          break;
        }
        const c = visit(cid);
        if (c === 0n) allFinite = false;
        prod *= c;
        if (prod > CAP) {
          capped = true;
          prod = CAP;
        }
      }
      finite.set(id, allFinite);
      counts.set(id, prod);
      state.set(id, 2);
      return prod;
    }

    // symbol
    let sum = 0n;
    let anyFinite = false;
    for (const pid of node.alternatives) {
      const c = visit(pid);
      if (finite.get(pid)) anyFinite = true;
      sum += c;
      if (sum > CAP) {
        capped = true;
        sum = CAP;
        break;
      }
    }
    finite.set(id, anyFinite);
    counts.set(id, sum);
    state.set(id, 2);
    return sum;
  };

  for (const node of nodes) {
    if (state.get(node.id) !== 2) visit(node.id);
  }
  return { finite, counts, capped };
}

// ---- 展开后的树 ----

export interface SelectedTree {
  symbol: string;
  start: number;
  end: number;
  productionId: string;
  split: number[];
  cyclic: boolean;
  children: SelectedTree[];
  terminal: { value: string; tokenIndex: number } | null;
}

export interface SelectionStep {
  symbolNodeId: number;
  symbol: string;
  range: [number, number];
  packedNodeId: number;
  productionId: string;
  split: number[];
  alternativeIndex: number; // 该符号节点下被选备选的序号
  finiteAlternativeCount: number;
}

export interface TreeExtraction {
  tree: SelectedTree;
  path: SelectionStep[];
  leaves: { tokenIndex: number; value: string }[];
  reconstructed: string;
  reconstructMatchesRoot: boolean;
}

/** 取某符号节点下可导出有限树的 packed 备选 */
export function finiteAlternatives(
  node: ForestSymbolNode,
  nodes: ForestNode[],
  info: FiniteInfo,
): { packed: ForestPackedNode; index: number }[] {
  return node.alternatives
    .map((pid, index) => ({ packed: nodes[pid] as ForestPackedNode, index }))
    .filter(({ packed }) => info.finite.get(packed.id) === true);
}

/**
 * 按秩（0 起）展开第 rank 棵有限树。秩按“深度优先、备选序号、子树混合进制”编码，
 * 与导出的选择路径一一对应。
 */
export function unrankTree(
  rootId: number,
  nodes: ForestNode[],
  rank: bigint,
  info: FiniteInfo,
  tokens: InputToken[],
): TreeExtraction {
  const path: SelectionStep[] = [];
  const leaves: { tokenIndex: number; value: string }[] = [];

  const buildSymbol = (sid: number, r: bigint): SelectedTree => {
    const snode = nodes[sid] as ForestSymbolNode;
    const alts = finiteAlternatives(snode, nodes, info);
    let cursor = r;
    let chosen: { packed: ForestPackedNode; index: number } | null = null;
    let localRank = 0n;
    for (const alt of alts) {
      const ways = info.counts.get(alt.packed.id) ?? 0n;
      if (cursor < ways) {
        chosen = alt;
        localRank = cursor;
        break;
      }
      cursor -= ways;
    }
    if (!chosen) {
      throw new RangeError(`树秩 ${r} 超出该节点有限树数量`);
    }
    const packed = chosen.packed;
    path.push({
      symbolNodeId: sid,
      symbol: snode.symbol,
      range: [snode.start, snode.end],
      packedNodeId: packed.id,
      productionId: packed.productionId,
      split: packed.split,
      alternativeIndex: chosen.index,
      finiteAlternativeCount: alts.length,
    });

    const childTrees: SelectedTree[] = [];
    // 混合进制：最后一个子树变化最快
    let remaining = localRank;
    const childCounts = packed.children.map((cid) => {
      const c = nodes[cid];
      if (c && c.kind === 'terminal') return 1n;
      return info.counts.get(cid) ?? 0n;
    });
    const childRanks: bigint[] = new Array(packed.children.length).fill(0n);
    for (let i = childCounts.length - 1; i >= 0; i--) {
      const base = childCounts[i] ?? 1n;
      childRanks[i] = base === 0n ? 0n : remaining % base;
      remaining = base === 0n ? remaining : remaining / base;
    }
    packed.children.forEach((cid, i) => {
      const child = nodes[cid];
      if (!child) return;
      if (child.kind === 'terminal') {
        const t = child as ForestTerminalNode;
        leaves.push({ tokenIndex: t.tokenIndex, value: t.value });
        childTrees.push({
          symbol: JSON.stringify(t.value),
          start: t.start,
          end: t.end,
          productionId: '(terminal)',
          split: [],
          cyclic: false,
          children: [],
          terminal: { value: t.value, tokenIndex: t.tokenIndex },
        });
      } else {
        childTrees.push(buildSymbol(cid, childRanks[i] ?? 0n));
      }
    });

    return {
      symbol: snode.symbol,
      start: snode.start,
      end: snode.end,
      productionId: packed.productionId,
      split: packed.split,
      cyclic: packed.cyclic,
      children: childTrees,
      terminal: null,
    };
  };

  const tree = buildSymbol(rootId, rank);
  const reconstructed = leaves.map((l) => l.value).join('');
  const rootNode = nodes[rootId] as ForestSymbolNode;
  const rootText = tokens
    .slice(rootNode.start, rootNode.end)
    .map((t) => t.scalar)
    .join('');
  return {
    tree,
    path,
    leaves,
    reconstructed,
    reconstructMatchesRoot: reconstructed === rootText,
  };
}

/** 显式选择路径展开：choices 指定 symbolNodeId -> 备选序号；未指定处取首个有限备选 */
export function selectTreeByPath(
  rootId: number,
  nodes: ForestNode[],
  choices: Map<number, number>,
  info: FiniteInfo,
  tokens: InputToken[],
): TreeExtraction {
  const path: SelectionStep[] = [];
  const leaves: { tokenIndex: number; value: string }[] = [];

  const build = (sid: number): SelectedTree => {
    const snode = nodes[sid] as ForestSymbolNode;
    const alts = finiteAlternatives(snode, nodes, info);
    if (alts.length === 0) {
      throw new Error(`节点 ${snode.symbol}[${snode.start},${snode.end}) 没有有限备选，无法展开有限树`);
    }
    const wanted = choices.get(sid);
    const chosen =
      wanted !== undefined
        ? (alts.find((a) => a.index === wanted) ?? alts[0]!)
        : alts[0]!;
    const packed = chosen.packed;
    path.push({
      symbolNodeId: sid,
      symbol: snode.symbol,
      range: [snode.start, snode.end],
      packedNodeId: packed.id,
      productionId: packed.productionId,
      split: packed.split,
      alternativeIndex: chosen.index,
      finiteAlternativeCount: alts.length,
    });
    const childTrees: SelectedTree[] = [];
    for (const cid of packed.children) {
      const child = nodes[cid];
      if (!child) continue;
      if (child.kind === 'terminal') {
        leaves.push({ tokenIndex: child.tokenIndex, value: child.value });
        childTrees.push({
          symbol: JSON.stringify(child.value),
          start: child.start,
          end: child.end,
          productionId: '(terminal)',
          split: [],
          cyclic: false,
          children: [],
          terminal: { value: child.value, tokenIndex: child.tokenIndex },
        });
      } else {
        childTrees.push(build(cid));
      }
    }
    return {
      symbol: snode.symbol,
      start: snode.start,
      end: snode.end,
      productionId: packed.productionId,
      split: packed.split,
      cyclic: packed.cyclic,
      children: childTrees,
      terminal: null,
    };
  };

  const tree = build(rootId);
  const reconstructed = leaves.map((l) => l.value).join('');
  const rootNode = nodes[rootId] as ForestSymbolNode;
  const rootText = tokens
    .slice(rootNode.start, rootNode.end)
    .map((t) => t.scalar)
    .join('');
  return {
    tree,
    path,
    leaves,
    reconstructed,
    reconstructMatchesRoot: reconstructed === rootText,
  };
}
