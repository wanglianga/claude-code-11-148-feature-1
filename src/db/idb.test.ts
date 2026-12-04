// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { experimentsDB, type ExperimentRecord } from './idb';
import type { StoredRun } from '../core/serialize';

describe('IndexedDB 实验与运行留档', () => {
  it('实验保存/列出/删除，且删除实验级联清理运行留档', async () => {
    const rec: ExperimentRecord = {
      id: 'exp-1',
      name: '持久化测试',
      draft: 'NT: S\nSTART: S\nS -> "a"',
      input: 'a',
      draftVersion: 1,
      inputVersion: 2,
      createdAt: '2026-12-04T00:00:00.000Z',
      updatedAt: '2026-12-04T00:01:00.000Z',
    };
    await experimentsDB.put(rec);
    const list = await experimentsDB.list();
    expect(list.some((x) => x.id === 'exp-1' && x.name === '持久化测试')).toBe(true);

    const run: StoredRun = {
      id: 'run-1',
      experimentId: 'exp-1',
      createdAt: '2026-12-04T00:02:00.000Z',
      draftVersion: 1,
      inputVersion: 2,
      draftSnapshot: 'NT: S\nSTART: S\nS -> "a"',
      inputSnapshot: 'a',
      grammarSnapshot: {
        nonterminals: ['S'],
        startSymbol: 'S',
        productions: [],
        draftVersion: 1,
        draftFingerprint: 'fp',
      },
      result: {
        status: 'complete',
        nodes: [],
        rootId: null,
        accepted: true,
        finiteTreeCount: 1n,
        finiteTreeCountCapped: false,
        infiniteDerivations: false,
        cycles: [],
        failures: [],
        coverage: [],
        stats: {
          budgetUsed: 0,
          budgetLimit: 0,
          spanAttempts: 0,
          closureRounds: 0,
          predictEvents: 0,
          completeEvents: 0,
          symbolNodes: 0,
          packedNodes: 0,
          terminalNodes: 0,
          failuresTruncated: false,
        },
        tokenCount: 1,
        events: [],
      },
    };
    await experimentsDB.saveRun(run);
    const runs = await experimentsDB.listRuns('exp-1');
    expect(runs).toHaveLength(1);
    // bigint 经安全 JSON 编码后读回复活
    const loaded = await experimentsDB.loadRun('run-1');
    expect(loaded?.result.finiteTreeCount).toBe(1n);
    expect(loaded?.inputSnapshot).toBe('a');

    await experimentsDB.remove('exp-1');
    expect(await experimentsDB.listRuns('exp-1')).toHaveLength(0);
    expect(await experimentsDB.loadRun('run-1')).toBeNull();
  });
});
