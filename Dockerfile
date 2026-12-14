FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV PORT=8787
EXPOSE 8787
# Rate sheets are kept here; mount a volume so receipts survive restarts.
VOLUME ["/app/data/sheets"]
CMD ["npm", "start"]
