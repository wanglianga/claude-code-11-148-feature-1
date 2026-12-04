import { useState } from 'react';
import type { Workbench } from '../state/useWorkbench';
import { rankRepairCandidates, type RepairCandidate, type RepairStep, type RepairTreeNode } from '../core/repair';

const OP_LABEL: Record<RepairStep['op'], string> = {
  keep: '保留',
  insert: '插入',
  delete: '删除',
  replace: '替换',
};

const PREF_LABEL: Record<string, string> = {
  'insert-first': '少插优先',
  'delete-first': '少删优先',
};

function cpHex(cp?: number): string {
  if (cp === undefined) return '';
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

/** 从修复树先序收集终结符叶（与修复串标量顺序一一对应） */
function treeLeaves(tree: RepairTreeNode): { value: string; origin: string; inputIndex: number | null }[] {
  const leaves: { value: string; origin: string; inputIndex: number | null }[] = [];
  const walk = (node: RepairTreeNode) => {
    if (node.kind === 'term') {
      leaves.push({ value: node.terminalValue ?? '', origin: node.origin ?? 'keep', inputIndex: node.inputIndex });
    } else {
      node.children.forEach(walk);
    }
  };
  walk(tree);
  return leaves;
}

function RepairTreeBranch({ node, depth }: { node: RepairTreeNode; depth: number }) {
  if (node.kind === 'term') {
    const originText =
      node.origin === 'insert'
        ? '插入'
        : node.origin === 'replace'
          ? `替换自 #${node.inputIndex}`
          : `保留原文 #${node.inputIndex}`;
    return (
      <li className="rep-tree-leaf">
        <span className={`rep-leaf rep-origin-${node.origin ?? 'keep'}`}>{node.terminalValue}</span>
        <span className="muted small">{originText}</span>
      </li>
    );
  }
  return (
    <li>
      <div className="tnode">
        <span style={{ color: 'var(--accent)' }}>
          {node.symbol}
          <span className="muted"> 产生式</span>
        </span>
        <span className="prod">#{node.productionId}</span>
        <span className="muted small">分裂游标 [{node.split.join(', ')}]</span>
        {depth === 0 && <span className="badge purple">共 {node.apps} 次应用</span>}
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c, i) => (
            <RepairTreeBranch key={i} node={c} depth={depth + 1} />
          ))}
        </ul>
      )}
    </li>
  );
}

function StatusBanner({ wb }: { wb: Workbench }) {
  const rr = wb.repairRun;
  const r = rr?.result;
  if (!r) return null;
  if (rr?.running) {
    return <div className="banner incomplete" data-testid="repair-status">正在有限状态关系上求解最小编辑修复…</div>;
  }
  if (r.status === 'optimal') {
    return (
      <div className="banner ok" data-testid="repair-status">
        已求出到文法语言任一整串的最少编辑数 <b>δ={r.distance}</b>（≤ k={r.k}），枚举完整、最优性已证；
        首选按“{PREF_LABEL[r.preference]}”裁决。
      </div>
    );
  }
  if (r.status === 'none-within-k') {
    return (
      <div className="banner incomplete" data-testid="repair-status">
        k={r.k} 上限内<b>无修复</b>：向量不动点给出精确 δ={r.distance} &gt; k，所有 ≤k 路径已排除（不是“没找到”）。
        {r.nearest && <> 参考最小修复为「{r.nearest.output === '' ? 'ε' : r.nearest.output}」（{r.nearest.cost} 步，超出 k）。</>}
      </div>
    );
  }
  if (r.status === 'language-empty') {
    return (
      <div className="banner cancelled" data-testid="repair-status">
        {r.message}
      </div>
    );
  }
  if (r.status === 'search-budget') {
    return (
      <div className="banner stale" data-testid="repair-status">
        计算预算/轮数/单元上限耗尽：已保留下列候选并标记<b>未证最优</b>；不能据此宣称上限内无修复。
        {r.message ? ` ${r.message}` : ''}
      </div>
    );
  }
  if (r.status === 'cancelled') {
    return <div className="banner cancelled" data-testid="repair-status">修复计算已取消，保留取消前候选。</div>;
  }
  return <div className="diag error" data-testid="repair-status">{r.message}</div>;
}

