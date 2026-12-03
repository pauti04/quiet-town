# The game server, for hosting it online (Fly.io, Render, Railway or any host
# that runs a container). It needs nothing beyond Node itself.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV NODE_ENV=production \
    PORT=8080 \
    TRUST_PROXY=1 \
    STATE_FILE=/data/mafia-state.json
EXPOSE 8080
CMD ["node", "server.js"]
