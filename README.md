# Lupa

Lupa is an analytics platform that collects usage data from applications and services and turns it into clear, useful information.

Website: [lupa.observer](https://lupa.observer) (planned)

## Goals

- **Collect** usage events from web apps, mobile apps, backend services and APIs with a small, privacy-friendly SDK and an HTTP ingestion endpoint.
- **Store** events efficiently so they can be queried by time, application, user segment and event properties.
- **Display** the data in dashboards: active users, sessions, feature usage, funnels, retention, errors and latency.

## Planned components

| Component | Purpose |
|-----------|---------|
| `sdk/` | Client libraries that send events to Lupa |
| `ingest/` | HTTP API that receives, validates and queues events |
| `storage/` | Event store and the schemas behind it |
| `dashboard/` | Web app for exploring and visualising usage |

None of these exist yet: this repository is the starting point. See [docs/architecture.md](docs/architecture.md) for the open design questions.

## Status

Early planning.
