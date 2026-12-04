import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯前端工程：所有解析计算在浏览器内由本仓库 TS 完成，无外部解析服务。
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
});
