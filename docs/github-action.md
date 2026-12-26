# GitHub Action

Deploy from GitHub Actions when you build your own image. The job fails if the new version does not become healthy.

If you want Keelson to build your code on each push, you don't need this: [connect GitHub](./hosting.md#github).

## Use it

1. Store two secrets in your repository: `KEELSON_DEPLOY_SECRET` and `KEELSON_READ_TOKEN`. They belong to the agent of your server ([where to find them](./reference/api.md#signed-requests)).
2. Add the step after your image is pushed:

```yaml
jobs:
  deploy:
    runs-on: ubuntu-latest
    permissions: { contents: read, packages: write }
    steps:
      - uses: actions/checkout@v4
      - run: |
          echo "${{ secrets.GITHUB_TOKEN }}" | docker login ghcr.io -u "${{ github.actor }}" --password-stdin
          docker build -t ghcr.io/example/shop:${{ github.sha }} .
          docker push ghcr.io/example/shop:${{ github.sha }}
      - uses: 0x2u/keelson/action@v1.0.0
        with:
          url: https://agent.example.com
          service: shop/web              # project/service, or project/service@environment
          tag: ${{ github.sha }}
          deploy-secret: ${{ secrets.KEELSON_DEPLOY_SECRET }}
          read-token: ${{ secrets.KEELSON_READ_TOKEN }}
```

GitHub must be able to reach the agent at `url`. An agent that only calls the dashboard has no such address: use an [API token](./hosting.md#api-tokens-rest-api-and-mcp) of the dashboard instead.

## Inputs

| Input | Meaning |
|---|---|
| `url` | The address of the agent. |
| `service` | The service to deploy. |
| `tag` or `digest` | What to deploy. The commit of the push by default. |
| `deploy-secret`, `read-token` | The two secrets of the agent. |
| `timeout` | How long to wait, in seconds. 600 by default. |
| `ca-cert`, `client-cert`, `client-key` | PEM contents, for a private authority or certificates on both sides. |
| `committed-at` | The time of the commit, to measure the [lead time](./reference/delivery.md). Filled by itself. `""` sends nothing. |
| `allow-insecure-http` | `true` accepts an `http://` address. The read token then travels in clear. |

**Outputs:** `deployment-id` and `status`.

The runner needs `curl`, `openssl` and `jq`. Those of GitHub have them.

## When the job fails

| Cause | What to do |
|---|---|
| The deployment did not succeed | Open its page in the dashboard: the step that failed is open. |
| The signature is refused | Check the secret, and the clock of your runner (5 minutes at most). |
| `409` | The service is stopped, or another deployment is running. |
| Timeout | The job stops waiting. The deployment goes on. |
