import type {
  CycleInfo,
  ForestNode,
  ForestSymbolNode,
  ForestTerminalNode,
} from './types';

export interface LaidNode {
  id: number;
  x: number;
  y: number;
  kind: ForestNode['kind'];
  label: string;
  range: [number, number];
  width: number;
  height: number;
}

export interface LaidEdge {
  id: string;
  from: number; // packed
  to: number; // symbol/terminal
  cyclic: boolean;
  label: string;
}

export interface ForestLayout {
  nodes: Map<number, LaidNode>;
  edges: LaidEdge[];
  width: number;
  height: number;
}

const COL = 170;
const ROW = 120;
const PACKED_GAP = 30;
const TOP = 70;

/**
 * 共享森林的确定性二维布局：
 * 横坐标按跨度中点 (start+end)/2，纵坐标按跨度长度（越长越靠上），
 * 同跨度多符号按声明次序分泳道；packed 备选菱形排在所属符号下方。
 * 环边由 cycles 信息显式标红虚线，不改变有限布局。
 */
export function computeLayout(
  forestNodes: ForestNode[],
  tokenCount: number,
  cycles: CycleInfo[],
  symbolOrder: Map<string, number>,
): ForestLayout {
  const positions = new Map<number, LaidNode>();
  const n = tokenCount;

  const cyclicEdgeKeys = new Set<string>();
  for (const c of cycles) {
    for (let k = 0; k < c.packedPath.length; k++) {
      const pid = c.packedPath[k] as number;
      const target = c.symbolPath[k + 1];
      if (target !== undefined) cyclicEdgeKeys.add(`${pid}>${target}`);
    }
  }

  // 1. 符号/终结节点：按 (长度, 起点) 分桶
  const buckets = new Map<string, (ForestSymbolNode | ForestTerminalNode)[]>();
  for (const node of forestNodes) {
    if (node.kind === 'packed') continue;
    const key = `${node.start}|${node.end}`;
    const list = buckets.get(key);
    if (list) list.push(node);
    else buckets.set(key, [node]);
  }

  for (const [key, list] of buckets) {
    const [s, e] = key.split('|').map(Number) as [number, number];
    const length = e - s;
    const ordered = [...list].sort((a, b) => {
      const an = a.kind === 'symbol' ? symbolOrder.get(a.symbol) ?? 999 : 1000;
      const bn = b.kind === 'symbol' ? symbolOrder.get(b.symbol) ?? 999 : 1000;
      return an - bn;
    });
    ordered.forEach((node, lane) => {
      const center = (s + e) / 2;
      const x = center * COL + (lane - (ordered.length - 1) / 2) * 116 + 40;
      const y = TOP + (n - length) * ROW + lane * 8;
      const label =
        node.kind === 'symbol'
          ? `${node.symbol}[${node.start},${node.end})`
          : `“${(node as ForestTerminalNode).value}” #${(node as ForestTerminalNode).tokenIndex}`;
      positions.set(node.id, {
        id: node.id,
        x,
        y,
        kind: node.kind,
        label,
        range: [node.start, node.end],
        width: node.kind === 'symbol' ? 104 : 84,
        height: 40,
      });
    });
  }

  // 2. packed 节点：排在所属符号节点下方，按备选序号水平散开
  const edges: LaidEdge[] = [];
  for (const node of forestNodes) {
    if (node.kind !== 'packed') continue;
    const owner = forestNodes[node.ownerSymbolId] as ForestSymbolNode;
    const ownerPos = positions.get(node.ownerSymbolId);
    if (!ownerPos) continue;
    const altIndex = owner.alternatives.indexOf(node.id);
    const altCount = owner.alternatives.length;
    const x = ownerPos.x + (altIndex - (altCount - 1) / 2) * PACKED_GAP;
    const y = ownerPos.y + 62;
    positions.set(node.id, {
      id: node.id,
      x,
      y,
      kind: 'packed',
      label: node.productionId,
      range: [owner.start, owner.end],
      width: 64,
      height: 26,
    });
    for (const cid of node.children) {
      edges.push({
        id: `${node.id}>${cid}`,
        from: node.id,
        to: cid,
        cyclic: cyclicEdgeKeys.has(`${node.id}>${cid}`) || (node.cyclic && cid === node.ownerSymbolId),
        label: node.productionId,
      });
    }
  }

  let maxX = 600;
  let maxY = 400;
  for (const p of positions.values()) {
    maxX = Math.max(maxX, p.x + 140);
    maxY = Math.max(maxY, p.y + 120);
  }
  return { nodes: positions, edges, width: maxX, height: maxY };
}
