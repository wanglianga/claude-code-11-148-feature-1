import type {
  CompileDiagnostic,
  CompiledGrammar,
  Grammar,
  Production,
  RHSItem,
} from './types';
import { assertScalarSequence } from './tokens';

// 标识符：Unicode 字母/下划线开头，后接字母数字下划线
const NT_NAME = /^[\p{L}_][\p{L}0-9_]*$/u;
const START_HEADER = /^START\s*[:：]\s*(.+?)\s*$/u;
const NT_HEADER = /^NT\s*[:：]\s*(.*)$/u;
// 可选 #编号 前缀 + LHS -> RHS
const PRODUCTION = /^\s*(?:#(\S+)\s+)?([^\s>-]+)\s*->\s*(.*?)\s*$/u;

interface RawDecl {
  nonterminals: string[];
  start: string | null;
  startLine: number;
  multipleStart: boolean;
}

function makeDiag(
  line: number,
  severity: 'error' | 'warning',
  message: string,
): CompileDiagnostic {
  return { line, severity, message };
}

/** 解析右侧：非终结符标识符或双引号包裹的标量序列，空白分隔 */
function parseRHS(
  rhsText: string,
  declared: Set<string>,
  line: number,
  diags: CompileDiagnostic[],
): RHSItem[] {
  const items: RHSItem[] = [];
  // 先按引号切片，保证引号内空白不参与切分
  let rest = rhsText;
  const segments: { quoted: boolean; text: string }[] = [];
  let buf = '';
  let inQuote = false;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i] as string;
    if (ch === '"') {
      if (inQuote) {
        segments.push({ quoted: true, text: buf });
        buf = '';
        inQuote = false;
      } else {
        if (buf.trim() !== '') {
          segments.push({ quoted: false, text: buf.trim() });
        }
        buf = '';
        inQuote = true;
      }
    } else {
      buf += ch;
    }
  }
  if (inQuote) {
    diags.push(makeDiag(line, 'error', '终结符字面量缺少闭合的双引号'));
    return items;
  }
  if (buf.trim() !== '') segments.push({ quoted: false, text: buf.trim() });

  for (const seg of segments) {
    if (seg.quoted) {
      const literal = seg.text;
      if (literal === '') {
        diags.push(
          makeDiag(line, 'error', '不允许空字面量 ""；空串产生式请使用空右侧（-> 后留空）'),
        );
        continue;
      }
      const scalarError = assertScalarSequence(literal);
      if (scalarError) {
        diags.push(makeDiag(line, 'error', `终结符字面量非法：${scalarError}`));
        continue;
      }
      // 一个字面量是单 Unicode 标量终结符的序列，逐标量展开
      for (const ch of literal) {
        items.push({ kind: 't', value: ch });
      }
    } else {
      for (const token of seg.text.split(/\s+/u).filter(Boolean)) {
        if (!NT_NAME.test(token)) {
          diags.push(makeDiag(line, 'error', `无法识别的右侧记号 “${token}”`));
          continue;
        }
        if (!declared.has(token)) {
          diags.push(
            makeDiag(
              line,
              'error',
              `未声明的非终结符引用 “${token}”：请先在 NT: 中声明，未声明引用一律拒绝`,
            ),
          );
          continue;
        }
        items.push({ kind: 'nt', name: token });
      }
    }
  }
  return items;
}

