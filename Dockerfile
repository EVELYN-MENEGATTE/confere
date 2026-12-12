FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg imagemagick libzbar0 python3 python3-reportlab fonts-dejavu-core tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node server ./server
COPY --chown=node:node web ./web
RUN install -d -o node -g node -m 700 /app/data
USER node
ENV CONFERE_DATA=/app/data
EXPOSE 3000
CMD ["node", "server/index.mjs"]