function OriginalPane({ wb, candidate, activeSeq, setActiveSeq }: {
  wb: Workbench;
  candidate: RepairCandidate;
  activeSeq: number | null;
  setActiveSeq: (n: number | null) => void;
}) {
  const tokens = wb.tokens;
  const n = tokens.length;
  const opByIndex = new Map<number, RepairStep>();
  const insertsByGap = new Map<number, RepairStep[]>();
  for (const s of candidate.script) {
    if (s.op === 'insert') {
      const arr = insertsByGap.get(s.anchorIndex) ?? [];
      arr.push(s);
      insertsByGap.set(s.anchorIndex, arr);
    } else {
      opByIndex.set(s.anchorIndex, s);
    }
  }
  return (
    <div className="repair-pane">
      <h3>原文码点锚定（未动部分不丢）</h3>
      <div className="repair-orig scroll-box" data-testid="repair-original" onMouseLeave={() => setActiveSeq(null)}>
        {Array.from({ length: n + 1 }, (_, g) => (
          <span key={`gap-${g}`} className="repair-gap-group">
            {(insertsByGap.get(g) ?? []).map((s) => (
              <span
                key={`ins-${s.seq}`}
                className={`scalar-chip rep-insert ${activeSeq === s.seq ? 'active' : ''}`}
                title={s.label}
                data-step-seq={s.seq}
                onMouseEnter={() => setActiveSeq(s.seq)}
                onClick={() => setActiveSeq(s.seq)}
              >
                +{s.outputScalar}
                <span className="idx">{cpHex(s.outputCodePoint)}</span>
              </span>
            ))}
            {g < n &&
              (() => {
                const t = tokens[g];
                const step = opByIndex.get(g);
                const cls = step ? `rep-${step.op}` : 'rep-keep';
                const active = step && activeSeq === step.seq;
                return (
                  <span
                    key={`tok-${g}`}
                    className={`scalar-chip ${cls} ${active ? 'active' : ''}`}
                    title={step?.label ?? `保留原文 #${g}「${t?.scalar ?? ''}」`}
                    data-anchor={g}
                    data-step-seq={step?.seq}
                    onMouseEnter={() => step && setActiveSeq(step.seq)}
                    onClick={() => step && setActiveSeq(step.seq)}
                  >
                    {t?.scalar}
                    <span className="idx">#{g}</span>
                  </span>
                );
              })()}
          </span>
        ))}
        {n === 0 && <span className="muted small">空输入（零标量）：所有修复字符均为间隙插入</span>}
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        <span className="rep-legend rep-keep">保留</span>
        <span className="rep-legend rep-insert">插入</span>
        <span className="rep-legend rep-replace">替换</span>
        <span className="rep-legend rep-delete">删除（划线不进入修复串）</span>
      </div>
    </div>
  );
}

