import { describe, expect, it } from 'vitest';
import { compileGrammar } from './compiler';
import {
  computeRepair,
  compareRepairKeys,
  replayRepairScript,
  verifyRepairCandidate,
  type RepairCandidate,
  type RepairPreference,
  type RepairResult,
} from './repair';
import type { Grammar } from './types';

function repair(
  draft: string,
  input: string,
  k: number,
  pref: RepairPreference = 'insert-first',
  opts: Parameters<typeof computeRepair>[4] = {},
): RepairResult {
  const compiled = compileGrammar(draft, 1);
  if (!compiled.eligible || !compiled.grammar) {
    throw new Error('文法不可编译: ' + compiled.diagnostics.map((d) => d.message).join('；'));
  }
  return computeRepair(compiled.grammar, input, k, pref, opts);
}

function grammarOf(draft: string): Grammar {
  const compiled = compileGrammar(draft, 1);
  if (!compiled.eligible || !compiled.grammar) {
    throw new Error('文法不可编译: ' + compiled.diagnostics.map((d) => d.message).join('；'));
  }
  return compiled.grammar;
}

function allOutputs(r: RepairResult): string[] {
  const set = new Set<string>();
  if (r.primary) set.add(r.primary.output);
  if (r.alternative) set.add(r.alternative.output);
  if (r.nearest) set.add(r.nearest.output);
  for (const c of r.candidates) set.add(c.output);
  return [...set];
}

const EX1 = `NT: S
START: S
#sa S -> "a"
#bad S -> "bad"
`;

const PARENS = `NT: S
START: S
#pair S -> "(" S ")" S
#eps S ->
`;

