# 生产镜像：构建阶段产出 dist，运行阶段只保留静态站点与服务端代理
# 用法：docker build -t hechajing . && docker run -p 4173:4173 --env-file .env.local hechajing

FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4173

# 服务端只用 Node 原生模块，运行阶段不需要安装任何依赖
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./

EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=4s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4173/api/health || exit 1

CMD ["node", "server/index.mjs"]
