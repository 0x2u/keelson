# Delivery performance

Four numbers say how well you deliver. They are the [DORA](https://dora.dev/) measures, and Keelson counts them for you. See them on the *Delivery* page, over 1, 7 or 30 days.

| Measure | What is counted |
|---|---|
| **Deployment frequency** | Deployments that succeeded, per day. |
| **Lead time for changes** | From the commit to the end of its deployment (median). |
| **Change failure rate** | Deployments that failed or were rolled back, out of all that finished. |
| **Time to restore service** | How long outages last (median). Counted from the third failed check, so 30 to 45 seconds are missing. |

The dashboard also gives a level: elite, high, medium or low, from the [2023 report](https://dora.dev/research/2023/dora-report/). Use it to compare a service with its own past, not with others.

## If the lead time is empty

Keelson must know when the code was written. It is sent by itself when:

- the dashboard deploys a push from GitHub;
- you use the [GitHub Action](../github-action.md).

If you call the API yourself, add `committed_at` to the request ([deployments](./deployments.md#routes)). The page says how many deployments the number covers.

## What is not counted

- Containers started by hand, and runs of jobs.
- Outages while the agent was off.
- The work before the commit.
- Outages have any cause, not only a deployment.
- Nothing older than 30 days.

## The route

`GET /v2/delivery?days=<1..30>&project=<name>&service=<name>&env=<name>` (read). `service` needs `project`.

```json
{
  "from": "2026-10-13T09:00:00Z",
  "to": "2026-11-12T09:00:00Z",
  "days": 30,
  "project": "shop",
  "deployments": {"total": 42, "succeeded": 39, "failed": 1, "rolled_back": 2, "rollback_failed": 0},
  "per_day": 1.3,
  "change_failure_ratio": 0.0714,
  "restore": {"incidents": 3, "median_seconds": 420, "longest_seconds": 1860, "ongoing": 0, "seconds": [180, 420, 1860]},
  "lead_time": {"deployments": 31, "covered": 0.794, "median_seconds": 5400, "p90_seconds": 23400, "seconds": [900, 1200]}
}
```

`seconds` holds each duration (500 at most), to compute a median over several servers.

The same numbers are in [Prometheus](./metrics.md), as `keelson_delivery_*`.