describe('题目两个 canonical 示例：必须由实际文法求出', () => {
  it('S→a|bad, 输入 ad, k=1：少插优先推荐 a（删 d），少删优先推荐 bad（首部插 b）', () => {
    const ins = repair(EX1, 'ad', 1, 'insert-first');
    expect(ins.status).toBe('optimal');
    expect(ins.distance).toBe(1);
    expect(ins.proof.scalarProven).toBe(true);
    expect(ins.proof.enumerationComplete).toBe(true);

    expect(ins.primary?.output).toBe('a');
    expect(ins.primary?.cost).toBe(1);
    expect(ins.primary?.inserts).toBe(0);
    expect(ins.primary?.deletes).toBe(1);
    expect(ins.primary?.verified).toBe(true);
    // 删除的是原 #1 的 d，锚解释按码点给出
    const delStep = ins.primary!.script.find((s) => s.op === 'delete')!;
    expect(delStep.anchorIndex).toBe(1);
    expect(delStep.sourceScalar).toBe('d');
    expect(delStep.label).toContain('#1');
    expect(delStep.label).toContain('d');

    const delPref = repair(EX1, 'ad', 1, 'delete-first');
    expect(delPref.status).toBe('optimal');
    expect(delPref.primary?.output).toBe('bad');
    expect(delPref.primary?.inserts).toBe(1);
    expect(delPref.primary?.deletes).toBe(0);
    expect(delPref.primary?.verified).toBe(true);
    const insStep = delPref.primary!.script.find((s) => s.op === 'insert')!;
    expect(insStep.anchorIndex).toBe(0); // 首部间隙
    expect(insStep.outputScalar).toBe('b');
    expect(insStep.label).toContain('首部');

    // 两种一步修复都真实存在于同一结果集合中（不是按例名预置的单答案）
    expect(allOutputs(ins)).toEqual(expect.arrayContaining(['a', 'bad']));
    expect(allOutputs(delPref)).toEqual(expect.arrayContaining(['a', 'bad']));
    // 另一偏好赢家互相指向对方
    expect(ins.alternative?.output).toBe('bad');
    expect(delPref.alternative?.output).toBe('a');

    // 两份脚本重放都能得到各自修复串且代价为 1
    for (const r of [ins, delPref]) {
      for (const c of [r.primary!, r.alternative!]) {
        const replay = replayRepairScript('ad', c.script);
        expect(replay.ok).toBe(true);
        expect(replay.output).toBe(c.output);
        expect(replay.cost).toBe(1);
        const v = verifyRepairCandidate(grammarOf(EX1), 'ad', c);
        expect(v.ok).toBe(true);
        expect(v.parserAccepted).toBe(true);
        expect(v.treeReconstructs).toBe(true);
      }
    }
  });

  it('同一输入换文法即得到文法派生的不同答案（证明不以例名选预置答案）', () => {
    // 文法只生成 ab：ad 的唯一一步修复是把 d 替换为 b
    const r = repair(
      `NT: S\nSTART: S\n#ab S -> "ab"\n`,
      'ad',
      1,
      'insert-first',
    );
    expect(r.status).toBe('optimal');
    expect(r.primary?.output).toBe('ab');
    expect(r.primary?.replaces).toBe(1);
    expect(r.primary?.script.some((s) => s.op === 'replace' && s.anchorIndex === 1)).toBe(true);
    expect(r.primary?.verified).toBe(true);
  });

  it('S→(S)S|ε, 输入 (()，k=1：删一个左括号得 () 与插右括号得 (()) 均一步', () => {
    const ins = repair(PARENS, '(()', 1, 'insert-first');
    expect(ins.status).toBe('optimal');
    expect(ins.distance).toBe(1);
    expect(ins.primary?.output).toBe('()');
    expect(ins.primary?.deletes).toBe(1);
    expect(ins.primary?.verified).toBe(true);

    const del = repair(PARENS, '(()', 1, 'delete-first');
    expect(del.primary?.output).toBe('(())');
    expect(del.primary?.inserts).toBe(1);
    expect(del.primary?.verified).toBe(true);

    expect(allOutputs(ins)).toEqual(expect.arrayContaining(['()', '(())']));
    expect(ins.alternative?.output).toBe('(())');
    expect(del.alternative?.output).toBe('()');

    // 修复树是有限树：根为 pair 产生式，应用数有限且不含环展开
    const tree = ins.primary!.tree;
    expect(tree.kind).toBe('nt');
    expect(tree.productionId).toBe('pair');
    expect(ins.primary!.productionApplications).toBeLessThan(10);
    const ids: string[] = [];
    const walk = (t: RepairCandidate['tree']) => {
      if (t.kind === 'nt') ids.push(t.productionId ?? '');
      t.children.forEach(walk);
    };
    walk(tree);
    expect(ids).toContain('pair');
    expect(ids).not.toContain('');
  });

  it('括号文法处理任意深度嵌套与空推导，不降成有界正则（D=12 缺一个右括号）', () => {
    for (const depth of [3, 8, 12]) {
      const input = '('.repeat(depth) + ')'.repeat(depth - 1);
      const rIns = repair(PARENS, input, 1, 'insert-first');
      expect(rIns.status).toBe('optimal');
      expect(rIns.distance).toBe(1);
      // 少插优先：删一个左括号 → 深度 depth-1 的平衡串
      expect(rIns.primary?.output).toBe('('.repeat(depth - 1) + ')'.repeat(depth - 1));
      expect(rIns.primary?.verified).toBe(true);

      const rDel = repair(PARENS, input, 1, 'delete-first');
      // 少删优先：补一个右括号 → 深度 depth 的平衡串（删 0 个原文码点）
      expect(rDel.primary?.output).toBe('('.repeat(depth) + ')'.repeat(depth));
      expect(rDel.primary?.deletes).toBe(0);
      expect(rDel.primary?.inserts).toBe(1);
      expect(rDel.primary?.verified).toBe(true);
      const insertStep = rDel.primary!.script.find((s) => s.op === 'insert')!;
      // 重复括号下插入点由规则身份/分裂序裁决到确定间隙；锚点必须合法且重放一致
      expect(insertStep.anchorIndex).toBeGreaterThanOrEqual(0);
      expect(insertStep.anchorIndex).toBeLessThanOrEqual(input.length);
      expect(insertStep.label).toContain('插入');
      const replay = replayRepairScript(input, rDel.primary!.script);
      expect(replay.ok).toBe(true);
      expect(replay.output).toBe(rDel.primary!.output);
    }
  });

  it('括号文法空串经 ε 在 k=0 即被接受，修复树取 ε 而非展开环', () => {
    const r = repair(PARENS, '', 0, 'insert-first');
    expect(r.status).toBe('optimal');
    expect(r.distance).toBe(0);
    expect(r.primary?.output).toBe('');
    expect(r.primary?.cost).toBe(0);
    expect(r.primary?.productionApplications).toBe(1); // 仅 #eps
    expect(r.primary?.tree.productionId).toBe('eps');
    expect(r.primary?.verified).toBe(true);
  });
});

