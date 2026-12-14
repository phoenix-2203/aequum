FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
# Log each download so a slow network is visible; no audit or funding calls to the registry.
RUN npm ci --no-audit --no-fund --loglevel=http --fetch-timeout=60000 --fetch-retries=5
COPY . .
RUN npm run build
ENV PORT=8787
EXPOSE 8787
# Rate sheets are kept here; mount a volume so receipts survive restarts.
VOLUME ["/app/data/sheets"]
CMD ["npm", "start"]
