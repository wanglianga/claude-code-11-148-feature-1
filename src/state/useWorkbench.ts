import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { compileGrammar } from '../core/compiler';
import { tokenizeScalars, type InputToken } from '../core/tokens';
import { ForestParser, type CancelToken } from '../core/parser';
import { createStepRunner, type StepHandle } from '../core/pipeline';
import { computeFiniteInfo, unrankTree, type FiniteInfo, type TreeExtraction } from '../core/tree';
import type {
  CompiledGrammar,
  DerivationResult,
  StepEvent,
} from '../core/types';
import { experimentsDB, type ExperimentRecord } from '../db/idb';
import {
  grammarFingerprint,
  snapshotGrammar,
  type GrammarSnapshot,
  type StoredRun,
} from '../core/serialize';
import {
  computeRepair,
  verifyRepairCandidate,
  type RepairCancelToken,
  type RepairCandidate,
  type RepairPreference,
  type RepairResult,
  type StoredRepair,
} from '../core/repair';

export interface RunState {
  runId: number;
  runDraftVersion: number;
  runInputVersion: number;
  inputSnapshot: string; // 本次运行绑定的输入文本，永不回填
  draftFingerprint: string;
  status: DerivationResult['status'] | 'idle';
  events: StepEvent[];
  liveSnapshot: ReturnType<ForestParser['snapshot']> | null;
  result: DerivationResult | null;
  finiteInfo: FiniteInfo | null;
  grammarSnapshot: GrammarSnapshot | null;
}

const IDLE_RUN: RunState = {
  runId: 0,
  runDraftVersion: -1,
  runInputVersion: -1,
  inputSnapshot: '',
  draftFingerprint: '',
  status: 'idle',
  events: [],
  liveSnapshot: null,
  result: null,
  finiteInfo: null,
  grammarSnapshot: null,
};

export interface Highlight {
  productionId: string | null;
  nodeId: number | null;
  ranges: [number, number][]; // 标量半开区间
}

export const DEFAULT_DRAFT = `NT: S
START: S
#cat S -> S S
#term S -> "a"`;

export const SAMPLES: Record<string, { draft: string; input: string }> = {
  'Catalan 歧义 S→SS|a': {
    draft: DEFAULT_DRAFT,
    input: 'aaaa',
  },
  '空串与空推导环 S→S|ε': {
    draft: `NT: S
START: S
#loop S -> S
#eps S ->`,
    input: '',
  },
  '左递归表达式 S→Sa|a': {
    draft: `NT: S
START: S
#rec S -> S "a"
#base S -> "a"`,
    input: 'aaa',
  },
  '表情拼接（码点边界）': {
    draft: `NT: S
START: S
#cat S -> S S
#g S -> "😀"
#t S -> "👍"`,
    input: '😀👍😀',
  },
  '修复示例 A · S→a|bad · ad · k=1': {
    draft: `NT: S
START: S
#sa S -> "a"
#bad S -> "bad"`,
    input: 'ad',
  },
  '修复示例 B · 括号嵌套 S→(S)S|ε · (() · k=1': {
    draft: `NT: S
START: S
#pair S -> "(" S ")" S
#eps S ->`,
    input: '(()',
  },
};

function uid(): string {
  return 'exp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
}

