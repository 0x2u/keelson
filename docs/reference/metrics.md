# Metrics

Already have Prometheus? Each agent gives it everything it knows, at `GET /v2/metrics`: services, jobs, backups, deployments, requests.

## Scraping

1. Run Prometheus, or a collector such as Grafana Alloy, **on the server**: the agent listens on `127.0.0.1:7070`. From another machine, use the [direct connection](./servers.md#direct-connection-installing-the-agent) and its client certificate.
2. Copy the agent's token (`/etc/keelson/token`) to a file it can read.
3. Add this:

```yaml
scrape_configs:
  - job_name: keelson-agent
    metrics_path: /v2/metrics
    honor_labels: true
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/keelson-agent-token
    static_configs:
      - targets: ["127.0.0.1:7070"]
        labels: {server: server-a}
```

Keep `honor_labels: true`, because the agent uses the label `job`. `server` is a name you choose, and the Grafana dashboards need it. Every 30 seconds is enough.

Ready-made [alert rules](../examples/prometheus/keelson.rules.yml) are in [`docs/examples/prometheus`](../examples/prometheus/prometheus.yml). They expect a daily backup: change `36 * 3600` in `KeelsonBackupTooOld` if yours is different.

## What is exported

Series have the labels `project` and `environment`, then `service` and `kind`, `job` or `database`. Times are Unix seconds: `time() - metric` is an age.

| Metric | Meaning |
|---|---|
| `keelson_agent_info{version,read_only}` | Always 1. `read_only` is `true` on an agent with no engine to act with. |
| `keelson_engine_up` | 1 when the Docker engine answers. |
| `keelson_engine_containers{state}` | `running` and `total` containers on the engine. |
| `keelson_engine_images` | Images on the engine. |
| `keelson_host_cpus`, `keelson_host_uptime_seconds` | The machine. |
| `keelson_host_load{window}` | Load average over `1m`, `5m` and `15m`. |
| `keelson_host_memory_bytes{kind}` | `total` and `available`. |
| `keelson_host_disk_bytes{path,kind}` | `total` and `free` of the disk Docker keeps its data on (the root when that cannot be read). |
| `keelson_host_disk_full_timestamp_seconds` | When the disk is full if it keeps filling as it did over the last week. Absent when it does not, or when that is more than 90 days away. |
| `keelson_service_up` | 1 when the service serves and is healthy (live, or live but stale), also with some of its replicas missing. Absent for a service the file stops (`enabled: false`): it is not down, so `keelson_service_up == 0` does not match it. |
| `keelson_service_replicas{kind}` | For a service that runs several [replicas](./deployments.md#replicas): how many there are (`total`) and how many serve (`serving`). Absent for a service with one container. |
| `keelson_service_enabled` | 0 when the file stops the service (`enabled: false`), 1 otherwise. |
| `keelson_service_stale` | 1 when a secret or a connection the service uses changed since its last deployment. |
| `keelson_service_deploying` | 1 while a deployment or an action holds the service. |
| `keelson_service_last_deployment_success` | 1 when the last finished deployment succeeded; 0 when it failed, was rolled back or could not roll back. Absent before the first one. |
| `keelson_service_last_deployment_timestamp_seconds{status}` | When that deployment started, labelled with how it ended (`succeeded`, `failed`, `rolled_back`, `rollback_failed`). |
| `keelson_service_cpu_cores` | CPU the service's containers use, in cores (1.5 is one core and a half), at the latest sample: the agent takes one every 30 seconds. Absent when nothing was sampled for two minutes. |
| `keelson_service_memory_bytes{kind}` | `used` at that sample, and the `limit` (the memory of the machine for a container without one). |
| `keelson_service_network_receive_bytes_total`, `keelson_service_network_transmit_bytes_total` | Counters: bytes the service's containers received and sent since the agent started. Absent for a service on the host's network, which has no figures of its own. |
| `keelson_service_restarts_total` | Counter: restarts Docker's restart policy made of the service's containers since the agent started. |
| `keelson_deployment_duration_seconds{status}` | Histogram: how long the deployments that ran took since the agent started, by how they ended (`succeeded`, `failed`, `rolled_back`, `rollback_failed`, `cancelled`), from 5 s to 1 h. A rollback is a deployment. |
| `keelson_http_requests_total{host,code}` | Counter: requests the proxy answered, by class of status (`2xx`, `3xx`, `4xx`, `5xx`, `other`). See [Requests, errors, duration](#requests-errors-duration). |
| `keelson_http_request_duration_seconds{host}` | Histogram: how long the proxy took to answer (`_bucket{le}`, `_sum`, `_count`), 15 bounds from 5 ms to 10 s. |
| `keelson_http_response_bytes_total{host}` | Counter: bytes of the bodies sent. |
| `keelson_proxy_access_log_up` | 1 while the agent reads the proxy's access log. Absent when the server file names none, and the `keelson_http` series with it. |
| `keelson_image_vulnerabilities{image,image_id,severity,fixable}` | Known vulnerabilities of an image that runs here, by severity (`critical`, `high`, `medium`, `low`, `unknown`) and by whether a newer package fixes them. The `keelson_image` series need [`platform.image_scan`](./security.md#image-scanning). |
| `keelson_image_scan_success{image,image_id}` | 1 when its last scan worked, 0 when it failed or none was made yet. |
| `keelson_image_scan_timestamp_seconds{image,image_id}` | When it was last scanned. |
| `keelson_image_outdated{image,image_id}` | 1 when an image that runs here has an update: its tag was built again, or a later version of the same major is out. Needs [`platform.image_updates`](./servers.md#image-updates). |
| `keelson_job_paused`, `keelson_job_running` | The job's state. |
| `keelson_job_next_run_timestamp_seconds` | When it runs next; absent while it is paused. In the past, it means the scheduler did not run it. |
| `keelson_job_last_run_timestamp_seconds` | When its latest run started. |
| `keelson_job_last_run_success` | 1 when the latest finished run succeeded, 0 when it failed or was missed. Absent while a run is going or when the latest was skipped, which says nothing about whether the job works. |
| `keelson_job_last_success_timestamp_seconds` | When the job last succeeded, among its 50 latest runs; absent when none did. |
| `keelson_server_backup_last_run_success` | 1 when the latest [backup of the server itself](./databases.md#the-server-itself) succeeded, 0 when it failed. Only on a server that schedules them. |
| `keelson_server_backup_last_success_timestamp_seconds` | When the server itself was last backed up; absent when it never was. |
| `keelson_backup_scheduled` | 1 for a database with a backup schedule that is not paused. Only databases with a `backups` section are listed. |
| `keelson_backup_last_run_success` | As for a job, for the database's backup runs. |
| `keelson_backup_last_success_timestamp_seconds` | When a backup of the database last succeeded, among the 50 latest runs; absent when none did. |
| `keelson_backup_last_success_duration_seconds` | How long that backup took. |
| `keelson_proof_timestamp_seconds{kind,subject}` | When the agent last saw a thing proven: `restore` (a backup restored into a scratch database and compared), `key` (a private key opened a backup), `alert` (a test notification was delivered). `subject` is `project/service@environment` for a database, empty for `alert`. |
| `keelson_delivery_deployments{window,status}` | Deployments that finished in the last 30 days by outcome (`succeeded`, `failed`, `rolled_back`, `rollback_failed`). |
| `keelson_delivery_deploys_per_day{window}`, `keelson_delivery_change_failure_ratio{window}` | The frequency, and the share that did not leave the new version serving (absent when nothing finished). See [Delivery performance](./delivery.md). |
| `keelson_delivery_incidents{window}`, `keelson_delivery_restore_seconds{window,quantile}` | Outages of the window and how long they lasted (`quantile` 0.5 and 1). |
| `keelson_delivery_lead_time_seconds{window,quantile}`, `keelson_delivery_lead_time_deployments{window}` | Commit to production over the deployments whose commit time the caller sent (`quantile` 0.5 and 0.9), and how many that is. |
| `keelson_collector_success{collector}` | 1 when a part of the answer could be read: `engine`, `services`, `usage`, `jobs`, `backups`, `proofs`, `delivery`. 0 means its series are missing from this scrape. |
| `keelson_scrape_duration_seconds` | How long the answer took to collect. |

- `window` is always `30d`.
- If a part cannot be read, its series are missing and `keelson_collector_success` is 0. The rest is still there.
- Counters go back to zero when the agent restarts, not when a service does. `rate()` handles it.

## Grafana

Two dashboards are in [`docs/examples/grafana`](../examples/grafana/provisioning.yaml): `server.json` (machines, services, jobs, backups) and `delivery.json` (deployments).

In Grafana, use *Dashboards, New, Import*. Or copy `provisioning.yaml` to `/etc/grafana/provisioning/dashboards/` and the two JSON files to `/var/lib/grafana/dashboards/keelson/`, then restart Grafana.

## Requests, errors, duration

They come from the proxy's [access log](./proxy.md#platformproxy), with nothing to add to your application. Requests for unknown domains are counted together, without a `host`.

```promql
# Requests a second, per host
sum by (host) (rate(keelson_http_requests_total[5m]))
# Share of errors
sum by (host) (rate(keelson_http_requests_total{code="5xx"}[5m])) / sum by (host) (rate(keelson_http_requests_total[5m]))
# 95th percentile of the time to answer
histogram_quantile(0.95, sum by (host, le) (rate(keelson_http_request_duration_seconds_bucket[5m])))
```

You can also use them to [stop a bad deployment](./deployments.md#metric-gates).

## What it does not do

- It keeps no history: Prometheus does.
- It does not cover containers Keelson does not manage. Use cAdvisor for those.