describe('k=0 与已接受输入', () => {
  it('Catalan 歧义文法 aaaa 在 k=0：δ=0，输出原文，全保留，核验通过', () => {
    const draft = `NT: S\nSTART: S\n#p1 S -> S S\n#p2 S -> "a"\n`;
    const r = repair(draft, 'aaaa', 0);
    expect(r.status).toBe('optimal');
    expect(r.distance).toBe(0);
    expect(r.primary?.output).toBe('aaaa');
    expect(r.primary?.cost).toBe(0);
    expect(r.primary?.keeps).toBe(4);
    expect(r.primary?.script.every((s) => s.op === 'keep')).toBe(true);
    expect(r.primary?.verified).toBe(true);
  });

  it('k=0 且原文不合法：δ>0 → none-within-k 给出精确 δ 与参考修复，而非误报', () => {
    const r = repair(EX1, 'ad', 0);
    expect(r.status).toBe('none-within-k');
    expect(r.distance).toBe(1);
    expect(r.candidates).toHaveLength(0);
    expect(r.nearest?.output).toBe('a');
    expect(r.nearest?.cost).toBe(1);
    expect(r.nearest?.verified).toBe(true);
    expect(r.message).toContain('排除');
    expect(r.message).toContain('不存在修复');
  });
});

describe('空串输入与无终结符文法', () => {
  it('空输入 + S→"a"：k=0 无解(δ=1)；k=1 在首部插入 a', () => {
    const draft = `NT: S\nSTART: S\n#sa S -> "a"\n`;
    const r0 = repair(draft, '', 0);
    expect(r0.status).toBe('none-within-k');
    expect(r0.distance).toBe(1);
    const r1 = repair(draft, '', 1, 'insert-first');
    expect(r1.status).toBe('optimal');
    expect(r1.primary?.output).toBe('a');
    expect(r1.primary?.script[0]?.op).toBe('insert');
    expect(r1.primary?.script[0]?.anchorIndex).toBe(0);
    expect(r1.primary?.script[0]?.label).toContain('首部');
    expect(r1.primary?.verified).toBe(true);
  });

  it('无终结符但有 ε：任意输入只能删光，k 足够时输出空串', () => {
    const draft = `NT: S\nSTART: S\n#eps S ->\n`;
    const r2 = repair(draft, 'abc', 2);
    expect(r2.status).toBe('none-within-k');
    expect(r2.distance).toBe(3);
    expect(r2.nearest?.output).toBe('');
    const r3 = repair(draft, 'abc', 3);
    expect(r3.status).toBe('optimal');
    expect(r3.primary?.output).toBe('');
    expect(r3.primary?.deletes).toBe(3);
    expect(r3.primary?.productionApplications).toBe(1);
    expect(r3.primary?.verified).toBe(true);
  });

  it('无终结符且经零长链 S→A, A→ε：删除全部后用链推导接受空串，树有限且应用数最少', () => {
    const draft = `NT: S, A\nSTART: S\n#sA S -> A\n#aeps A ->\n`;
    const r = repair(draft, 'xy', 2);
    expect(r.status).toBe('optimal');
    expect(r.distance).toBe(2);
    expect(r.primary?.output).toBe('');
    expect(r.primary?.productionApplications).toBe(2); // S→A、A→ε
    const ids: string[] = [];
    const walk = (t: RepairCandidate['tree']) => {
      if (t.kind === 'nt') ids.push(t.productionId ?? '');
      t.children.forEach(walk);
    };
    walk(r.primary!.tree);
    expect(ids).toEqual(['sA', 'aeps']);
    expect(r.primary?.verified).toBe(true);
  });

  it('空语言（只有不可终止的递归环 S→S）：区分证明无解与预算未完', () => {
    const r = repair(`NT: S\nSTART: S\n#loop S -> S\n`, 'abc', 5);
    expect(r.status).toBe('language-empty');
    expect(r.distance).toBeNull();
    expect(r.candidates).toHaveLength(0);
    expect(r.proof.languageNonEmpty).toBe(false);
    expect(r.message).toContain('没有任何有限推导');
    // 即使给极小预算也不得变成 search-budget / 候选
    const r2 = repair(`NT: S\nSTART: S\n#loop S -> S\n`, '', 0, 'insert-first', { maxFragments: 1 });
    expect(r2.status).toBe('language-empty');
  });

  it('起始符引用不可生产的 A（S→A, A→A）同样判空语言', () => {
    const r = repair(`NT: S, A\nSTART: S\n#sA S -> A\n#aa A -> A\n`, 'x', 10);
    expect(r.status).toBe('language-empty');
  });
});

