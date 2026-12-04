import type { Workbench } from '../state/useWorkbench';

export function InputPanel({ wb }: { wb: Workbench }) {
  const { input, tokenize, highlight, tokens } = wb;

  const hit = (index: number) =>
    highlight.ranges.some(([s, e]) => index >= s && index < e);

  return (
    <div className="panel">
      <h2>
        待解析文本
        <span className="tag">
          输入版本 v{wb.inputVersion} · {input.length} UTF-16 码元
        </span>
      </h2>
      <textarea
        rows={4}
        spellCheck={false}
        value={input}
        onChange={(e) => wb.setInput(e.target.value)}
        data-testid="input-editor"
      />

      {!tokenize.ok ? (
        <>
          <div className="diag error">分词被拒绝：{tokenize.error.message}</div>
          <div className="small muted" style={{ marginTop: 6 }}>
            高亮绝不会跳过拒绝原因或拆开表情：出错位置前的标量仍按码点边界显示，错误代理项单独标红。
          </div>
          <div className="scalar-row">
            {tokens.map((t) => (
              <span key={t.index} className="scalar-chip">
                <span className="idx">#{t.index}</span>
                {t.scalar}
              </span>
            ))}
            <span className="scalar-chip err" title={`UTF-16 偏移 ${tokenize.error.utf16Offset}`}>
              孤立代理项 @{tokenize.error.utf16Offset}
            </span>
          </div>
        </>
      ) : (
        <>
          <div className="small muted" style={{ marginTop: 6 }}>
            共 {tokens.length} 个 Unicode 标量；芯片下标为标量序号，括号内为 UTF-16 半开偏移，表情等增补平面字符整体成词、不被拆字。
          </div>
          <div className="scalar-row">
            {tokens.length === 0 && <span className="muted small">空输入（零标量，用于空串文法）</span>}
            {tokens.map((t) => (
              <span key={t.index} className={`scalar-chip ${hit(t.index) ? 'hit' : ''}`}>
                <span className="idx">#{t.index}</span>
                {t.scalar}
                <span className="idx">
                  [{t.utf16Start},{t.utf16End})
                </span>
              </span>
            ))}
          </div>
          {highlight.productionId && (
            <div className="small" style={{ marginTop: 6, color: 'var(--accent-2)' }}>
              规则 {highlight.productionId} 当前消费的标量范围：
              {highlight.ranges.length === 0
                ? ' 零长度（空串/空推导）'
                : highlight.ranges.map(([s, e]) => ` [${s},${e})`).join('，')}
            </div>
          )}
        </>
      )}
    </div>
  );
}
