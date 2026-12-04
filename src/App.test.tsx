import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import App from './App';

// 冒烟测试：整个 React 界面（含 SVG 森林面板）在无浏览器 DOM 下也能完整渲染。
// 初始状态为 Catalan 示例 + aaaa，界面应直接呈现编译资格与规则列表。
describe('App 冒烟渲染', () => {
  it('渲染出全部主面板与初始文法', () => {
    const html = renderToString(<App />);
    expect(html).toContain('文法森林实验台');
    expect(html).toContain('文法稿');
    expect(html).toContain('待解析文本');
    expect(html).toContain('解析运行');
    expect(html).toContain('共享推导森林');
    expect(html).toContain('尚未处理覆盖');
    expect(html).toContain('cat');
    expect(html).toContain('term');
    expect(html).toContain('可编译');
    // 输入标量芯片按码点整体呈现（SSR 会在文本与表达式间插入注释节点）
    expect(html).toContain('scalar-chip');
    expect(html).toMatch(/#<!-- -->0/);
    expect(html).toContain('森林为空');
  });
});
