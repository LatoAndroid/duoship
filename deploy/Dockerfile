FROM node:24-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node bin/ ./bin/
COPY --chown=node:node src/ ./src/
RUN install -d -m 0700 -o node -g node /home/node/.duoship
USER node
ENV DUOSHIP_HOME=/home/node/.duoship \
    DUOSHIP_RELAY_HOST=0.0.0.0
EXPOSE 4620
ENTRYPOINT ["node", "bin/duoship.mjs"]
CMD ["relay", "start"]
