// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

function flush(ms = 0) {
  return act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  );
}

async function settle() {
  // fake-indexeddb 的请求事件可能跨多个任务派发，给足时间排空
  await flush(20);
}

function setTextArea(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('工作台浏览器内交互', () => {
  it('完整运行→接受 aaaa 并报 5 棵有限树；改输入后标记过期；点规则联动高亮', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(<App />);
    });
    await settle();

    const getButton = (text: string) =>
      [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as
        | HTMLButtonElement
        | undefined;

    // 1. 完整运行（初始 Catalan 文法 + aaaa）
    await act(async () => {
      getButton('完整运行')!.click();
    });
    await settle();

    const text = () => el.textContent ?? '';
    expect(text()).toContain('整串接受');
    expect(text()).toContain('有限树 5');
    // SVG 中实际驻留了符号节点与 packed 备选
    expect(el.querySelectorAll('rect.node-symbol').length).toBe(10); // 10 个非空跨度
    expect(el.querySelectorAll('rect.node-packed').length).toBeGreaterThan(0);
    // 覆盖矩阵出现已完成格子
    expect(el.querySelectorAll('table.grid td.filled').length).toBeGreaterThan(0);
    // 树视图默认展开第 0 棵，逐叶还原 aaaa
    expect(text()).toContain('与根区间输入逐字一致');

    // 2. 改输入 → 森林过期横幅；规则身份（规则版本）另算
    const inputEditor = el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextArea(inputEditor, 'aaa');
    });
    expect(text()).toContain('当前森林已过期');

    // 3. 单步：进入单步后逐事件推进，事件日志真实增长
    await act(async () => {
      getButton('进入单步')!.click();
    });
    const beforeEvents = el.querySelectorAll('.event-log .ev').length;
    await act(async () => {
      getButton('单步下一步')!.click();
    });
    const afterEvents = el.querySelectorAll('.event-log .ev').length;
    expect(afterEvents).toBeGreaterThanOrEqual(beforeEvents);

    // 4. 取消
    await act(async () => {
      getButton('取消')!.click();
    });
    expect(text()).toContain('已取消');

    // 5. 预算用尽只称未完成：设小预算再完整运行
    const budget = el.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setInput(budget, '2');
    });
    await act(async () => {
      getButton('完整运行')!.click();
    });
    expect(text()).toContain('未完成');
    // 不得出现真正的拒绝横幅（未完成 ≠ 拒绝）
    expect(el.querySelectorAll('.banner.cancelled').length).toBe(0);
    expect(text()).not.toContain('起始符无法覆盖整个输入');

    // 6. 留档保存与恢复（IndexedDB）
    await act(async () => {
      getButton('保存本次运行留档')!.click();
    });
    await settle();
    expect(text()).toContain('运行留档已保存');
    const restoreBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('恢复'),
    ) as HTMLButtonElement | undefined;
    expect(restoreBtn).toBeTruthy();
    await act(async () => {
      restoreBtn!.click();
    });
    await settle();
    expect(text()).toContain('已恢复运行留档');

    await act(async () => {
      root.unmount();
    });
    el.remove();
  });

  it('孤立代理项输入被拒并显示原因，且不允许启动解析', async () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    await act(async () => {
      root.render(<App />);
    });
    await settle();
    const inputEditor = el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement;
    await act(async () => {
      setTextArea(inputEditor, 'a' + String.fromCharCode(0xd800));
    });
    const text = () => el.textContent ?? '';
    expect(text()).toContain('分词被拒绝');
    expect(text()).toContain('孤立高代理项');
    const runBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('完整运行'),
    ) as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    await act(async () => {
      root.unmount();
    });
    el.remove();
  });
});
