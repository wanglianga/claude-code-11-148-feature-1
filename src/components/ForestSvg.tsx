import { useMemo, useRef, useState } from 'react';
import type { DerivationResult, ForestNode, StepEvent } from '../core/types';
import { computeLayout } from '../core/layout';
import type { Highlight } from '../state/useWorkbench';
import type { TreeExtraction } from '../core/tree';

interface Props {
  nodes: ForestNode[];
  result: DerivationResult | null;
  tokenCount: number;
  symbolOrder: Map<string, number>;
  highlight: Highlight;
  extraction: TreeExtraction | null;
  onPick: (productionId: string | null, nodeId: number | null) => void;
  liveEvents: StepEvent[];
}

export function ForestSvg({
  nodes,
  result,
  tokenCount,
  symbolOrder,
  highlight,
  extraction,
  onPick,
}: Props) {
  const [scale, setScale] = useState(0.9);
  const [tx, setTx] = useState(20);
  const [ty, setTy] = useState(10);
  const drag = useRef<{ x: number; y: number; tx: number; ty: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  const layout = useMemo(
    () => computeLayout(nodes, tokenCount, result?.cycles ?? [], symbolOrder),
    [nodes, tokenCount, result, symbolOrder],
  );

  const pathNodeIds = useMemo(() => {
    const s = new Set<number>();
    if (!extraction) return s;
    const walk = (t: TreeExtraction['tree']) => {
      // tree 没有节点 id，路径表中有 symbolNodeId；packed 通过 productionId+range 匹配
      s.add(0);
      for (const c of t.children) walk(c);
    };
    walk(extraction.tree);
    for (const step of extraction.path) {
      s.add(step.symbolNodeId);
      s.add(step.packedNodeId);
    }
    return s;
  }, [extraction]);

  if (nodes.length === 0) {
    return (
      <div className="forest-wrap" style={{ display: 'grid', placeItems: 'center' }}>
        <div className="muted">
          森林为空：先让文法通过编译，再运行解析。
          <br />
          单步执行时这里会逐步出现实际驻留的符号节点、备选（菱形）与终结符。
        </div>
      </div>
    );
  }

  const onWheel = (e: React.WheelEvent) => {
    const next = Math.min(2.4, Math.max(0.25, scale * (e.deltaY < 0 ? 1.12 : 0.89)));
    setScale(next);
  };

  const onDown = (e: React.MouseEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, tx, ty };
    setDragging(true);
  };
  const onMove = (e: React.MouseEvent) => {
    if (!drag.current) return;
    setTx(drag.current.tx + (e.clientX - drag.current.x));
    setTy(drag.current.ty + (e.clientY - drag.current.y));
  };
  const onUp = () => {
    drag.current = null;
    setDragging(false);
  };

  const clickNode = (id: number) => {
    const n = nodes[id];
    if (!n) return;
    if (n.kind === 'packed') onPick(n.productionId, id);
    else if (n.kind === 'symbol') {
      // 符号节点：高亮其首个备选对应的规则
      const first = n.alternatives[0];
      const p = first !== undefined ? nodes[first] : null;
      onPick(p && p.kind === 'packed' ? p.productionId : null, id);
    } else {
      onPick(null, id);
    }
  };

  return (
    <div className="forest-wrap">
      <svg
        className={dragging ? 'dragging' : ''}
        onWheel={onWheel}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={onUp}
        onMouseLeave={onUp}
      >
        <defs>
          <marker id="arrow-cycle" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M0,0 L8,4 L0,8 z" fill="#ff7a90" />
          </marker>
        </defs>
        <g transform={`translate(${tx},${ty}) scale(${scale})`}>
          {layout.edges.map((edge) => {
            const a = layout.nodes.get(edge.from);
            const b = layout.nodes.get(edge.to);
            if (!a || !b) return null;
            const x1 = a.x;
            const y1 = a.y + 13;
            const x2 = b.x;
            const y2 = b.y - 20;
            const midX = (x1 + x2) / 2;
            const inPath = pathNodeIds.has(edge.from) && pathNodeIds.has(edge.to);
            return (
              <path
                key={edge.id}
                className={`edge ${edge.cyclic ? 'cyclic' : ''} ${inPath ? 'in-path' : ''}`}
                d={`M ${x1} ${y1} C ${midX} ${y1 + 26}, ${midX} ${y2 - 26}, ${x2} ${y2}`}
              />
            );
          })}
          {[...layout.nodes.values()].map((p) => {
            const node = nodes[p.id]!;
            const selected = highlight.nodeId === p.id;
            const inPath = pathNodeIds.has(p.id);
            if (p.kind === 'packed') {
              const w = p.width;
              const h = p.height;
              return (
                <g
                  key={p.id}
                  transform={`translate(${p.x - w / 2},${p.y - h / 2})`}
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    clickNode(p.id);
                  }}
                >
                  <rect
                    className={`node-packed ${selected ? 'selected' : ''} ${inPath ? 'in-path' : ''}`}
                    width={w}
                    height={h}
                    rx={6}
                  />
                  <title>
                    {`备选 #${(nodes[p.id] as Extract<ForestNode, { kind: 'packed' }>).productionId} · 分裂点 [${(
                      nodes[p.id] as Extract<ForestNode, { kind: 'packed' }>
                    ).split.join(', ')}]${(nodes[p.id] as Extract<ForestNode, { kind: 'packed' }>).cyclic ? ' · 含环边' : ''}`}
                  </title>
                  <text className="node-label" x={w / 2} y={h / 2 + 4} textAnchor="middle">
                    {p.label}
                  </text>
                </g>
              );
            }
            const w = p.width;
            const h = p.height;
            const isTerminal = node.kind === 'terminal';
            return (
              <g
                key={p.id}
                transform={`translate(${p.x - w / 2},${p.y - h / 2})`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  clickNode(p.id);
                }}
              >
                <rect
                  className={`${isTerminal ? 'node-terminal' : 'node-symbol'} ${
                    selected ? 'selected' : ''
                  } ${inPath ? 'in-path' : ''}`}
                  width={w}
                  height={h}
                  rx={isTerminal ? 18 : 9}
                />
                <title>
                  {isTerminal
                    ? `终结符 ${p.label}（UTF-16 标量整体成词）`
                    : `符号 ${(node as Extract<ForestNode, { kind: 'symbol' }>).symbol} 覆盖半开区间 [${
                        (node as Extract<ForestNode, { kind: 'symbol' }>).start
                      },${(node as Extract<ForestNode, { kind: 'symbol' }>).end})，${
                        (node as Extract<ForestNode, { kind: 'symbol' }>).alternatives.length
                      } 个备选`}
                </title>
                <text className="node-label" x={w / 2} y={h / 2 + (isTerminal ? 4 : -2)} textAnchor="middle">
                  {p.label}
                </text>
                {!isTerminal && (
                  <text className="node-sub" x={w / 2} y={h / 2 + 12} textAnchor="middle">
                    {(node as Extract<ForestNode, { kind: 'symbol' }>).alternatives.length} 备选
                  </text>
                )}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="small muted" style={{ position: 'absolute', right: 10, bottom: 8, background: 'rgba(13,19,34,.7)', padding: '2px 8px', borderRadius: 6 }}>
        滚轮缩放 · 拖拽平移 · 点击节点/备选联动规则与输入范围 ·
        <span style={{ color: 'var(--danger)' }}> 红色虚线</span> = 空推导环边（保留不展开）
      </div>
    </div>
  );
}
