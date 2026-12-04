import { describe, expect, it } from 'vitest';
import { tokenizeScalars } from './tokens';
import { compileGrammar } from './compiler';
import { ForestParser } from './parser';
import { runPipeline, createStepRunner } from './pipeline';
import { computeFiniteInfo, unrankTree } from './tree';

const CATALAN_DRAFT = `
NT: S
START: S
#p1 S -> S S
#p2 S -> "a"
`;

function parse(draft: string, input: string, opts = {}) {
  const compiled = compileGrammar(draft, 1);
  if (!compiled.eligible || !compiled.grammar) {
    throw new Error('文法不可编译: ' + JSON.stringify(compiled.diagnostics));
  }
  const tz = tokenizeScalars(input);
  if (!tz.ok) throw new Error(tz.error.message);
  return new ForestParser(compiled.grammar, tz.tokens, opts).runToEnd();
}

describe('Unicode 标量分词', () => {
  it('按标量切分并保留 UTF-16 半开偏移，表情不被拆', () => {
    const r = tokenizeScalars('a😀b');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tokens.map((t) => t.scalar)).toEqual(['a', '😀', 'b']);
    expect(r.tokens[1]!.utf16Start).toBe(1);
    expect(r.tokens[1]!.utf16End).toBe(3);
    expect(r.tokens[1]!.codePoint).toBe(0x1f600);
    expect(r.tokens[2]!.utf16Start).toBe(3);
  });

  it('孤立高代理项报错并给出偏移', () => {
    const r = tokenizeScalars('a' + String.fromCharCode(0xd800));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.utf16Offset).toBe(1);
  });

  it('孤立低代理项报错', () => {
    const r = tokenizeScalars(String.fromCharCode(0xdc00) + 'x');
    expect(r.ok).toBe(false);
  });

  it('组合字符序列按标量逐个成词', () => {
    const r = tokenizeScalars('e' + String.fromCharCode(0x0301)); // e + combining acute
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tokens.length).toBe(2);
  });
});

describe('文法编译器', () => {
  it('未声明的右侧引用一律拒绝', () => {
    const c = compileGrammar('NT: S\nSTART: S\nS -> A', 1);
    expect(c.eligible).toBe(false);
    expect(c.diagnostics.some((d) => d.severity === 'error' && d.message.includes('未声明'))).toBe(true);
  });

  it('未声明的左部拒绝', () => {
    const c = compileGrammar('NT: S\nSTART: S\nA -> "a"', 1);
    expect(c.eligible).toBe(false);
  });

  it('显式稳定编号重复时报错', () => {
    const c = compileGrammar('NT: S\nSTART: S\n#x S -> "a"\n#x S -> "b"', 1);
    expect(c.eligible).toBe(false);
    expect(c.diagnostics.some((d) => d.message.includes('重复'))).toBe(true);
  });

  it('空右侧表示空串产生式，无显式编号时按行生成稳定编号', () => {
    const c = compileGrammar('NT: S\nSTART: S\nS -> \nS -> "a"', 1);
    expect(c.eligible).toBe(true);
    expect(c.grammar?.productions[0]!.rhs).toEqual([]);
    expect(c.grammar?.productions[0]!.id).toBe('L3');
  });

  it('缺少 START 拒绝；起始符未声明拒绝', () => {
    expect(compileGrammar('NT: S\nS -> "a"', 1).eligible).toBe(false);
    expect(compileGrammar('NT: S\nSTART: T\nS -> "a"', 1).eligible).toBe(false);
  });

  it('终结符字面量中的孤立代理项拒绝', () => {
    const c = compileGrammar(
      'NT: S\nSTART: S\nS -> "' + String.fromCharCode(0xd800) + '"',
      1,
    );
    expect(c.eligible).toBe(false);
  });

  it('注释（# 后空白）被忽略，含箭头的注释不被误判为产生式；#id 仍是显式编号', () => {
    const draft = [
      '# 这是注释 S -> S S',
      'NT: S',
      'START: S',
      '#p1 S -> "a"',
      '#',
    ].join('\n');
    const c = compileGrammar(draft, 1);
    expect(c.eligible).toBe(true);
    expect(c.grammar?.productions).toHaveLength(1);
    expect(c.grammar?.productions[0]!.id).toBe('p1');
  });
});

