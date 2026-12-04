# ---- 构建阶段：本容器内 Node 22 即可，构建完全离线于浏览器运行期 ----
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
# 容器内构建使用国内镜像源（与本任务环境约定一致），可按需改回官方源
RUN npm install --no-audit --no-fund --registry=https://registry.npmmirror.com
COPY . .
RUN npm run build

# ---- 运行阶段：纯静态资源由 nginx 承载，无后端、无外部解析服务 ----
FROM nginx:1.27-alpine AS runner
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --retries=6 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null 2>&1 || exit 1
CMD ["nginx", "-g", "daemon off;"]
