import type { Workbench } from '../state/useWorkbench';
import type { SelectedTree } from '../core/tree';

function TreeBranch({ node, depth }: { node: SelectedTree; depth: number }) {
  return (
    <li>
      <div className="tnode">
        <span style={{ color: 'var(--accent)' }}>
          {node.symbol}
          <span className="muted">
            [{node.start},{node.end})
          </span>
        </span>
        <span className="prod">#{node.productionId}</span>
        {node.cyclic && <span className="cycle-tag">环边·不展开</span>}
        {node.terminal && <span className="leaf">叶 {JSON.stringify(node.terminal.value)}</span>}
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c, i) => (
            <TreeBranch key={i} node={c} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function TreePanel({
  wb,
  onExportTree,
}: {
  wb: Workbench;
  onExportTree: () => void;
}) {
  const { run, extraction, rankText, currentTreeCount } = wb;
  const result = run.result;

  if (!result) {
    return (
      <div className="panel">
        <h2>有限树展开</h2>
        <div className="muted small">完成一次运行后，可在带环森林中选择并展开某一棵有限树。</div>
      </div>
    );
  }

  return (
    <div className="panel">
      <h2>
        有限树展开
        <span className="tag">树选择独立持版，不改规则身份</span>
      </h2>

      {result.infiniteDerivations && (
        <div className="cycle-note" style={{ marginBottom: 8 }}>
          检测到空推导环：推导总数无限，但有限树只有 {result.finiteTreeCount.toString()} 棵（环边被排除）。
          不会把环递归展开，也不会宣称“唯一解释”。
        </div>
      )}

      <div className="hrow">
        <span className="small muted">第</span>
        <input
          type="text"
          value={rankText}
          style={{ width: 90 }}
          onChange={(e) => wb.setRankText(e.target.value.replace(/[^0-9]/g, ''))}
          disabled={currentTreeCount === 0n}
        />
        <span className="small muted">
          / {currentTreeCount.toString()} 棵有限树（0 起）
        </span>
        <button
          disabled={currentTreeCount === 0n}
          onClick={() =>
            wb.setRankText(currentTreeCount > 0n ? (currentTreeCount - 1n).toString() : '0')
          }
        >
          最后一棵
        </button>
        <button disabled={!extraction} onClick={onExportTree}>
          导出此树（含选择路径）
        </button>
      </div>

      {extraction ? (
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="tree-view scroll-box tall">
            <ul>
              <TreeBranch node={extraction.tree} depth={0} />
            </ul>
          </div>

          <div>
            <div className="small muted">完整选择路径（符号节点 → 备选序号 → 规则与分裂）</div>
            <div className="scroll-box" style={{ maxHeight: 160, marginTop: 4 }}>
              <table className="path-table">
                <thead>
                  <tr>
                    <th>符号节点</th>
                    <th>备选</th>
                    <th>规则</th>
                    <th>分裂点</th>
                  </tr>
                </thead>
                <tbody>
                  {extraction.path.map((s, i) => (
                    <tr key={i}>
                      <td>
                        {s.symbol}
                        <span className="muted">
                          [{s.range[0]},{s.range[1]})
                        </span>
                      </td>
                      <td>
                        {s.alternativeIndex + 1}/{s.finiteAlternativeCount}
                      </td>
                      <td style={{ color: 'var(--purple)' }}>#{s.productionId}</td>
                      <td className="muted">[{s.split.join(', ')}]</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="small">
            逐叶还原（{extraction.leaves.length} 叶）：
            <span className="mono" style={{ color: 'var(--accent-2)', wordBreak: 'break-all' }}>
              {extraction.reconstructed === '' ? 'ε（空串）' : extraction.reconstructed}
            </span>
            <span className={extraction.reconstructMatchesRoot ? 'badge ok' : 'badge err'} style={{ marginLeft: 8 }}>
              {extraction.reconstructMatchesRoot ? '与根区间输入逐字一致' : '还原不一致'}
            </span>
          </div>
        </div>
      ) : (
        <div className="muted small" style={{ marginTop: 8 }}>
          {currentTreeCount === 0n
            ? '该结果没有可展开的有限树（无推导，或仅剩环路径）。'
            : '输入有效的树秩以查看结构。'}
        </div>
      )}
    </div>
  );
}