describe('歧义 Catalan：S→SS, S→a，长度 1..8', () => {
  const catalan = [1n, 1n, 2n, 5n, 14n, 42n, 132n, 429n];
  for (let n = 1; n <= 8; n++) {
    it(`a^${n} 有 ${catalan[n - 1]} 棵有限树`, () => {
      const r = parse(CATALAN_DRAFT, 'a'.repeat(n));
      expect(r.accepted).toBe(true);
      expect(r.finiteTreeCount).toBe(catalan[n - 1]);
      expect(r.infiniteDerivations).toBe(false);
    });
  }

  it('4 个 a 恰有 5 棵有限树，且森林共享相同子区间', () => {
    const r = parse(CATALAN_DRAFT, 'aaaa');
    expect(r.finiteTreeCount).toBe(5n);
    // 每个非空跨度 [i,j) 只驻留一个 S 符号节点：10 个非空跨度
    const syms = r.nodes.filter((x) => x.kind === 'symbol');
    expect(syms.length).toBe(10);
    const keys = new Set(syms.map((x) => (x.kind === 'symbol' ? `${x.start}-${x.end}` : '')));
    expect(keys.size).toBe(10);
  });

  it('每棵树逐叶还原都等于原输入，且选择路径完整', () => {
    const draft = CATALAN_DRAFT;
    const compiled = compileGrammar(draft, 1);
    const tz = tokenizeScalars('aaaa');
    expect(tz.ok).toBe(true);
    if (!tz.ok || !compiled.grammar) return;
    const r = new ForestParser(compiled.grammar, tz.tokens).runToEnd();
    const info = computeFiniteInfo(r.nodes);
    expect(r.rootId).not.toBeNull();
    const reconstructions = new Set<string>();
    for (let k = 0n; k < r.finiteTreeCount; k++) {
      const ext = unrankTree(r.rootId!, r.nodes, k, info, tz.tokens);
      expect(ext.reconstructMatchesRoot).toBe(true);
      expect(ext.reconstructed).toBe('aaaa');
      expect(ext.path.length).toBeGreaterThan(0);
      // 选择路径每步都落在实际存在的符号节点与备选中
      for (const step of ext.path) {
        expect(step.alternativeIndex).toBeLessThan(step.finiteAlternativeCount);
      }
      reconstructions.add(JSON.stringify(ext.tree));
    }
    // 5 棵树结构互不相同（不是第一棵被冒充成全部）
    expect(reconstructions.size).toBe(5);
  });
});

describe('空串与空推导环 S→S | S→ε', () => {
  const DRAFT = `
NT: S
START: S
#loop S -> S
#eps S ->
`;

  it('空串被接受，存在无限推导但保留有限带环森林，有限树计数为 1（ε 树）', () => {
    const r = parse(DRAFT, '');
    expect(r.accepted).toBe(true);
    expect(r.infiniteDerivations).toBe(true);
    expect(r.finiteTreeCount).toBe(1n);
    expect(r.cycles.length).toBeGreaterThan(0);
    expect(r.cycles[0]!.description).toContain('loop');
    // 环边被显式标注，且不出现无限节点
    const packed = r.nodes.filter((n) => n.kind === 'packed') as Extract<
      (typeof r.nodes)[number],
      { kind: 'packed' }
    >[];
    expect(packed.some((p) => p.cyclic)).toBe(true);
    expect(r.nodes.length).toBeLessThan(20);
  });

  it('非空输入无推导时拒绝并给出失败跨度', () => {
    const r = parse(DRAFT, 'a');
    expect(r.accepted).toBe(false);
    expect(r.status).toBe('complete');
    expect(r.failures.length).toBeGreaterThan(0);
  });

  it('两级环 A→B→A 与 A→ε：定位环且 ε 仍给出 1 棵有限树', () => {
    const draft = `
NT: A, B
START: A
#ab A -> B
#ba B -> A
#eps A ->
`;
    const r = parse(draft, '');
    expect(r.accepted).toBe(true);
    expect(r.infiniteDerivations).toBe(true);
    expect(r.finiteTreeCount).toBe(1n);
    const syms = r.cycles[0]!.symbolPath.map((id) => {
      const n = r.nodes[id]!;
      return n.kind === 'symbol' ? n.symbol : '';
    });
    expect(syms[0]).toBe(syms[syms.length - 1]);
  });

  it('零长闭包：B→A, A→ε，起始 B 接受空串', () => {
    const draft = `
NT: A, B
START: B
B -> A
A ->
`;
    const r = parse(draft, '');
    expect(r.accepted).toBe(true);
    expect(r.finiteTreeCount).toBe(1n);
  });
});

describe('左递归与重复身份', () => {
  it('左递归 S→Sa | a 解析 aaa 唯一', () => {
    const draft = `
NT: S
START: S
S -> S "a"
S -> "a"
`;
    const r = parse(draft, 'aaa');
    expect(r.accepted).toBe(true);
    expect(r.finiteTreeCount).toBe(1n);
  });

  it('同一文本规则可有不同身份：两条 S→a 产生两个备选、两棵树', () => {
    const draft = `
NT: S
START: S
#r1 S -> "a"
#r2 S -> "a"
`;
    const r = parse(draft, 'a');
    expect(r.accepted).toBe(true);
    expect(r.finiteTreeCount).toBe(2n);
    const root = r.nodes[r.rootId!] as Extract<(typeof r.nodes)[number], { kind: 'symbol' }>;
    expect(root.alternatives.length).toBe(2);
    const prodIds = root.alternatives.map((pid) => {
      const p = r.nodes[pid]!;
      return p.kind === 'packed' ? p.productionId : '';
    });
    expect(prodIds.sort()).toEqual(['r1', 'r2']);
  });

  it('空串产生式与拼接混用：S→SS | ε 对空串 1 棵、对 aa 两棵', () => {
    const draft = `
NT: S
START: S
#cat S -> S S
#eps S ->
#term S -> "a"
`;
    expect(parse(draft, '').finiteTreeCount).toBe(1n);
    // aa: 非空跨度上 ε 只能形成环边（不计有限树），有限括号结构为 Catalan C1=1
    const r = parse(draft, 'aa');
    expect(r.accepted).toBe(true);
    expect(r.finiteTreeCount).toBe(1n);
    // 但零跨度 S[0,0)、S[1,1)、S[2,2) 均因 ε 驻留
    expect(r.coverage.filter((c) => c.start === c.end).length).toBe(3);
  });
});

