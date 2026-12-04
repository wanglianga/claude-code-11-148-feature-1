// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../App';

function flush(ms = 0) {
  return act(
    () =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  );
}
async function settle(ms = 60) {
  await flush(ms);
}

function setTextArea(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function setNumberInput(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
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

const EMPTY_LANG = `NT: S
START: S
#loop S -> S
`;

async function mountApp() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(<App />);
  });
  await settle(30);
  const click = (selector: string) => {
    const btn = el.querySelector(selector) as HTMLButtonElement;
    if (!btn) throw new Error('缺少按钮: ' + selector);
    return act(async () => {
      btn.click();
    });
  };
  const text = () => el.textContent ?? '';
  return { el, root, click, text };
}

describe('RepairPanel 浏览器内修复流程', () => {
  it('示例 A：运行后同时给出 a 与 bad；切到少删优先详情为 bad；确认采用创建输入 bad 的新实验', async () => {
    const { el, root, click, text } = await mountApp();

    setTextArea(el.querySelector('[data-testid="grammar-editor"]') as HTMLTextAreaElement, EX1);
    setTextArea(el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement, 'ad');
    await settle(10);

    await click('[data-testid="repair-run"]');
    await settle(80);

    // 精确 δ=1，候选池同时包含两种一步修复
    expect(text()).toContain('δ=1');
    const candBox = el.querySelector('[data-testid="repair-candidates"]') as HTMLElement;
    expect(candBox.textContent).toContain('a');
    expect(candBox.textContent).toContain('bad');
    // 默认少插优先：四栏详情展示删除 d 得到 a，脚本锚到原 #1
    expect((el.querySelector('[data-testid="repair-output"]') as HTMLElement).textContent).toContain('a');
    expect((el.querySelector('[data-testid="repair-script"]') as HTMLElement).textContent).toContain('#1');
    expect((el.querySelector('[data-testid="repair-verify"]') as HTMLElement).textContent).toContain('基础解析器整串接受');
    expect((el.querySelector('[data-testid="repair-confirm"]') as HTMLButtonElement).disabled).toBe(false);

    // 切换少删优先：同一真实候选池重新裁决，详情变为首部插 b 的 bad
    await click('[data-testid="repair-pref-delete"]');
    await settle(10);
    const output = el.querySelector('[data-testid="repair-output"]') as HTMLElement;
    expect(output.textContent).toContain('bad');
    const script = el.querySelector('[data-testid="repair-script"]') as HTMLElement;
    expect(script.textContent).toContain('首部');
    expect(script.textContent).toContain('插入');

    // 确认采用 → 新输入实验（输入框载入 bad），原 ad 留在留档
    await click('[data-testid="repair-confirm"]');
    await settle(80);
    const inputEditor = el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement;
    expect(inputEditor.value).toBe('bad');
    expect(text()).toContain('已创建新输入实验');
    // IoPanel 历史中出现新实验名
    expect(text()).toContain('修复 1步');
    // 确认时自动写入修复留档
    expect((el.querySelector('[data-testid="repair-archive"]') as HTMLElement).textContent).toContain('repair-');

    await act(async () => {
      root.unmount();
    });
    el.remove();
  });

  it('保存留档后改输入触发过期闸门；恢复留档按文本复位原错误输入', async () => {
    const { el, root, click } = await mountApp();
    setTextArea(el.querySelector('[data-testid="grammar-editor"]') as HTMLTextAreaElement, EX1);
    setTextArea(el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement, 'ad');
    await settle(10);

    await click('[data-testid="repair-run"]');
    await settle(80);
    await click('[data-testid="repair-save-archive"]');
    await settle(60);
    expect(el.querySelectorAll('[data-testid="repair-restore"]').length).toBeGreaterThan(0);

    // 改输入 → 绑定失效：过期横幅出现，确认按钮禁用
    const inputEditor = el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement;
    setTextArea(inputEditor, 'adZ');
    await settle(10);
    expect(el.querySelector('[data-testid="repair-stale"]')).toBeTruthy();
    expect((el.querySelector('[data-testid="repair-confirm"]') as HTMLButtonElement).disabled).toBe(true);

    // 恢复修复留档：凭存档文本把输入复位为 ad，过期消失，候选回来
    await click('[data-testid="repair-restore"]');
    await settle(80);
    expect((el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement).value).toBe('ad');
    expect(el.querySelector('[data-testid="repair-stale"]')).toBeNull();
    expect(el.querySelector('[data-testid="repair-candidates"]')).toBeTruthy();
    expect((el.querySelector('[data-testid="repair-status"]') as HTMLElement).textContent).toContain('δ=1');

    await act(async () => {
      root.unmount();
    });
    el.remove();
  });

  it('括号文法 (() 下少删优先给 (())、少插优先给 ()，均核验通过；空语言明确判无解', async () => {
    const { el, root, click, text } = await mountApp();
    setTextArea(el.querySelector('[data-testid="grammar-editor"]') as HTMLTextAreaElement, PARENS);
    setTextArea(el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement, '(()');
    await settle(10);
    await click('[data-testid="repair-pref-delete"]');
    await settle(10);
    await click('[data-testid="repair-run"]');
    await settle(100);

    let output = el.querySelector('[data-testid="repair-output"]') as HTMLElement;
    expect(output.textContent).toContain('(())');
    expect((el.querySelector('[data-testid="repair-verify"]') as HTMLElement).textContent).toContain('基础解析器整串接受');
    // 推导树面板渲染了 pair/eps 规则节点
    expect((el.querySelector('[data-testid="repair-tree"]') as HTMLElement).textContent).toContain('pair');

    await click('[data-testid="repair-pref-insert"]');
    await settle(10);
    output = el.querySelector('[data-testid="repair-output"]') as HTMLElement;
    expect(output.textContent).toContain('()');

    // 空语言文法：任何 k 都判 language-empty，与预算未完区分
    setTextArea(el.querySelector('[data-testid="grammar-editor"]') as HTMLTextAreaElement, EMPTY_LANG);
    setTextArea(el.querySelector('[data-testid="input-editor"]') as HTMLTextAreaElement, 'abc');
    setNumberInput(el.querySelector('[data-testid="repair-k"]') as HTMLInputElement, '5');
    await settle(10);
    await click('[data-testid="repair-run"]');
    await settle(100);
    expect((el.querySelector('[data-testid="repair-status"]') as HTMLElement).textContent).toContain('语言为空');
    expect(text()).toContain('没有任何有限推导');

    await act(async () => {
      root.unmount();
    });
    el.remove();
  });
});