function ScriptPane({ candidate, activeSeq, setActiveSeq }: {
  candidate: RepairCandidate;
  activeSeq: number | null;
  setActiveSeq: (n: number | null) => void;
}) {
  return (
    <div className="repair-pane">
      <h3>编辑脚本（逐步按原码点解释）</h3>
      <ol className="repair-script" data-testid="repair-script" onMouseLeave={() => setActiveSeq(null)}>
        {candidate.script.length === 0 && <li className="muted small" style={{ padding: 8 }}>零步脚本：原文已被文法整串接受（k=0 最优）</li>}
        {candidate.script.map((s) => (
          <li
            key={s.seq}
            className={`rep-step rep-step-${s.op} ${activeSeq === s.seq ? 'active' : ''}`}
            onMouseEnter={() => setActiveSeq(s.seq)}
            onClick={() => setActiveSeq(s.seq)}
          >
            <span className="rep-op-badge">{OP_LABEL[s.op]}</span>
            <span className="mono small nowrap">
              {s.op === 'insert' ? `间隙@gap${s.anchorIndex}` : `#${s.anchorIndex}`}
            </span>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
      <div className="small muted" style={{ marginTop: 4 }}>
        代价合计 <b style={{ color: 'var(--accent-2)' }}>{candidate.cost}</b> ＝ 插入 {candidate.inserts} ＋ 删除 {candidate.deletes}
        {candidate.replaces > 0 ? ` ＋ 替换 ${candidate.replaces}` : ''}（保留 {candidate.keeps} 码点计 0）
      </div>
    </div>
  );
}

function RepairedPane({ candidate }: { candidate: RepairCandidate }) {
  const leaves = treeLeaves(candidate.tree);
  const v = candidate.verification;
  return (
    <div className="repair-pane">
      <h3>修复串与独立核验</h3>
      <div className="repair-output scroll-box" data-testid="repair-output">
        {candidate.outputScalars.length === 0 ? (
          <span className="mono" style={{ color: 'var(--accent-2)' }}>ε（空串）</span>
        ) : (
          candidate.outputScalars.map((ch, i) => {
            const leaf = leaves[i];
            return (
              <span key={i} className={`scalar-chip rep-out-${leaf?.origin ?? 'keep'}`} title={leaf ? `树叶来源：${leaf.origin}${leaf.inputIndex !== null && leaf.inputIndex !== undefined ? `（原文 #${leaf.inputIndex}）` : ''}` : ''}>
                {ch}
              </span>
            );
          })
        )}
      </div>
      <div className="repair-verify" data-testid="repair-verify" style={{ marginTop: 6 }}>
        {candidate.verified && v ? (
          <>
            <span className="badge ok">脚本重放一致 · 代价 {v.recomputedCost}</span>
            <span className="badge ok">基础解析器整串接受</span>
            <span className="badge ok">首棵有限树逐叶还原一致</span>
          </>
        ) : (
          <>
            <span className="badge err">独立核验未通过</span>
            {v?.errors.map((e, i) => (
              <div key={i} className="diag error" style={{ marginTop: 4 }}>{e}</div>
            ))}
            {!v && <div className="small muted">本候选未执行核验</div>}
          </>
        )}
      </div>
    </div>
  );
}

function TreePane({ candidate }: { candidate: RepairCandidate }) {
  return (
    <div className="repair-pane">
      <h3>有限修复推导树（{candidate.productionApplications} 次规则应用，环不展开）</h3>
      <div className="tree-view scroll-box tall repair-tree" data-testid="repair-tree">
        <ul>
          <RepairTreeBranch node={candidate.tree} depth={0} />
        </ul>
      </div>
      <div className="small muted" style={{ marginTop: 4 }}>
        每个内部节点注明左部符号、规则身份与 RHS 分裂游标；叶节点标注该终结符来自原文保留/替换还是本次插入。
        裁决次序：最少编辑 → 偏好计数 → 输出串按终结符声明次序 → 规则应用数 → 规则身份与分裂序。
      </div>
    </div>
  );
}

export function RepairPanel({ wb }: { wb: Workbench }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeSeq, setActiveSeq] = useState<number | null>(null);
  const rr = wb.repairRun;
  const result = rr?.result ?? null;

  const stale =
    !!rr &&
    !rr.running &&
    !!result &&
    (rr.bound.draftVersion !== wb.draftVersion ||
      rr.bound.inputVersion !== wb.inputVersion ||
      rr.bound.k !== wb.repairK);

  const pool: RepairCandidate[] = result
    ? (() => {
        const arr = [...result.candidates];
        for (const c of [result.primary, result.alternative]) {
          if (c && !arr.some((x) => x.id === c.id)) arr.push(c);
        }
        return arr;
      })()
    : [];
  const visible: RepairCandidate[] = rankRepairCandidates(pool, wb.repairPref);
  const selected: RepairCandidate | null =
    visible.find((c) => c.id === selectedId) ?? visible[0] ?? null;

  const cannotRun = !wb.compiled.eligible || !wb.tokenize.ok;
  const canConfirm =
    !!selected?.verified && !stale && !rr?.running && result?.status === 'optimal';

  const archive = wb.repairArchive;

  return (
    <div className="panel repair-panel" data-testid="repair-panel">
      <h2>
        文法最小编辑修复
        <span className="tag">
          一般 CFG · 输入位置×推导有限状态 DP · 插入/删除/替换各计 1 · 字符仅限文法终结符全集
        </span>
      </h2>

      <div className="hrow">
        <span className="small muted">上限 k（非负整数）：</span>
        <input
          type="number"
          min={0}
          step={1}
          data-testid="repair-k"
          value={wb.repairK}
          onChange={(e) => wb.setRepairK(Number(e.target.value))}
        />
        <div className="btn-row" style={{ marginLeft: 4 }}>
          <button
            data-testid="repair-pref-insert"
            className={wb.repairPref === 'insert-first' ? 'row-active' : ''}
            title="最少总编辑相同后，优先少插入，再少删除（可能删掉多余原文）"
            onClick={() => wb.setRepairPref('insert-first')}
          >
            少插优先
          </button>
          <button
            data-testid="repair-pref-delete"
            className={wb.repairPref === 'delete-first' ? 'row-active' : ''}
            title="最少总编辑相同后，优先少删除，再少插入（尽量保留原文，输出可能更长）"
            onClick={() => wb.setRepairPref('delete-first')}
          >
            少删优先
          </button>
        </div>
        <button
          className="primary"
          data-testid="repair-run"
          disabled={cannotRun || rr?.running}
          onClick={wb.runRepair}
        >
          运行最小修复
        </button>
        <button data-testid="repair-cancel" disabled={!rr?.running} onClick={wb.cancelRepair}>
          取消修复
        </button>
        <button data-testid="repair-save-archive" disabled={!result} onClick={() => void wb.saveRepairArchive()}>
          保存修复留档
        </button>
      </div>

      {cannotRun && (
        <div className="diag error" style={{ marginTop: 8 }}>
          {!wb.compiled.eligible
            ? '文法未通过编译，请先消除文法稿错误诊断'
            : '输入含孤立代理项，无法按 Unicode 标量修复'}
        </div>
      )}

      {rr && (
        <div className="small muted" style={{ marginTop: 6 }} data-testid="repair-binding">
          本次运行绑定：规则 v{rr.bound.draftVersion} / 输入 v{rr.bound.inputVersion} · k={rr.bound.k} ·{' '}
          {PREF_LABEL[rr.bound.preference]}
          {result && ` · 输入 ${result.inputScalarCount} 标量 · 终结符序：${result.alphabet.map((t) => JSON.stringify(t)).join(' ')}`}
        </div>
      )}

      {stale && (
        <div className="banner stale" style={{ marginTop: 8 }} data-testid="repair-stale">
          修复绑定已变化：文法/输入/k 在本次修复之后被修改（当前 v{wb.draftVersion}/v{wb.inputVersion}、k={wb.repairK}）。
          旧建议不能采用，请按当前参数重新运行；留档中的原输入与结果仍可恢复查看。
        </div>
      )}

      <StatusBanner wb={wb} />

      {wb.repairMsg && (
        <div className="small repair-msg" data-testid="repair-msg" style={{ marginTop: 6 }}>
          {wb.repairMsg}
        </div>
      )}

      {wb.run.result &&
        wb.run.result.status === 'complete' &&
        !wb.run.result.accepted &&
        !wb.stale && (
          <div className="repair-basis" data-testid="repair-parse-basis" style={{ marginTop: 8 }}>
            <div className="small" style={{ color: 'var(--warn)' }}>
              原输入的解析失败依据（主解析完整跑完且起始符拒绝整串，{wb.run.result.failures.length} 条失败跨度；完整事件见“解析运行”面板）：
            </div>
            <div className="scroll-box" style={{ maxHeight: 96, marginTop: 4 }}>
              {wb.run.result.failures.slice(0, 20).map((f, i) => (
                <div key={i} className="fail-item">
                  #{f.productionId} @[{f.start},{f.end}) rhsPos={f.rhsIndex} — {f.message}
                </div>
              ))}
            </div>
          </div>
        )}

      {result?.status === 'none-within-k' && result.nearest && (
        <div className="repair-nearest" data-testid="repair-nearest" style={{ marginTop: 8 }}>
          <div className="small muted">δ 最优参考修复（超出当前 k，仅供提高 k 后参考，不可在当前上限内确认）：</div>
          <div className="hrow" style={{ marginTop: 4 }}>
            <span className="mono repair-cand-out">{result.nearest.output === '' ? 'ε' : result.nearest.output}</span>
            <span className="badge info">δ={result.nearest.cost}</span>
            <span className="badge">{result.nearest.inserts} 插</span>
            <span className="badge">{result.nearest.deletes} 删</span>
            {result.nearest.verified ? <span className="badge ok">核验通过</span> : <span className="badge err">核验未过</span>}
          </div>
        </div>
      )}

      {result && result.candidates.length > 0 && (
        <>
          <div className="divider" />
          <div className="small muted">
            候选修复（按当前偏好「{PREF_LABEL[wb.repairPref]}」与终结符声明次序等裁决排序；点击查看四栏详情）：
          </div>
          <div className="repair-candidates" data-testid="repair-candidates" style={{ marginTop: 6 }}>
            {visible.map((c) => (
              <button
                key={c.id}
                type="button"
                data-testid="repair-candidate"
                data-cid={c.id}
                className={`repair-cand ${selected?.id === c.id ? 'active' : ''}`}
                onClick={() => setSelectedId(c.id)}
              >
                <div className="hrow">
                  <span className="mono repair-cand-out">{c.output === '' ? 'ε（空串）' : c.output}</span>
                  <span className="badge info">编辑 {c.cost}</span>
                  <span className="badge">插 {c.inserts}</span>
                  <span className="badge">删 {c.deletes}</span>
                  {c.replaces > 0 && <span className="badge warn">换 {c.replaces}</span>}
                  <span className="badge purple">树应用 {c.productionApplications}</span>
                  {c.verified ? (
                    <span className="badge ok">双重核验通过</span>
                  ) : (
                    <span className="badge err">核验未过</span>
                  )}
                </div>
                <div className="small muted" style={{ marginTop: 2 }}>
                  脚本 {c.script.length} 步 · {c.provenOptimal ? '全局 δ 最优' : '候选'} · 输出按终结符声明次序参与裁决
                </div>
              </button>
            ))}
          </div>

          {selected && (
            <>
              <div className="repair-grid" data-testid="repair-grid" style={{ marginTop: 10 }}>
                <OriginalPane wb={wb} candidate={selected} activeSeq={activeSeq} setActiveSeq={setActiveSeq} />
                <ScriptPane candidate={selected} activeSeq={activeSeq} setActiveSeq={setActiveSeq} />
                <RepairedPane candidate={selected} />
                <TreePane candidate={selected} />
              </div>
              <div className="hrow" style={{ marginTop: 10 }}>
                <button
                  className="primary"
                  data-testid="repair-confirm"
                  disabled={!canConfirm}
                  onClick={() => void wb.confirmRepair(selected.id)}
                  title={
                    stale
                      ? '绑定已变化，请重新运行'
                      : !selected.verified
                        ? '候选未通过独立核验'
                        : '把修复串作为新输入创建一个新实验；原错误输入保留在修复留档'
                  }
                >
                  确认采用此修复 → 新建输入实验
                </button>
                {!canConfirm && !stale && selected && (
                  <span className="small" style={{ color: 'var(--danger)' }}>
                    {result?.status === 'search-budget'
                      ? '候选未证最优或枚举未完整，预算状态下不可确认'
                      : !selected.verified
                        ? '该候选未通过脚本重放/基础解析器核验，不能确认'
                        : '当前修复状态不允许确认'}
                  </span>
                )}
                {stale && <span className="small" style={{ color: 'var(--warn)' }}>绑定已过期，请重新运行修复</span>}
              </div>
            </>
          )}
        </>
      )}

      {!result && !rr?.running && (
        <div className="repair-empty muted small" style={{ marginTop: 8 }}>
          解析失败后在此输入非负整数 k 并运行：求解器在「输入标量位置 × 文法推导状态」的有限关系上求到文法语言
          任一整串的最少编辑数，正确处理递归与空推导环（不展开循环树、不降级为有界正则）。
          可载入文法稿示例「修复示例 A / B」快速复现题目两个情形；同一 k 下“少插优先”与“少删优先”会给出
          不同但都真正通过文法的推荐。
        </div>
      )}

      <div className="divider" />
      <div className="small muted">修复留档（{archive.length}，含原错误输入快照、脚本、有限修复树与核验结果，刷新后可恢复）</div>
      <div className="scroll-box" style={{ marginTop: 6, maxHeight: 180 }} data-testid="repair-archive">
        {archive.length === 0 && <div className="muted small" style={{ padding: 8 }}>暂无修复留档，运行后点“保存修复留档”（确认采用时也会自动存档）</div>}
        {archive.map((rec) => (
          <div key={rec.id} className="hrow repair-archive-row" style={{ padding: '5px 8px', borderBottom: '1px solid rgba(43,56,86,.5)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="small">
                {rec.name} <span className="badge info">k={rec.k}</span>
                <span className="badge purple">{PREF_LABEL[rec.preference] ?? rec.preference}</span>
                {rec.adopted && <span className="badge ok">已采用</span>}
              </div>
              <div className="small muted mono">
                {rec.id} · 原输入 {rec.inputSnapshot.length} 码元「{rec.inputSnapshot === '' ? 'ε' : rec.inputSnapshot.slice(0, 24)}
                {rec.inputSnapshot.length > 24 ? '…' : ''}」· δ={rec.result.distance ?? '—'} ·{' '}
                {rec.createdAt.slice(0, 19).replace('T', ' ')}
                {rec.parseBasis ? ` · 解析失败 ${rec.parseBasis.failureCount} 处` : ''}
              </div>
            </div>
            <button data-testid="repair-restore" onClick={() => void wb.restoreRepairArchive(rec.id)}>恢复</button>
            <button className="danger" data-testid="repair-delete-archive" onClick={() => void wb.removeRepairArchive(rec.id)}>
              删除
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
