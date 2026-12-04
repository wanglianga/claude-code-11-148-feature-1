import { safeStringify } from '../core/serialize';

export function downloadJson(filename: string, value: unknown) {
  const blob = new Blob([safeStringify(value)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
