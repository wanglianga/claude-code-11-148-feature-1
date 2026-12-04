// 测试环境初始化：自动向全局注入内存版 IndexedDB（jsdom 不自带），并启用 React act
import 'fake-indexeddb/auto';

if (typeof window !== 'undefined') {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
}