export function useWorkbench() {
  const [experimentId] = useState(() => uid());
  const [experimentName, setExperimentName] = useState('未命名实验');
  const [draft, setDraftState] = useState(DEFAULT_DRAFT);
  const [input, setInputState] = useState('aaaa');
  const [draftVersion, setDraftVersion] = useState(1);
  const [inputVersion, setInputVersion] = useState(1);
  const [budgetLimit, setBudgetLimit] = useState(0);
  const [run, setRun] = useState<RunState>(IDLE_RUN);
  const [highlight, setHighlight] = useState<Highlight>({ productionId: null, nodeId: null, ranges: [] });
  const [rankText, setRankText] = useState('0');
  const [extraction, setExtraction] = useState<TreeExtraction | null>(null);
  const [history, setHistory] = useState<ExperimentRecord[]>([]);
  const [savedRunIds, setSavedRunIds] = useState<string[]>([]);
  const [saveMessage, setSaveMessage] = useState('');
  const [stepping, setStepping] = useState(false);
  const [storedRuns, setStoredRuns] = useState<StoredRun[]>([]);

  // ---- 文法最小编辑修复 ----
  const [repairK, setRepairKState] = useState(1);
  const [repairPref, setRepairPref] = useState<RepairPreference>('insert-first');
  const [repairRun, setRepairRun] = useState<{
    result: RepairResult | null;
    bound: { draftVersion: number; inputVersion: number; k: number; preference: RepairPreference };
    running: boolean;
  } | null>(null);
  const [repairArchive, setRepairArchive] = useState<StoredRepair[]>([]);
  const [repairMsg, setRepairMsg] = useState('');
  const repairCancelRef = useRef<RepairCancelToken | null>(null);
  const repairSeqRef = useRef(0);

  const runnerRef = useRef<{
    handle: StepHandle;
    getResult: () => DerivationResult | null;
    getFiniteInfo: () => FiniteInfo | null;
  } | null>(null);
  const runSeq = useRef(0);

  const compiled: CompiledGrammar = useMemo(
    () => compileGrammar(draft, draftVersion),
    [draft, draftVersion],
  );
  const tokenize = useMemo(() => tokenizeScalars(input), [input]);
  const tokens: InputToken[] = tokenize.ok ? tokenize.tokens : [];

  const stale =
    run.status !== 'idle' &&
    (run.runDraftVersion !== draftVersion || run.runInputVersion !== inputVersion);

  // ---- 版本化编辑 ----

  const setDraft = useCallback((text: string) => {
    setDraftState(text);
    setDraftVersion((v) => v + 1); // 改规则：规则身份升版，旧森林立即失效
    setExtraction(null);
    setHighlight({ productionId: null, nodeId: null, ranges: [] });
  }, []);

  const setInput = useCallback((text: string) => {
    setInputState(text);
    setInputVersion((v) => v + 1); // 单改输入：规则身份不变，运行版本另计
    setExtraction(null);
  }, []);

  const loadSample = useCallback((key: string) => {
    const s = SAMPLES[key];
    if (!s) return;
    setDraftState(s.draft);
    setDraftVersion((v) => v + 1);
    setInputState(s.input);
    setInputVersion((v) => v + 1);
    setRun(IDLE_RUN);
    runnerRef.current = null;
    setStepping(false);
    setExtraction(null);
    setRankText('0');
    setHighlight({ productionId: null, nodeId: null, ranges: [] });
    // 载入示例同时复位修复参数与旧建议（修复运行绑定文法/输入/k）
    repairSeqRef.current += 1;
    repairCancelRef.current = null;
    setRepairKState(1);
    setRepairPref('insert-first');
    setRepairRun(null);
    setRepairMsg('');
  }, []);

  const discardRun = useCallback(() => {
    runnerRef.current = null;
    setStepping(false);
    setRun(IDLE_RUN);
    setExtraction(null);
    setHighlight({ productionId: null, nodeId: null, ranges: [] });
  }, []);

  // ---- 运行 ----

  const startRunContext = useCallback((): {
    ok: boolean;
    cancelToken?: CancelToken;
    snapshot?: GrammarSnapshot;
    fingerprint?: string;
  } => {
    if (!compiled.eligible || !compiled.grammar || !tokenize.ok) return { ok: false };
    runnerRef.current = null;
    const mySeq = ++runSeq.current;
    const snap = snapshotGrammar(compiled.grammar, draftVersion, draft);
    const fingerprint = grammarFingerprint(draft);
    setRun({
      runId: mySeq,
      runDraftVersion: draftVersion,
      runInputVersion: inputVersion,
      inputSnapshot: input,
      draftFingerprint: fingerprint,
      status: 'running',
      events: [],
      liveSnapshot: null,
      result: null,
      finiteInfo: null,
      grammarSnapshot: snap,
    });
    setExtraction(null);
    setRankText('0');
    return { ok: true, snapshot: snap, fingerprint };
  }, [compiled, tokenize.ok, draftVersion, inputVersion, draft, input]);

  const runFull = useCallback(() => {
    const ctx = startRunContext();
    if (!ctx.ok || !compiled.grammar || !tokenize.ok) return;
    const parser = new ForestParser(compiled.grammar, tokenize.tokens, {
      budgetLimit: budgetLimit > 0 ? budgetLimit : 0,
    });
    const result = parser.runToEnd();
    const finiteInfo = result.rootId !== null ? computeFiniteInfo(result.nodes) : null;
    setStepping(false);
    setRun((prev) => {
      if (prev.runDraftVersion !== draftVersion || prev.runInputVersion !== inputVersion) {
        return prev; // 旧任务不能回填：编辑期间完成的运行丢弃
      }
      return {
        ...prev,
        status: result.status,
        events: result.events,
        liveSnapshot: null,
        result,
        finiteInfo,
      };
    });
  }, [startRunContext, compiled, tokenize, budgetLimit, draftVersion, inputVersion]);

  const startStepping = useCallback(() => {
    const ctx = startRunContext();
    if (!ctx.ok || !compiled.grammar || !tokenize.ok) return;
    runnerRef.current = createStepRunner(compiled.grammar, tokenize.tokens, {
      budgetLimit: budgetLimit > 0 ? budgetLimit : 0,
    });
    setStepping(true);
    setRun((prev) => ({ ...prev, status: 'running' }));
  }, [startRunContext, compiled, tokenize, budgetLimit]);

  const pullSnapshot = useCallback(() => {
    const r = runnerRef.current;
    if (!r) return;
    const snap = r.handle.snapshot();
    setRun((prev) =>
      prev.status === 'running' ? { ...prev, liveSnapshot: snap, events: snap ? snap.events : prev.events } : prev,
    );
  }, []);

  const stepOnce = useCallback(() => {
    const r = runnerRef.current;
    if (!r) return;
    const out = r.handle.next();
    if (out.done) {
      const result = r.getResult();
      const info = r.getFiniteInfo();
      runnerRef.current = null;
      setStepping(false);
      setRun((prev) => ({
        ...prev,
        status: result?.status ?? 'complete',
        result,
        finiteInfo: info,
        liveSnapshot: null,
        events: result?.events ?? prev.events,
      }));
    } else {
      pullSnapshot();
    }
  }, [pullSnapshot]);

  const drainToEnd = useCallback(() => {
    const r = runnerRef.current;
    if (!r) return;
    let guard = 0;
    while (guard++ < 1_000_000) {
      if (r.handle.next().done) break;
    }
    const result = r.getResult();
    const info = r.getFiniteInfo();
    runnerRef.current = null;
    setStepping(false);
    setRun((prev) => ({
      ...prev,
      status: result?.status ?? 'complete',
      result,
      finiteInfo: info,
      liveSnapshot: null,
      events: result?.events ?? prev.events,
    }));
  }, []);

  const cancelRun = useCallback(() => {
    const r = runnerRef.current;
    if (r) {
      r.handle.cancel();
      let guard = 0;
      while (guard++ < 1_000_000) {
        if (r.handle.next().done) break;
      }
      const result = r.getResult();
      const info = r.getFiniteInfo();
      runnerRef.current = null;
      setStepping(false);
      setRun((prev) => ({
        ...prev,
        status: 'cancelled',
        result,
        finiteInfo: info,
        liveSnapshot: null,
        events: result?.events ?? prev.events,
      }));
    } else {
      setStepping(false);
      setRun((prev) => (prev.status === 'running' ? { ...prev, status: 'cancelled' } : prev));
    }
  }, []);

  // ---- 高亮联动 ----

  const selectProduction = useCallback(
    (productionId: string | null, nodeId: number | null = null) => {
      if (!productionId) {
        setHighlight({ productionId: null, nodeId: null, ranges: [] });
        return;
      }
      const ranges: [number, number][] = [];
      const pool = run.result ?? run.liveSnapshot;
      if (pool) {
        for (const n of pool.nodes) {
          if (n.kind === 'packed' && n.productionId === productionId) {
            const owner = pool.nodes[n.ownerSymbolId];
            if (owner && owner.kind === 'symbol') ranges.push([owner.start, owner.end]);
          }
        }
      }
      setHighlight({ productionId, nodeId, ranges });
    },
    [run],
  );

  // ---- 有限树展开 ----

  const currentTreeCount = run.result?.finiteTreeCount ?? 0n;

  const expandRank = useCallback(
    (rank: bigint) => {
      if (!run.result || run.result.rootId === null || !run.finiteInfo || !tokenize.ok) {
        setExtraction(null);
        return;
      }
      if (rank < 0n || rank >= run.result.finiteTreeCount) {
        setExtraction(null);
        return;
      }
      setExtraction(unrankTree(run.result.rootId, run.result.nodes, rank, run.finiteInfo, tokenize.tokens));
    },
    [run, tokenize],
  );

  useEffect(() => {
    if (run.result && run.result.rootId !== null && run.result.finiteTreeCount > 0n) {
      try {
        const r = BigInt(rankText || '0');
        expandRank(r);
      } catch {
        setExtraction(null);
      }
    } else {
      setExtraction(null);
    }
  }, [run.result, run.finiteInfo, rankText, expandRank]);

  // ---- IndexedDB 持久化 ----

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await experimentsDB.list());
    } catch {
      setHistory([]);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    experimentsDB
      .list()
      .then((rows) => {
        if (alive) setHistory(rows);
      })
      .catch(() => {
        if (alive) setHistory([]);
      });
    experimentsDB
      .listAllRuns()
      .then((rows) => {
        if (alive) setStoredRuns(rows);
      })
      .catch(() => {
        if (alive) setStoredRuns([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const saveExperiment = useCallback(async () => {
    const rec: ExperimentRecord = {
      id: experimentId,
      name: experimentName,
      draft,
      input,
      draftVersion,
      inputVersion,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await experimentsDB.put(rec);
    await refreshHistory();
    setSaveMessage(`实验 “${experimentName}” 已存入 IndexedDB（${rec.updatedAt.slice(11, 19)}）`);
  }, [experimentId, experimentName, draft, input, draftVersion, inputVersion, refreshHistory]);

  const saveCurrentRun = useCallback(async () => {
    if (!run.result || !run.grammarSnapshot) {
      setSaveMessage('当前没有可保存的已完成/已停止运行');
      return;
    }
    const id = `run-${run.runId}-${Date.now().toString(36)}`;
    const stored: StoredRun = {
      id,
      experimentId,
      createdAt: new Date().toISOString(),
      draftVersion: run.runDraftVersion,
      inputVersion: run.runInputVersion,
      draftSnapshot: draft,
      inputSnapshot: run.inputSnapshot,
      grammarSnapshot: run.grammarSnapshot,
      result: run.result,
    };
    await experimentsDB.saveRun(stored);
    setSavedRunIds((prev) => [...prev, id]);
    setStoredRuns(await experimentsDB.listAllRuns());
    setSaveMessage(`运行留档已保存（绑定输入 ${run.inputSnapshot.length} 个 UTF-16 码元，不会回填新文本）`);
  }, [run, experimentId]);

  /** 恢复留档：用留档自带的文法/输入快照复位版本，并还原其森林（不重放旧任务到新文本） */
  const restoreRun = useCallback(
    async (runId: string) => {
      const stored = await experimentsDB.loadRun(runId);
      if (!stored) {
        setSaveMessage('该运行留档已不存在');
        return;
      }
      const mySeq = ++runSeq.current;
      runnerRef.current = null;
      setStepping(false);
      setDraftState(stored.draftSnapshot);
      setDraftVersion(stored.draftVersion);
      setInputState(stored.inputSnapshot);
      setInputVersion(stored.inputVersion);
      const finiteInfo =
        stored.result.rootId !== null ? computeFiniteInfo(stored.result.nodes) : null;
      setRun({
        runId: mySeq,
        runDraftVersion: stored.draftVersion,
        runInputVersion: stored.inputVersion,
        inputSnapshot: stored.inputSnapshot,
        draftFingerprint: stored.grammarSnapshot.draftFingerprint,
        status: stored.result.status,
        events: stored.result.events,
        liveSnapshot: null,
        result: stored.result,
        finiteInfo,
        grammarSnapshot: stored.grammarSnapshot,
      });
      setExtraction(null);
      setRankText('0');
      setHighlight({ productionId: null, nodeId: null, ranges: [] });
      setSaveMessage(`已恢复运行留档 ${runId}：文法与输入均复位为该任务启动时的快照`);
    },
    [],
  );

  // ---- 文法最小编辑修复：运行绑定 / 留档 / 恢复 / 确认采用 ----

  const refreshRepairArchive = useCallback(async () => {
    try {
      setRepairArchive(await experimentsDB.listRepairs());
    } catch {
      setRepairArchive([]);
    }
  }, []);

  useEffect(() => {
    void refreshRepairArchive();
  }, [refreshRepairArchive]);

  const setRepairK = useCallback((value: number) => {
    setRepairKState(Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
  }, []);

  const buildParseBasis = useCallback((): StoredRepair['parseBasis'] => {
    const rr = run.result;
    // 只收录与当前文法/输入版本一致的主解析失败依据，避免把旧运行的失败嫁接到新修复
    if (!rr || run.runDraftVersion !== draftVersion || run.runInputVersion !== inputVersion) {
      return null;
    }
    return {
      status: rr.status,
      accepted: rr.accepted,
      failureCount: rr.failures.length,
      failures: rr.failures.slice(0, 50).map((f) => ({
        productionId: f.productionId,
        start: f.start,
        end: f.end,
        rhsIndex: f.rhsIndex,
        message: f.message,
      })),
    };
  }, [run.result, run.runDraftVersion, run.runInputVersion, draftVersion, inputVersion]);

  const runRepair = useCallback(() => {
    if (!compiled.eligible || !compiled.grammar || !tokenize.ok) {
      setRepairMsg('文法未通过编译或输入无法分词，无法运行修复');
      return;
    }
    const grammar = compiled.grammar;
    const seq = ++repairSeqRef.current;
    const cancel: RepairCancelToken = { cancelled: false };
    repairCancelRef.current = cancel;
    const bound = {
      draftVersion,
      inputVersion,
      k: repairK,
      preference: repairPref,
    };
    setRepairMsg('');
    setRepairRun({ result: null, bound, running: true });
    // 延迟一拍让“计算中”状态先绘制；求解本身是有限图上的同步 DP
    window.setTimeout(() => {
      if (seq !== repairSeqRef.current) return;
      const result = computeRepair(grammar, input, repairK, repairPref, {
        cancel,
        grammarFingerprint: grammarFingerprint(draft),
      });
      if (seq !== repairSeqRef.current) return;
      repairCancelRef.current = null;
      setRepairRun({ result, bound, running: false });
      if (result.status === 'optimal') {
        setRepairMsg(
          `修复完成：到文法语言的最少编辑数 δ=${result.distance}（k=${repairK}）；首选「${
            result.primary?.output === '' ? 'ε（空串）' : result.primary?.output ?? ''
          }」${result.primary?.verified ? '已通过脚本重放 + 基础解析器整串接受双重核验' : '未通过独立核验'}。`,
        );
      } else if (result.status === 'none-within-k') {
        setRepairMsg(`k=${repairK} 内无修复：精确最少编辑数 δ=${result.distance} > k（已由不动点排除全部 ≤k 路径）。`);
      } else if (result.status === 'language-empty') {
        setRepairMsg('该文法起始符语言为空：任何 k 都不存在可接受的修复串。');
      } else if (result.status === 'search-budget') {
        setRepairMsg('修复计算触达工作预算：已保留候选并标记未证最优，不能据此宣称无修复。');
      } else if (result.status === 'cancelled') {
        setRepairMsg('修复计算已取消，保留取消前已得候选。');
      } else {
        setRepairMsg(result.message);
      }
    }, 24);
  }, [
    compiled,
    tokenize.ok,
    input,
    draft,
    draftVersion,
    inputVersion,
    repairK,
    repairPref,
  ]);

  const cancelRepair = useCallback(() => {
    const token = repairCancelRef.current;
    if (token) token.cancelled = true;
    repairSeqRef.current += 1; // 丢弃尚未回填的延迟结果
    setRepairRun((prev) => (prev ? { ...prev, running: false } : prev));
    setRepairMsg('已请求取消修复计算');
  }, []);

  const saveRepairArchive = useCallback(async () => {
    if (!repairRun?.result) {
      setRepairMsg('当前没有可保存的修复结果，请先运行修复');
      return;
    }
    const rec: StoredRepair = {
      id: 'repair-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36),
      experimentId,
      name: experimentName,
      createdAt: new Date().toISOString(),
      draftSnapshot: draft,
      inputSnapshot: input,
      draftVersion: repairRun.bound.draftVersion,
      inputVersion: repairRun.bound.inputVersion,
      k: repairRun.bound.k,
      preference: repairRun.bound.preference,
      result: repairRun.result,
      parseBasis: buildParseBasis(),
    };
    await experimentsDB.saveRepair(rec);
    await refreshRepairArchive();
    setRepairMsg(
      `修复留档已保存（${rec.id}）：绑定原输入 ${rec.inputSnapshot.length} 个 UTF-16 码元、k=${rec.k}，原错误输入与失败依据一并存档，恢复时按文本复位。`,
    );
  }, [
    repairRun,
    experimentId,
    experimentName,
    draft,
    input,
    buildParseBasis,
    refreshRepairArchive,
  ]);

  const restoreRepairArchive = useCallback(
    async (repairId: string) => {
      const rec = await experimentsDB.loadRepair(repairId);
      if (!rec) {
        setRepairMsg('该修复留档已不存在');
        return;
      }
      repairSeqRef.current += 1;
      repairCancelRef.current = null;
      // 只凭存档自带的文法/输入文本快照复位，绝不使用旧高亮位置还原新输入
      setDraftState(rec.draftSnapshot);
      setDraftVersion(rec.draftVersion);
      setInputState(rec.inputSnapshot);
      setInputVersion(rec.inputVersion);
      setRepairKState(rec.k);
      setRepairPref(rec.preference);
      setRepairRun({
        result: rec.result,
        bound: {
          draftVersion: rec.draftVersion,
          inputVersion: rec.inputVersion,
          k: rec.k,
          preference: rec.preference,
        },
        running: false,
      });
      setExtraction(null);
      setRankText('0');
      setHighlight({ productionId: null, nodeId: null, ranges: [] });
      await refreshRepairArchive();
      setRepairMsg(`已恢复修复留档 ${repairId}：文法与原错误输入均按存档文本复位，可查看脚本/修复串/推导或重新确认采用。`);
    },
    [refreshRepairArchive],
  );

  const removeRepairArchive = useCallback(
    async (repairId: string) => {
      await experimentsDB.removeRepair(repairId);
      await refreshRepairArchive();
      setRepairMsg(`已删除修复留档 ${repairId}`);
    },
    [refreshRepairArchive],
  );

  /** 确认采用：绑定闸门 + 独立重核验通过后，只创建一个新的输入实验并载入修复串 */
  const confirmRepair = useCallback(
    async (candidateId: string) => {
      if (!repairRun?.result) {
        setRepairMsg('当前没有修复结果');
        return;
      }
      const { result, bound } = repairRun;
      if (
        bound.draftVersion !== draftVersion ||
        bound.inputVersion !== inputVersion ||
        bound.k !== repairK
      ) {
        setRepairMsg('修复运行绑定的文法/输入/k 已变化：旧建议不能采用，请按当前参数重新运行修复。');
        return;
      }
      const pool: RepairCandidate[] = [
        result.primary,
        result.alternative,
        result.nearest,
        ...result.candidates,
      ].filter((c): c is RepairCandidate => c !== null);
      const cand = pool.find((c) => c.id === candidateId);
      if (!cand) {
        setRepairMsg('未找到该修复候选');
        return;
      }
      if (!compiled.grammar || !tokenize.ok) {
        setRepairMsg('当前文法/输入不可用，无法独立核验');
        return;
      }
      // 独立把候选脚本交回基础解析器核整串接受，并重放脚本算代价
      const verification = verifyRepairCandidate(compiled.grammar, input, cand);
      if (!verification.ok) {
        setRepairMsg('独立核验未通过，不能采用：' + verification.errors.join('；'));
        return;
      }
      const nowIso = new Date().toISOString();
      const archiveId = 'repair-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
      const newExperimentId = uid();
      const newName = `${experimentName} · 修复 ${cand.cost}步`;
      const archiveRec: StoredRepair = {
        id: archiveId,
        experimentId,
        name: experimentName,
        createdAt: nowIso,
        draftSnapshot: draft,
        inputSnapshot: input,
        draftVersion: bound.draftVersion,
        inputVersion: bound.inputVersion,
        k: bound.k,
        preference: bound.preference,
        result,
        parseBasis: buildParseBasis(),
        adopted: { output: cand.output, candidateId: cand.id, experimentRecordId: newExperimentId, adoptedAt: nowIso },
      };
      const experimentRec: ExperimentRecord = {
        id: newExperimentId,
        name: newName,
        draft,
        input: cand.output,
        draftVersion,
        inputVersion,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await experimentsDB.saveRepair(archiveRec);
      await experimentsDB.put(experimentRec);
      await refreshHistory();
      await refreshRepairArchive();
      // 只把“修复串”作为新输入载入为新实验；原错误输入保留在修复留档中可查
      setExperimentName(newName);
      setInput(cand.output);
      setRepairMsg(
        `已创建新输入实验「${newName}」并载入修复串（${cand.output.length} 个标量，${cand.cost} 步，核验通过）；原错误输入与失败依据保存在修复留档 ${archiveId}。`,
      );
    },
    [
      repairRun,
      draftVersion,
      inputVersion,
      repairK,
      compiled.grammar,
      tokenize.ok,
      input,
      draft,
      experimentId,
      experimentName,
      buildParseBasis,
      refreshHistory,
      refreshRepairArchive,
      setInput,
    ],
  );

  return {
    experimentName,
    setExperimentName,
    draft,
    setDraft,
    input,
    setInput,
    draftVersion,
    inputVersion,
    budgetLimit,
    setBudgetLimit,
    compiled,
    tokenize,
    tokens,
    run,
    stale,
    stepping,
    highlight,
    selectProduction,
    rankText,
    setRankText,
    extraction,
    currentTreeCount,
    runFull,
    startStepping,
    stepOnce,
    drainToEnd,
    cancelRun,
    discardRun,
    loadSample,
    history,
    refreshHistory,
    storedRuns,
    restoreRun,
    saveExperiment,
    saveCurrentRun,
    savedRunIds,
    saveMessage,
    repairK,
    setRepairK,
    repairPref,
    setRepairPref,
    repairRun,
    repairArchive,
    repairMsg,
    runRepair,
    cancelRepair,
    saveRepairArchive,
    restoreRepairArchive,
    removeRepairArchive,
    confirmRepair,
  };
}

export type Workbench = ReturnType<typeof useWorkbench>;
