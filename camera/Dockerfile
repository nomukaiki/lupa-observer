# Its version has to match playwright-core in package.json: each expects its own browser.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY src src
USER pwuser
EXPOSE 8080
CMD ["node", "src/main.ts"]