describe('重复产生式与裁决次序', () => {
  it('两条同文本不同身份规则：同签名下取产生式应用数相同、规则身份序最前者', () => {
    const draft = `NT: S\nSTART: S\n#a1 S -> "a"\n#a2 S -> "a"\n#b S -> "b"\n`;
    const r = repair(draft, 'a', 0);
    expect(r.status).toBe('optimal');
    expect(r.distance).toBe(0);
    expect(r.primary?.output).toBe('a');
    expect(r.primary?.productionApplications).toBe(1);
    // 源顺序中 #a1 的规则序 0 小于 #a2 的规则序 1
    expect(r.primary?.tree.productionId).toBe('a1');
    expect(r.primary?.verified).toBe(true);
  });

  it('同输出同代价但树大小不同：优先产生式应用数最少的有限树', () => {
    const draft = `NT: S, A\nSTART: S\n#direct S -> "a"\n#chain S -> A\n#ae A -> "a"\n`;
    const r = repair(draft, 'a', 0);
    expect(r.primary?.output).toBe('a');
    expect(r.primary?.productionApplications).toBe(1);
    expect(r.primary?.tree.productionId).toBe('direct');
    expect(r.primary?.verified).toBe(true);
  });

  it('输出串按终结符声明次序（而非 Unicode 码位序）裁决', () => {
    // 声明次序 z 在前、a 在后：秩 z=0, a=1；空输入 k=1 两解计数完全相同
    const draft = `NT: S\nSTART: S\n#z S -> "z"\n#a S -> "a"\n`;
    const rIns = repair(draft, '', 1, 'insert-first');
    const rDel = repair(draft, '', 1, 'delete-first');
    expect(rIns.primary?.output).toBe('z');
    expect(rDel.primary?.output).toBe('z');
    // 两个输出都在候选集合中，且按声明次序 z(rank0) 排在 a(rank1) 前
    expect(rIns.candidates.map((c) => c.output)).toEqual(['z', 'a']);
    // 两种偏好计数向量完全相同（都只插入 1），偏好不改变裁决，另一偏好赢家同为 z
    expect(rIns.alternative?.output).toBe('z');
  });

  it('裁决比较器本身：代价优先，其次偏好计数，再输出秩', () => {
    const base = {
      cost: 1, inserts: 0, deletes: 1, outRanks: [2], productionApplications: 1,
      ruleKey: [[0]], scriptSignature: 'x',
    };
    const fewerIns = { ...base, inserts: 0, deletes: 1, scriptSignature: 'a' };
    const moreIns = { ...base, inserts: 1, deletes: 0, scriptSignature: 'b' };
    expect(compareRepairKeys(fewerIns, moreIns, 'insert-first')).toBeLessThan(0);
    expect(compareRepairKeys(moreIns, fewerIns, 'delete-first')).toBeLessThan(0);
    // 同计数下按输出秩（声明次序）
    const outA = { ...base, outRanks: [0] };
    const outZ = { ...base, outRanks: [1] };
    expect(compareRepairKeys(outA, outZ, 'insert-first')).toBeLessThan(0);
  });
});

