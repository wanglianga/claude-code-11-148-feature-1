import type { Workbench } from '../state/useWorkbench';
import { SAMPLES } from '../state/useWorkbench';

export function GrammarPanel({ wb }: { wb: Workbench }) {
  const { compiled, draft, highlight } = wb;
  const lineCount = draft.split('\n').length;
  const flashLine =
    highlight.productionId && compiled.grammar
      ? compiled.grammar.productions.find((p) => p.id === highlight.productionId)?.sourceLine
      : undefined;

  return (
    <div className="panel">
      <h2>
        文法稿
        <span className="tag">
          规则稿版本 v{wb.draftVersion} · {compiled.eligible ? '可编译' : '不可编译'}
        </span>
      </h2>
      <div className="editor-wrap">
        <textarea
          rows={12}
          spellCheck={false}
          value={draft}
          onChange={(e) => wb.setDraft(e.target.value)}
          data-testid="grammar-editor"
        />
        {flashLine !== undefined && (
          <div className="line-hint" aria-hidden>
            <div
              className="line-flash"
              style={{ top: (flashLine - 1) * 19 + 8, height: 19 }}
            />
          </div>
        )}
      </div>

      <div className="small muted" style={{ marginTop: 6 }}>
        语法：<code className="mono">NT: A, B</code> · <code className="mono">START: A</code> ·
        <code className="mono">{' [#编号] A -> B "x"'}</code>，空右侧即空串；同一文本可写多条不同编号规则
      </div>

      {compiled.diagnostics.length > 0 && (
        <div style={{ marginTop: 8 }}>
          {compiled.diagnostics.map((d, i) => (
            <div key={i} className={`diag ${d.severity}`}>
              {d.line > 0 ? `第 ${d.line} 行：` : '全局：'}
              {d.message}
            </div>
          ))}
        </div>
      )}

      {compiled.grammar && (
        <>
          <div className="divider" />
          <div className="small muted">
            非终结符：{compiled.grammar.nonterminals.join('、')} ｜ 起始符：
            <b style={{ color: 'var(--accent-2)' }}> {compiled.grammar.startSymbol}</b>
          </div>
          <ul className="rule-list">
            {compiled.grammar.productions.map((p) => (
              <li
                key={p.id}
                className={highlight.productionId === p.id ? 'active' : ''}
                onClick={() => wb.selectProduction(p.id)}
                title="点击高亮该规则在森林中的所有消费范围"
              >
                <span className="pid">#{p.id}</span>
                <span>
                  {p.lhs} →{' '}
                  {p.rhs.length === 0
                    ? 'ε'
                    : p.rhs
                        .map((r) => (r.kind === 'nt' ? r.name : JSON.stringify(r.value)))
                        .join(' ')}
                </span>
                <span className="src-line">行 {p.sourceLine}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="divider" />
      <div className="hrow">
        <span className="small muted">载入示例：</span>
        <select
          value=""
          onChange={(e) => {
            if (e.target.value) wb.loadSample(e.target.value);
          }}
        >
          <option value="">选择…</option>
          {Object.keys(SAMPLES).map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
      </div>
      <div className="small muted" style={{ marginTop: 6 }}>
        {lineCount} 行 · 每次编辑都会令规则稿升版并作废旧森林
      </div>
    </div>
  );
}
