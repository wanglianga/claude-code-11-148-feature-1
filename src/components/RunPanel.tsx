import type { Workbench } from '../state/useWorkbench';

export function RunPanel({ wb }: { wb: Workbench }) {
  const { run, compiled, tokenize, stale } = wb;
  const running = run.status === 'running';
  const stepping = running && wb.stepping;
  const result = run.result;
  const events = run.liveSnapshot?.events ?? run.events;
  const failures = run.liveSnapshot?.failures ?? result?.failures ?? [];
  const stats = run.liveSnapshot?.stats ?? result?.stats;

  const cannotStart = !compiled.eligible || !tokenize.ok;

  return (
    <div className="panel">
      <h2>
        解析运行
        <span className="tag">
          运行 #{run.runId} · 绑定规则 v{run.runDraftVersion}/输入 v{run.runInputVersion}
        </span>
      </h2>

      <div className="hrow">
        <button className="primary" disabled={cannotStart || running} onClick={wb.runFull}>
          完整运行
        </button>
        <button disabled={cannotStart || running} onClick={wb.startStepping}>
          进入单步
        </button>
        <button disabled={!stepping} onClick={wb.stepOnce}>
          单步下一步
        </button>
        <button disabled={!stepping} onClick={wb.drainToEnd}>
          跑到结束
        </button>
        <button className="danger" disabled={!running} onClick={wb.cancelRun}>
          取消
        </button>
        <button disabled={run.status === 'idle'} onClick={wb.discardRun}>
          清除森林
        </button>
      </div>

      <div className="hrow" style={{ marginTop: 8 }}>
        <span className="small muted">计算预算（0=不限）：</span>
        <input
          type="number"
          min={0}
          value={wb.budgetLimit}
          onChange={(e) => wb.setBudgetLimit(Math.max(0, Number(e.target.value) || 0))}
        />
        <span className="small muted">预算尽仅标记“未完成”，绝不等于拒绝</span>
      </div>

      {cannotStart && (
        <div className="diag error" style={{ marginTop: 8 }}>
          {!compiled.eligible
            ? '文法未通过编译，请先消除错误诊断'
            : '输入含孤立代理项，无法分词，请先修正输入'}
        </div>
      )}

      {stale && (
        <div className="banner stale" style={{ marginTop: 8 }}>
          当前森林已过期：规则或输入在本次运行之后被修改（当前 v{wb.draftVersion}/v
          {wb.inputVersion}）。旧任务绑定的是其启动时的输入快照，不会回填到新文本；请重新运行。
        </div>
      )}

      {result?.status === 'incomplete' && (
        <div className="banner incomplete" style={{ marginTop: 8 }}>
          未完成：预算 {result.stats.budgetLimit} 用尽（实际 {result.stats.budgetUsed} 步）。
          这只说明还有候选没算到，不能据此宣称输入被拒绝；已驻留的部分森林照常展示。
        </div>
      )}
      {result?.status === 'cancelled' && (
        <div className="banner cancelled" style={{ marginTop: 8 }}>
          已取消：保留取消前已生成的部分森林与驻留状态。
        </div>
      )}
      {result?.status === 'complete' && result.accepted && (
        <div className="banner ok" style={{ marginTop: 8 }}>
          整串接受：起始符 {compiled.grammar?.startSymbol} 覆盖整个输入 [0,{result.tokenCount})，
          有限树 {result.finiteTreeCount.toString()}
          {result.finiteTreeCountCapped ? '（达计数上限）' : ''} 棵
          {result.infiniteDerivations ? '；另检测到空推导环，存在无限多推导' : ''}。
        </div>
      )}
      {result?.status === 'complete' && !result.accepted && (
        <div className="banner cancelled" style={{ marginTop: 8 }}>
          拒绝：起始符无法覆盖整个输入；下列失败跨度组合说明卡点，而不是用“第一棵成功树”冒充结论。
        </div>
      )}

      {stats && (
        <div className="stat-grid" style={{ marginTop: 10 }}>
          <span>驻留符号节点 <b>{stats.symbolNodes}</b></span>
          <span>备选（packed）节点 <b>{stats.packedNodes}</b></span>
          <span>终结符节点 <b>{stats.terminalNodes}</b></span>
          <span>闭包轮次 <b>{stats.closureRounds}</b></span>
          <span>预测驻留 <b>{stats.predictEvents}</b></span>
          <span>完成事件 <b>{stats.completeEvents}</b></span>
          <span>跨度尝试 <b>{stats.spanAttempts}</b></span>
          <span>预算用量 <b>{stats.budgetUsed}</b></span>
        </div>
      )}

      {result && result.cycles.length > 0 && (
        <div style={{ marginTop: 10 }}>
          {result.cycles.map((c, i) => (
            <div key={i} className="cycle-note" style={{ marginBottom: 4 }}>
              ⟳ {c.description}
            </div>
          ))}
          <div className="small muted">
            环在森林中以红色虚线保留并可定位；经过环边的分支不计入有限树，也不会被递归展开。
          </div>
        </div>
      )}

      <div className="divider" />
      <div className="small muted">实际状态生成（预测/闭包/完成/失败的真实驻留，非预置）</div>
      <div className="scroll-box" style={{ marginTop: 6 }}>
        <div className="event-log">
          {events.length === 0 && <div className="muted small" style={{ padding: 8 }}>暂无事件</div>}
          {events.slice(-300).map((ev) => (
            <div key={ev.seq} className={`ev ${ev.kind}`}>
              <span className="k">{ev.kind}</span>
              <span>
                {ev.start !== undefined && `[${ev.start},${ev.end})`}
                {ev.round !== undefined && ` 轮${ev.round}`}
                {ev.productionId && ` #${ev.productionId}`}
                {ev.kind === 'failure' && ev.failure ? ` — ${ev.failure.message}` : ''}
                {ev.message ? ` ${ev.message}` : ''}
              </span>
            </div>
          ))}
        </div>
      </div>

      {failures.length > 0 && (
        <>
          <div className="small muted" style={{ marginTop: 8 }}>
            失败跨度组合（{failures.length}
            {result?.stats.failuresTruncated ? '，已截断' : ''}）
          </div>
          <div className="scroll-box" style={{ marginTop: 6, maxHeight: 150 }}>
            {failures.map((f, i) => (
              <div key={i} className="fail-item">
                #{f.productionId} @ [{f.start},{f.end}) rhsPos={f.rhsIndex} — {f.message}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