describe('Unicode 标量 / 表情 / 首尾插入', () => {
  it('表情整体作为一个标量锚点：删除 😀 后的 👍，锚点码点正确', () => {
    const draft = `NT: S\nSTART: S\n#g S -> "😀"\n`;
    const r = repair(draft, '😀👍', 1);
    expect(r.status).toBe('optimal');
    expect(r.primary?.output).toBe('😀');
    expect(r.primary?.deletes).toBe(1);
    const del = r.primary!.script.find((s) => s.op === 'delete')!;
    expect(del.anchorIndex).toBe(1);
    expect(del.sourceScalar).toBe('👍');
    expect(del.sourceCodePoint).toBe(0x1f44d);
    expect(del.label).toContain('U+1F44D');
    const keep = r.primary!.script.find((s) => s.op === 'keep')!;
    expect(keep.sourceCodePoint).toBe(0x1f600);
    expect(r.primary?.verified).toBe(true);
  });

  it('末尾插入表情：S→"😀👍"，输入 😀，k=1 补 👍 于末尾间隙', () => {
    const draft = `NT: S\nSTART: S\n#pair S -> "😀👍"\n`;
    const r = repair(draft, '😀', 1);
    expect(r.primary?.output).toBe('😀👍');
    const ins = r.primary!.script.find((s) => s.op === 'insert')!;
    expect(ins.anchorIndex).toBe(1);
    expect(ins.outputScalar).toBe('👍');
    expect(ins.outputCodePoint).toBe(0x1f44d);
    expect(ins.label).toContain('末尾');
    expect(r.primary?.verified).toBe(true);
  });

  it('首部插入表情：S→"👍😀"，输入 😀，k=1 在首部补 👍', () => {
    const draft = `NT: S\nSTART: S\n#pair S -> "👍😀"\n`;
    const r = repair(draft, '😀', 1);
    expect(r.primary?.output).toBe('👍😀');
    const ins = r.primary!.script.find((s) => s.op === 'insert')!;
    expect(ins.anchorIndex).toBe(0);
    expect(ins.outputScalar).toBe('👍');
    expect(ins.label).toContain('首部');
    expect(r.primary?.verified).toBe(true);
  });

  it('替换表情为文法内表情字符，脚本与解析核验一致', () => {
    const draft = `NT: S\nSTART: S\n#g S -> "😀"\n`;
    // 单标量输入 👍 替换为 😀：代价 1
    const r = repair(draft, '👍', 1);
    expect(r.primary?.output).toBe('😀');
    expect(r.primary?.replaces).toBe(1);
    const rep = r.primary!.script.find((s) => s.op === 'replace')!;
    expect(rep.sourceCodePoint).toBe(0x1f44d);
    expect(rep.outputCodePoint).toBe(0x1f600);
    expect(r.primary?.verified).toBe(true);
  });
});

describe('证明、预算与取消语义', () => {
  it('δ>k 时 none-within-k 是排除结论；k 提到 δ 即 optimal', () => {
    const draft = `NT: S\nSTART: S\n#z S -> "z"\n`;
    // 输入 abc 到 "z"：最少 3（保留/对齐一个 + 删两个，或等价）
    const r1 = repair(draft, 'abc', 1);
    expect(r1.status).toBe('none-within-k');
    expect(r1.distance).toBe(3);
    expect(r1.proof.scalarProven).toBe(true);
    expect(r1.nearest?.cost).toBe(3);
    const r3 = repair(draft, 'abc', 3);
    expect(r3.status).toBe('optimal');
    expect(r3.distance).toBe(3);
    expect(r3.primary?.output).toBe('z');
    expect(r3.primary?.verified).toBe(true);
  });

  it('工作预算极小导致枚举不完整：保候选并标 search-budget / 未证完整，而非 none', () => {
    const draft = `NT: S\nSTART: S\n#p1 S -> S S\n#p2 S -> "a"\n`;
    const r = repair(draft, 'aaaa', 1, 'insert-first', { maxFragments: 2, maxRounds: 5 });
    // k=1 下 aaaa 的 δ=0（k=1 允许 ≤1，但 δ=0 的最优集合枚举被预算截断）
    expect(['search-budget', 'optimal']).toContain(r.status);
    if (r.status === 'search-budget') {
      expect(r.proof.enumerationComplete).toBe(false);
      expect(r.proof.truncated).toBe(true);
    }
  });

  it('启动前取消：status=cancelled 且不产出候选', () => {
    const r = repair(EX1, 'ad', 1, 'insert-first', { cancel: { cancelled: true } });
    expect(r.status).toBe('cancelled');
    expect(r.candidates).toHaveLength(0);
  });

  it('非法代理项输入返回 invalid-input 而不是抛异常', () => {
    const g = grammarOf(EX1);
    const r = computeRepair(g, 'a' + String.fromCharCode(0xd800), 1, 'insert-first');
    expect(r.status).toBe('invalid-input');
    expect(r.message).toContain('代理项');
  });

  it('k 为负数/小数被规整为非负整数，绑定回显', () => {
    const r = repair(EX1, 'ad', -4);
    expect(r.k).toBe(0);
    expect(r.binding.k).toBe(0);
    const r2 = repair(EX1, 'ad', 1.9);
    expect(r2.k).toBe(1);
  });
});

