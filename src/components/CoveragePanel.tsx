import { useMemo } from 'react';
import type { Workbench } from '../state/useWorkbench';

/** 尚未处理覆盖矩阵：行=起点，列=终点，已驻留符号的格子标记；未处理格子留空 */
export function CoveragePanel({ wb }: { wb: Workbench }) {
  const { run, tokens } = wb;
  const n = tokens.length;
  const pool = run.liveSnapshot ?? run.result;

  const cellMap = useMemo(() => {
    const m = new Map<string, string[]>();
    if (!pool) return m;
    for (const node of pool.nodes) {
      if (node.kind !== 'symbol') continue;
      const key = `${node.start}|${node.end}`;
      const list = m.get(key);
      if (list) list.push(node.symbol);
      else m.set(key, [node.symbol]);
    }
    return m;
  }, [pool]);

  const processedSpans = useMemo(() => {
    const s = new Set<string>();
    if (run.liveSnapshot) {
      for (const sp of run.liveSnapshot.processedSpans) s.add(`${sp.start}|${sp.end}`);
    } else if (run.result) {
      for (const c of run.result.coverage) s.add(`${c.start}|${c.end}`);
    }
    return s;
  }, [run]);

  if (!pool) {
    return (
      <div className="panel">
        <h2>尚未处理覆盖</h2>
        <div className="muted small">运行后这里显示每个半开跨度 [i,j) 上已完成驻留的符号；空白格子即尚未处理/无符号覆盖。</div>
      </div>
    );
  }

  const ends = Array.from({ length: n + 1 }, (_, i) => i);

  return (
    <div className="panel">
      <h2>
        尚未处理覆盖矩阵
        <span className="tag">半开跨度 [起点, 终点)，标量下标</span>
      </h2>
      <div className="scroll-box tall">
        <table className="grid">
          <thead>
            <tr>
              <th>i ＼ j</th>
              {ends.map((j) => (
                <th key={j}>{j}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ends.map((i) => (
              <tr key={i} className={i === 0 ? 'active-row' : ''}>
                <td>{i}</td>
                {ends.map((j) => {
                  if (j < i) return <td key={j} className="muted">·</td>;
                  const key = `${i}|${j}`;
                  const syms = cellMap.get(key);
                  const processed = processedSpans.has(key);
                  return (
                    <td
                      key={j}
                      className={syms ? 'filled' : ''}
                      title={
                        syms
                          ? `[${i},${j})：${syms.join(', ')}`
                          : processed
                            ? `[${i},${j})：已处理但无符号完成`
                            : `[${i},${j})：尚未处理`
                      }
                    >
                      {syms ? syms.join('/') : processed ? '—' : ''}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        绿色 = 该跨度已有符号完成驻留；— = 跨度已处理但无符号；空白 = 尚未处理。对角线即零长度（空串/空推导）跨度。
      </div>
    </div>
  );
}
