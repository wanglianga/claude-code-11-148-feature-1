import { useMemo } from 'react';
import { useWorkbench } from './state/useWorkbench';
import { GrammarPanel } from './components/GrammarPanel';
import { InputPanel } from './components/InputPanel';
import { RunPanel } from './components/RunPanel';
import { RepairPanel } from './components/RepairPanel';
import { ForestSvg } from './components/ForestSvg';
import { TreePanel } from './components/TreePanel';
import { CoveragePanel } from './components/CoveragePanel';
import { IoPanel } from './components/IoPanel';
import { buildTreeExport } from './core/serialize';
import { downloadJson } from './utils/download';

export default function App() {
  const wb = useWorkbench();

  const symbolOrder = useMemo(() => {
    const m = new Map<string, number>();
    wb.compiled.grammar?.nonterminals.forEach((nt, i) => m.set(nt, i));
    return m;
  }, [wb.compiled.grammar]);

  const forestNodes = wb.run.liveSnapshot?.nodes ?? wb.run.result?.nodes ?? [];
  const liveEvents = wb.run.liveSnapshot?.events ?? wb.run.events;

  const exportCurrentTree = () => {
    if (!wb.extraction || !wb.run.result) return;
    let rank = 0n;
    try {
      rank = BigInt(wb.rankText || '0');
    } catch {
      rank = 0n;
    }
    const file = buildTreeExport(
      wb.experimentName,
      wb.draft,
      wb.input,
      wb.extraction,
      rank,
      new Date().toISOString(),
    );
    downloadJson(`${wb.experimentName || 'tree'}-tree-rank${rank.toString()}.json`, file);
  };

  return (
    <>
      <header className="app-header">
        <h1>文法森林实验台</h1>
        <span className="sub">
          浏览器内 CFG 编排 · 手写 TypeScript 区间闭包解析 · 共享推导森林（SPPF 风格）· 无外部解析服务
        </span>
        <span className="badge info" style={{ marginLeft: 'auto' }}>
          规则 v{wb.draftVersion} ｜ 输入 v{wb.inputVersion} ｜ 运行 #
          {wb.run.runId}（v{wb.run.runDraftVersion}/v{wb.run.runInputVersion}）
        </span>
      </header>

      <main className="layout">
        <div className="column">
          <GrammarPanel wb={wb} />
          <InputPanel wb={wb} />
          <IoPanel wb={wb} />
        </div>

        <div className="column">
          <RunPanel wb={wb} />
          <RepairPanel wb={wb} />
          <div className="panel">
            <h2>
              共享推导森林
              <span className="tag">
                符号节点注明符号与半开范围，备选注明规则编号与分裂点
              </span>
            </h2>
            <ForestSvg
              nodes={forestNodes}
              result={wb.run.result}
              tokenCount={wb.tokens.length}
              symbolOrder={symbolOrder}
              highlight={wb.highlight}
              extraction={wb.extraction}
              onPick={wb.selectProduction}
              liveEvents={liveEvents}
            />
          </div>
        </div>

        <div className="column">
          <TreePanel wb={wb} onExportTree={exportCurrentTree} />
          <CoveragePanel wb={wb} />
        </div>
      </main>
    </>
  );
}
