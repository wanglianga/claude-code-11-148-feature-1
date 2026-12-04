import { compileGrammar } from './compiler';
import { ForestParser, type CancelToken, type ParseOptions } from './parser';
import { tokenizeScalars } from './tokens';
import { computeFiniteInfo, unrankTree, type FiniteInfo, type TreeExtraction } from './tree';
import type {
  CompiledGrammar,
  DerivationResult,
  InputToken,
  StepEvent,
} from './types';

export interface PipelineResult {
  compiled: CompiledGrammar;
  tokenize: ReturnType<typeof tokenizeScalars>;
  tokens: InputToken[];
  result: DerivationResult | null;
  finiteInfo: FiniteInfo | null;
}

/** 一次性编译+分词+解析（导入重算、测试用） */
export function runPipeline(
  draft: string,
  input: string,
  draftVersion: number,
  opts: ParseOptions = {},
): PipelineResult {
  const compiled = compileGrammar(draft, draftVersion);
  const tz = tokenizeScalars(input);
  if (!compiled.eligible || !compiled.grammar || !tz.ok) {
    return { compiled, tokenize: tz, tokens: tz.ok ? tz.tokens : [], result: null, finiteInfo: null };
  }
  const parser = new ForestParser(compiled.grammar, tz.tokens, opts);
  const result = parser.runToEnd();
  const finiteInfo = result.rootId !== null ? computeFiniteInfo(result.nodes) : null;
  return { compiled, tokenize: tz, tokens: tz.tokens, result, finiteInfo };
}

/** 单步驱动句柄：UI 每点一次“单步”推进一个实际事件 */
export interface StepHandle {
  next(): { value: StepEvent | undefined; done: boolean };
  cancel(): void;
  snapshot(): ReturnType<ForestParser['snapshot']> | null;
  readonly cancelToken: CancelToken;
}

export function createStepRunner(
  grammar: NonNullable<CompiledGrammar['grammar']>,
  tokens: InputToken[],
  opts: ParseOptions = {},
): { handle: StepHandle; getResult: () => DerivationResult | null; getFiniteInfo: () => FiniteInfo | null } {
  const cancelToken: CancelToken = { cancelled: false };
  const parser = new ForestParser(grammar, tokens, { ...opts, cancel: cancelToken });
  const gen = parser.parse();
  let finalResult: DerivationResult | null = null;
  let info: FiniteInfo | null = null;

  const handle: StepHandle = {
    cancelToken,
    next() {
      const r = gen.next();
      if (r.done) {
        finalResult = r.value;
        info = finalResult.rootId !== null ? computeFiniteInfo(finalResult.nodes) : null;
        return { value: undefined, done: true };
      }
      return { value: r.value, done: false };
    },
    cancel() {
      cancelToken.cancelled = true;
    },
    snapshot() {
      return finalResult === null ? parser.snapshot() : null;
    },
  };
  return {
    handle,
    getResult: () => finalResult,
    getFiniteInfo: () => info,
  };
}

export function extractTree(
  result: DerivationResult,
  info: FiniteInfo,
  tokens: InputToken[],
  rank: bigint,
): TreeExtraction {
  if (result.rootId === null) throw new Error('无起始根节点，无法展开树');
  return unrankTree(result.rootId, result.nodes, rank, info, tokens);
}
