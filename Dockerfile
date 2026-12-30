# syntax=docker/dockerfile:1

# linux/amd64 image. It contains the PRP executable, the Flashwright runtime
# beside it, and the pinned Chromium build. The process listens on 0.0.0.0
# and the headless browser uses http://127.0.0.1:$PORT on that same port.
#
# Build and run from this directory. The port is published only on the host
# loopback. tini is PID 1. The seccomp profile is Docker's default plus the
# user-namespace calls Chromium's sandbox needs. /dev/shm is 1g so Chromium
# does not exhaust the default 64m tmpfs.
#
#   docker compose up --build
#   docker build -t prp:local .
#   docker run --rm --name prp \
#     --shm-size=1g \
#     --security-opt seccomp=docker/seccomp_profile.json \
#     -p 127.0.0.1:4173:4173 \
#     prp:local

FROM oven/bun:1.5.0 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM build AS browser
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN bunx playwright install chromium
COPY src ./src
COPY scripts ./scripts
RUN bun run build

FROM ubuntu:24.04 AS runtime
ENV DEBIAN_FRONTEND=noninteractive
RUN --mount=type=bind,from=build,source=/src,target=/deps,ro \
    --mount=type=bind,from=oven/bun:1.5.0,source=/usr/local/bin/bun,target=/usr/local/bin/bun \
    apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tini \
    && cd /deps \
    && bun x playwright install-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.bun

RUN groupadd --gid 1001 prp \
    && useradd --uid 1001 --gid prp --create-home --home-dir /home/prp --shell /usr/sbin/nologin prp

COPY --from=browser --chown=prp:prp /ms-playwright /ms-playwright
COPY --from=browser /src/dist/prp /opt/prp/prp
COPY --from=browser /src/dist/playwright-core /opt/prp/playwright-core
RUN chmod -R a+rX /opt/prp /ms-playwright && chown -R prp:prp /ms-playwright

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    HOST=0.0.0.0 \
    PORT=4173 \
    HOME=/home/prp \
    LANG=C.UTF-8
USER prp
WORKDIR /home/prp
EXPOSE 4173
ENTRYPOINT ["tini", "--"]
CMD ["/opt/prp/prp"]
