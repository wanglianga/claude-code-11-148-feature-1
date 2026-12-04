import { describe, expect, it } from 'vitest';
import {
  buildProjectFile,
  buildTreeExport,
  grammarFingerprint,
  parseProjectFile,
  recomputeTreeFromExport,
  safeParse,
  safeStringify,
} from './serialize';
import { runPipeline } from './pipeline';
import { computeFiniteInfo, unrankTree } from './tree';
import { tokenizeScalars } from './tokens';
import { compileGrammar } from './compiler';
import { ForestParser } from './parser';

const DRAFT = `
NT: S
START: S
#cat S -> S S
#term S -> "a"
`;

describe('工程 JSON 与读回重算', () => {
  it('bigint 安全编解码往返', () => {
    const obj = { n: 123456789012345678901234567890n, s: 'ok', a: [1n, 2n] };
    const back = safeParse(safeStringify(obj)) as typeof obj;
    expect(back.n).toBe(obj.n);
    expect(back.a).toEqual([1n, 2n]);
  });

  it('导出工程文件后读回，重算森林得到相同结论（aaaa=5）', () => {
    const file = buildProjectFile('t1', DRAFT, 'aaaa', '2026-12-04T00:00:00.000Z');
    const text = safeStringify(file);
    const parsed = parseProjectFile(safeParse(text));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const pipe = runPipeline(parsed.file.draft, parsed.file.input, 99);
    expect(pipe.result?.accepted).toBe(true);
    expect(pipe.result?.finiteTreeCount).toBe(5n);
  });

  it('格式不符或字段缺失被拒绝', () => {
    expect(parseProjectFile({ format: 'other' }).ok).toBe(false);
    expect(parseProjectFile({ format: 'grammar-forest-workbench/project' }).ok).toBe(false);
  });

  it('规则指纹：内容不变则稳定，改任意字符即变', () => {
    const f1 = grammarFingerprint(DRAFT);
    expect(grammarFingerprint(DRAFT)).toBe(f1);
    expect(grammarFingerprint(DRAFT + '\n')).not.toBe(f1);
    expect(grammarFingerprint(DRAFT.replace('#term', '#base'))).not.toBe(f1);
  });
});

describe('树导出与选择路径还原', () => {
  it('导出第 k 棵树后，仅凭导出文件可重算并逐叶还原同一棵树', () => {
    const compiled = compileGrammar(DRAFT, 1);
    const tz = tokenizeScalars('aaaa');
    if (!compiled.grammar || !tz.ok) throw new Error('setup');
    const result = new ForestParser(compiled.grammar, tz.tokens).runToEnd();
    const info = computeFiniteInfo(result.nodes);

    for (const rank of [0n, 1n, 4n]) {
      const ext = unrankTree(result.rootId!, result.nodes, rank, info, tz.tokens);
      const treeFile = buildTreeExport('t1', DRAFT, 'aaaa', ext, rank, '2026-12-04T00:00:00.000Z');
      expect(treeFile.selectionPath.length).toBe(ext.path.length);
      const back = recomputeTreeFromExport(treeFile);
      expect(back.ok).toBe(true);
      if (!back.ok) return;
      expect(back.extraction.reconstructed).toBe('aaaa');
      expect(back.extraction.reconstructMatchesRoot).toBe(true);
      expect(back.extraction.leaves.map((l) => l.tokenIndex)).toEqual([0, 1, 2, 3]);
      // 选择路径逐节点一致
      expect(back.extraction.path.map((p) => p.alternativeIndex)).toEqual(
        ext.path.map((p) => p.alternativeIndex),
      );
    }
  });

  it('不同秩导出的树结构互不相同', () => {
    const compiled = compileGrammar(DRAFT, 1);
    const tz = tokenizeScalars('aaaa');
    if (!compiled.grammar || !tz.ok) throw new Error('setup');
    const result = new ForestParser(compiled.grammar, tz.tokens).runToEnd();
    const info = computeFiniteInfo(result.nodes);
    const shapes = new Set<string>();
    for (let rank = 0n; rank < 5n; rank++) {
      const ext = unrankTree(result.rootId!, result.nodes, rank, info, tz.tokens);
      shapes.add(JSON.stringify(ext.tree, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    }
    expect(shapes.size).toBe(5);
  });
});
