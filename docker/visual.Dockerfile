FROM mcr.microsoft.com/playwright:v1.66.1-noble@sha256:6e51ecafc37cbc4a35e851b5610767561f89e7f0de7d2e91032b74a24f854199

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" && \
    MONGOMS_DISABLE_POSTINSTALL=1 pnpm install --frozen-lockfile

ENTRYPOINT ["./node_modules/.bin/vitest", "run", "--config=vitest.visual.config.mts"]