describe('无推导 / 预算 / 取消', () => {
  it('无推导：S→a 输入 b 被拒绝且记录失败组合', () => {
    const r = parse('NT: S\nSTART: S\nS -> "a"', 'b');
    expect(r.accepted).toBe(false);
    expect(r.status).toBe('complete');
    expect(r.failures.some((f) => f.message.includes('拒绝') || f.rhsIndex === 0)).toBe(true);
  });

  it('预算用尽只称未完成，不把未发现推导当拒绝', () => {
    const r = parse(CATALAN_DRAFT, 'aaaa', { budgetLimit: 3 });
    expect(r.status).toBe('incomplete');
    expect(r.accepted).toBe(false);
    // 未完成时不得产生“起始符拒绝整串”的失败结论
    expect(r.failures.some((f) => f.productionId === '(start)')).toBe(false);
    expect(r.stats.budgetUsed).toBeGreaterThan(3);
  });

  it('取消后状态为 cancelled，保留已生成的部分森林', () => {
    const compiled = compileGrammar(CATALAN_DRAFT, 1);
    const tz = tokenizeScalars('aaaaa');
    expect(tz.ok && compiled.grammar).toBeTruthy();
    if (!tz.ok || !compiled.grammar) return;
    const cancel = { cancelled: true };
    const r = new ForestParser(compiled.grammar, tz.tokens, { cancel }).runToEnd();
    expect(r.status).toBe('cancelled');
    expect(r.nodes.length).toBeGreaterThan(0);
  });
});

describe('单步驱动与驻留可见性', () => {
  it('逐步产生实际状态事件，结束后得到完整结果', () => {
    const compiled = compileGrammar(CATALAN_DRAFT, 1);
    const tz = tokenizeScalars('aa');
    expect(tz.ok && compiled.grammar).toBeTruthy();
    if (!tz.ok || !compiled.grammar) return;
    const runner = createStepRunner(compiled.grammar, tz.tokens);
    const kinds: string[] = [];
    let guard = 0;
    while (guard++ < 10000) {
      const r = runner.handle.next();
      if (r.done) break;
      if (r.value) kinds.push(r.value.kind);
    }
    expect(kinds).toContain('predict');
    expect(kinds).toContain('complete');
    expect(kinds).toContain('closure-round');
    const result = runner.getResult()!;
    expect(result.accepted).toBe(true);
    expect(result.finiteTreeCount).toBe(1n); // aa → Catalan C1 = 1
    // 覆盖矩阵列出已完成跨度
    expect(result.coverage.some((c) => c.start === 0 && c.end === 2)).toBe(true);
  });

  it('单步途中取消可中断', () => {
    const compiled = compileGrammar(CATALAN_DRAFT, 1);
    const tz = tokenizeScalars('aaaaaaaa');
    if (!tz.ok || !compiled.grammar) throw new Error('setup');
    const runner = createStepRunner(compiled.grammar, tz.tokens);
    runner.handle.cancel();
    let guard = 0;
    while (guard++ < 10000) {
      if (runner.handle.next().done) break;
    }
    expect(runner.getResult()!.status).toBe('cancelled');
  });
});

describe('端到端管线', () => {
  it('编译失败或分词失败时不产生森林', () => {
    const bad = runPipeline('NT: S\nSTART: S\nS -> U', 'a', 1);
    expect(bad.result).toBeNull();
    const bad2 = runPipeline(CATALAN_DRAFT, String.fromCharCode(0xd800), 1);
    expect(bad2.result).toBeNull();
    expect(bad2.tokenize.ok).toBe(false);
  });

  it('表情输入端到端：S→S S | 😀 | 👍 解析 😀👍 并还原', () => {
    const draft = `
NT: S
START: S
#cat S -> S S
#e1 S -> "😀"
#e2 S -> "👍"
`;
    const compiled = compileGrammar(draft, 1);
    const tz = tokenizeScalars('😀👍');
    if (!tz.ok || !compiled.grammar) throw new Error('setup');
    const r = new ForestParser(compiled.grammar, tz.tokens).runToEnd();
    expect(r.accepted).toBe(true);
    const info = computeFiniteInfo(r.nodes);
    const ext = unrankTree(r.rootId!, r.nodes, 0n, info, tz.tokens);
    expect(ext.reconstructed).toBe('😀👍');
    expect(ext.leaves.map((l) => l.tokenIndex)).toEqual([0, 1]);
  });
});