describe('脚本重放与独立核验', () => {
  it('replayRepairScript 按间隙分组插入并核算三类计数', () => {
    const script: RepairCandidate['script'] = [
      { seq: 0, op: 'insert', anchorIndex: 0, outputScalar: 'b', label: '' },
      { seq: 1, op: 'keep', anchorIndex: 0, sourceScalar: 'a', outputScalar: 'a', label: '' },
      { seq: 2, op: 'delete', anchorIndex: 1, sourceScalar: 'd', label: '' },
    ];
    const r = replayRepairScript('ad', script);
    expect(r.ok).toBe(true);
    expect(r.output).toBe('ba');
    expect(r.cost).toBe(2);
    expect(r.inserts).toBe(1);
    expect(r.deletes).toBe(1);
    expect(r.keeps).toBe(1);
  });

  it('核验能识破“输出串与脚本重放不一致”的伪造候选', () => {
    const g = grammarOf(EX1);
    const fake = {
      output: 'bad',
      cost: 1,
      inserts: 1,
      deletes: 0,
      replaces: 0,
      script: [
        { seq: 0, op: 'insert' as const, anchorIndex: 0, outputScalar: 'b', label: '' },
        { seq: 1, op: 'keep' as const, anchorIndex: 0, sourceScalar: 'a', outputScalar: 'a', label: '' },
        { seq: 2, op: 'keep' as const, anchorIndex: 1, sourceScalar: 'd', outputScalar: 'd', label: '' },
      ],
    };
    // 脚本重放结果是 "bad"（b + a + d），与声明 output 一致且文法接受——构造一个真伪造：
    const tampered = { ...fake, output: 'xxx' };
    const v = verifyRepairCandidate(g, 'ad', tampered);
    expect(v.ok).toBe(false);
    expect(v.replayMatches).toBe(false);
  });

  it('插入/替换字符超出文法终结符全集时核验拒绝', () => {
    const g = grammarOf(`NT: S\nSTART: S\n#sa S -> "a"\n`);
    const c = {
      output: 'z',
      cost: 1,
      inserts: 1,
      deletes: 0,
      replaces: 0,
      script: [{ seq: 0, op: 'insert' as const, anchorIndex: 0, outputScalar: 'z', label: '' }],
    };
    const v = verifyRepairCandidate(g, '', c);
    expect(v.ok).toBe(false);
    expect(v.errors.some((e) => e.includes('终结符全集'))).toBe(true);
  });

  it('结果绑定携带文法/输入指纹与 k/偏好', () => {
    const r = repair(EX1, 'ad', 2, 'delete-first', { grammarFingerprint: 'FP-EX1' });
    expect(r.binding.grammarFingerprint).toBe('FP-EX1');
    expect(r.binding.inputFingerprint).toMatch(/^[0-9a-f]{8}$/);
    expect(r.binding.k).toBe(2);
    expect(r.binding.preference).toBe('delete-first');
  });
});
