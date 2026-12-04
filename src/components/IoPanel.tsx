import { useRef, useState } from 'react';
import type { Workbench } from '../state/useWorkbench';
import { experimentsDB } from '../db/idb';
import {
  buildProjectFile,
  buildTreeExport,
  parseProjectFile,
  recomputeTreeFromExport,
  safeParse,
  safeStringify,
  type TreeExportFile,
} from '../core/serialize';

function download(filename: string, text: string, mime = 'application/json') {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function IoPanel({ wb }: { wb: Workbench }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const treeFileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState('');

  const exportProject = () => {
    const file = buildProjectFile(
      wb.experimentName,
      wb.draft,
      wb.input,
      new Date().toISOString(),
    );
    download(`${wb.experimentName || 'grammar-project'}.json`, safeStringify(file));
    setMsg('工程 JSON 已导出：仅含文法稿与输入，读回后森林会被重新计算，不携带旧森林。');
  };

  const importProject = async (file: File) => {
    try {
      const data = safeParse(await file.text());
      const parsed = parseProjectFile(data);
      if (!parsed.ok) {
        setMsg('导入被拒绝：' + parsed.error);
        return;
      }
      wb.setDraft(parsed.file.draft);
      wb.setInput(parsed.file.input);
      wb.setExperimentName(parsed.file.name);
      setMsg(`已导入工程 “${parsed.file.name}”，请重新运行以重算森林。`);
    } catch (e) {
      setMsg('导入失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const exportTree = () => {
    if (!wb.extraction || !wb.run.result) {
      setMsg('请先在“有限树展开”中选定一棵树。');
      return;
    }
    const rank = (() => {
      try {
        return BigInt(wb.rankText || '0');
      } catch {
        return 0n;
      }
    })();
    const treeFile = buildTreeExport(
      wb.experimentName,
      wb.draft,
      wb.input,
      wb.extraction,
      rank,
      new Date().toISOString(),
    );
    download(`${wb.experimentName || 'tree'}-tree-rank${rank.toString()}.json`, safeStringify(treeFile));
    setMsg('树已导出：附完整选择路径、逐叶序列与原文法/输入，可在下方导入重算还原同一棵树。');
  };

  const importTree = async (file: File) => {
    try {
      const data = safeParse(await file.text()) as TreeExportFile;
      if (data.format !== 'grammar-forest-workbench/tree') {
        setMsg('不是树导出文件。');
        return;
      }
      const r = recomputeTreeFromExport(data);
      if (!r.ok) {
        setMsg('树重算失败：' + r.error);
        return;
      }
      wb.setDraft(data.grammarDraft);
      wb.setInput(data.input);
      setMsg(
        `已按导出文件重算并还原树（秩 ${data.rank}）：叶子 “${
          r.extraction.reconstructed === '' ? 'ε' : r.extraction.reconstructed
        }”，${r.extraction.reconstructMatchesRoot ? '逐字一致' : '不一致'}。请运行查看。`,
      );
    } catch (e) {
      setMsg('树导入失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const loadHistoryItem = async (id: string) => {
    const rec = wb.history.find((h) => h.id === id);
    if (!rec) return;
    wb.setDraft(rec.draft);
    wb.setInput(rec.input);
    wb.setExperimentName(rec.name);
    setMsg(`已载入历史实验 “${rec.name}”。`);
  };

  const removeHistoryItem = async (id: string) => {
    await experimentsDB.remove(id);
    await wb.refreshHistory();
    setMsg('已删除该实验及其运行留档。');
  };

  return (
    <div className="panel">
      <h2>
        工程与持久化
        <span className="tag">IndexedDB 本地保存 · 无外部服务</span>
      </h2>
      <div className="hrow">
        <input
          type="text"
          value={wb.experimentName}
          onChange={(e) => wb.setExperimentName(e.target.value)}
          style={{ flex: 1, minWidth: 140 }}
          placeholder="实验名称"
        />
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <button onClick={wb.saveExperiment}>保存实验</button>
        <button onClick={wb.saveCurrentRun}>保存本次运行留档</button>
        <button onClick={exportProject}>导出工程 JSON</button>
        <button onClick={() => fileRef.current?.click()}>导入工程 JSON</button>
        <button onClick={exportTree}>导出当前树</button>
        <button onClick={() => treeFileRef.current?.click()}>导入树并重算</button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importProject(f);
          e.target.value = '';
        }}
      />
      <input
        ref={treeFileRef}
        type="file"
        accept="application/json,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importTree(f);
          e.target.value = '';
        }}
      />

      {(msg || wb.saveMessage) && (
        <div className="small" style={{ marginTop: 8, color: 'var(--accent-2)' }}>
          {msg || wb.saveMessage}
        </div>
      )}

      <div className="divider" />
      <div className="small muted">运行留档（{wb.storedRuns.length}，含文法/输入快照与森林，刷新后可恢复）</div>
      <div className="scroll-box" style={{ marginTop: 6, maxHeight: 150 }}>
        {wb.storedRuns.length === 0 && <div className="muted small" style={{ padding: 8 }}>暂无留档，先在运行后点“保存本次运行留档”</div>}
        {wb.storedRuns.map((r) => (
          <div
            key={r.id}
            className="hrow"
            style={{ padding: '5px 8px', borderBottom: '1px solid rgba(43,56,86,.5)' }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="small">
                {r.id} <span className="badge info">{r.result.status}</span>
                {r.result.accepted && <span className="badge ok" style={{ marginLeft: 4 }}>接受</span>}
              </div>
              <div className="small muted mono">
                规则 v{r.draftVersion}/输入 v{r.inputVersion} · 输入 {r.inputSnapshot.length} 码元 ·{' '}
                {r.createdAt.slice(0, 19).replace('T', ' ')}
              </div>
            </div>
            <button onClick={() => void wb.restoreRun(r.id)}>恢复</button>
          </div>
        ))}
      </div>

      <div className="divider" />
      <div className="small muted">IndexedDB 中的实验（{wb.history.length}）</div>
      <div className="scroll-box" style={{ marginTop: 6, maxHeight: 170 }}>
        {wb.history.length === 0 && <div className="muted small" style={{ padding: 8 }}>暂无保存记录</div>}
        {wb.history.map((h) => (
          <div
            key={h.id}
            className="hrow"
            style={{ padding: '5px 8px', borderBottom: '1px solid rgba(43,56,86,.5)' }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="small">{h.name}</div>
              <div className="small muted mono">
                v{h.draftVersion}/v{h.inputVersion} · {h.updatedAt.slice(0, 19).replace('T', ' ')}
              </div>
            </div>
            <button onClick={() => void loadHistoryItem(h.id)}>载入</button>
            <button className="danger" onClick={() => void removeHistoryItem(h.id)}>
              删除
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