export function compileGrammar(draft: string, draftVersion: number): CompiledGrammar {
  const diags: CompileDiagnostic[] = [];
  const lines = draft.split(/\r?\n/u);
  const raw: RawDecl = {
    nonterminals: [],
    start: null,
    startLine: 0,
    multipleStart: false,
  };
  const ntSeen = new Set<string>();
  const rawProductions: {
    id: string;
    explicitId: boolean;
    lhs: string;
    rhsText: string;
    line: number;
    text: string;
  }[] = [];

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const line = rawLine.trim();
    // 注释：# 后紧跟空白（或单独一个 #）。显式编号形如 #id（# 后非空白），不会被误判
    if (line === '' || /^#(?:\s|$)/u.test(line)) {
      return;
    }
    const ntHeader = line.match(NT_HEADER);
    if (ntHeader) {
      const names = (ntHeader[1] ?? '')
        .split(/[,，\s]+/u)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const name of names) {
        if (!NT_NAME.test(name)) {
          diags.push(makeDiag(lineNo, 'error', `非法非终结符名 “${name}”`));
          continue;
        }
        if (ntSeen.has(name)) {
          diags.push(makeDiag(lineNo, 'warning', `非终结符 “${name}” 重复声明，已忽略`));
          continue;
        }
        ntSeen.add(name);
        raw.nonterminals.push(name);
      }
      return;
    }
    const startHeader = line.match(START_HEADER);
    if (startHeader) {
      const name = (startHeader[1] ?? '').trim();
      if (raw.start !== null) raw.multipleStart = true;
      raw.start = name;
      raw.startLine = lineNo;
      return;
    }
    const m = line.match(PRODUCTION);
    if (m) {
      const explicitId = m[1] !== undefined;
      const id = explicitId ? (m[1] as string) : `L${lineNo}`;
      const lhs = m[2] as string;
      const rhsText = m[3] ?? '';
      rawProductions.push({
        id,
        explicitId,
        lhs,
        rhsText,
        line: lineNo,
        text: line,
      });
      return;
    }
    diags.push(makeDiag(lineNo, 'error', `无法解析的文法行：“${rawLine}”`));
  });

  if (raw.multipleStart) {
    diags.push(
      makeDiag(raw.startLine, 'warning', '存在多个 START: 声明，以最后一个为准'),
    );
  }
  if (raw.start === null) {
    diags.push(makeDiag(0, 'error', '缺少 START: 起始符声明'));
  } else if (!ntSeen.has(raw.start)) {
    diags.push(
      makeDiag(raw.startLine, 'error', `起始符 “${raw.start}” 未在 NT: 中声明`),
    );
  }

  const declared = new Set(raw.nonterminals);
  const usedIds = new Map<string, number>();
  const productions: Production[] = [];
  for (const rp of rawProductions) {
    if (!NT_NAME.test(rp.lhs)) {
      diags.push(makeDiag(rp.line, 'error', `非法的左部非终结符名 “${rp.lhs}”`));
      continue;
    }
    if (!declared.has(rp.lhs)) {
      diags.push(
        makeDiag(
          rp.line,
          'error',
          `左部 “${rp.lhs}” 未在 NT: 中声明，未声明引用一律拒绝`,
        ),
      );
      continue;
    }
    if (rp.explicitId) {
      const prev = usedIds.get(rp.id);
      if (prev !== undefined) {
        diags.push(
          makeDiag(
            rp.line,
            'error',
            `产生式编号 #${rp.id} 与第 ${prev} 行重复，稳定编号必须唯一`,
          ),
        );
        continue;
      }
    }
    usedIds.set(rp.id, rp.line);
    const rhs = parseRHS(rp.rhsText, declared, rp.line, diags);
    productions.push({
      id: rp.id,
      lhs: rp.lhs,
      rhs,
      sourceLine: rp.line,
      sourceText: rp.text,
      explicitId: rp.explicitId,
    });
  }

  // 起始符无产生式：可编译但会给出警告（解析时自然无推导）
  if (raw.start && declared.has(raw.start)) {
    const hasProd = productions.some((p) => p.lhs === raw.start);
    if (!hasProd) {
      diags.push(
        makeDiag(
          0,
          'warning',
          `起始符 “${raw.start}” 没有任何产生式，任何输入都不会被接受`,
        ),
      );
    }
  }
  if (productions.length === 0) {
    diags.push(makeDiag(0, 'warning', '文法没有任何产生式'));
  }

  const hardErrors = diags.filter((d) => d.severity === 'error');
  const eligible = hardErrors.length === 0 && raw.start !== null && declared.has(raw.start);

  let grammar: Grammar | null = null;
  if (eligible && raw.start) {
    const byNT = new Map<string, Production[]>();
    for (const nt of raw.nonterminals) byNT.set(nt, []);
    for (const p of productions) {
      const list = byNT.get(p.lhs);
      if (list) list.push(p);
    }
    grammar = {
      nonterminals: raw.nonterminals,
      startSymbol: raw.start,
      productions,
      productionsByNT: byNT,
    };
  }

  return { grammar, diagnostics: diags, eligible, draftVersion };
}
