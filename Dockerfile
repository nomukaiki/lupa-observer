FROM node:22-slim AS sdk
WORKDIR /app
COPY package.json package-lock.json ./
COPY service/package.json service/
COPY sdk/js/package.json sdk/js/
RUN npm ci --ignore-scripts
COPY sdk/js sdk/js
RUN npm run build
# Leaves what the service itself needs: the protobuf and Connect packages.
RUN npm ci --ignore-scripts --omit=dev --workspace=service

# Nothing to compile for the service: Node runs its TypeScript as it is.
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY service/package.json service/
COPY service/src service/src
COPY service/public service/public
COPY service/migrations service/migrations
COPY --from=sdk /app/node_modules node_modules
COPY --from=sdk /app/sdk/js/dist/lupa.js sdk/js/dist/lupa.js
# Shown with the version at the bottom of the dashboard.
ARG COMMIT=""
ENV LUPA_COMMIT=$COMMIT
USER node
EXPOSE 8080
CMD ["node", "service/src/main.ts"]
