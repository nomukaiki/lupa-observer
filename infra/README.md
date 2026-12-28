# Lupa on Google Cloud

```
SDKs, browser ──HTTPS──▶ Cloud Run  lupa ──private network──▶ VM  lupa-clickhouse ──▶ data disk ──▶ daily snapshots
                         collector and dashboard               ClickHouse, no public address
```

| Resource | Notes |
|----------|-------|
| Cloud Run `lupa` | Scales to zero, 3 instances at most |
| Cloud Run `lupa-camera` | The browser that pictures websites (`camera/`). Only `lupa` may call it, and it has no access to anything. Scales to zero, 2 instances at most |
| VM `lupa-clickhouse` | e2-medium (2 shared CPUs, 4 GB), Container-Optimized OS. `clickhouse/start.sh` starts ClickHouse at every boot |
| Disk `lupa-clickhouse-data` | 20 GB, a snapshot at 03:00 UTC kept 14 days. Terraform refuses to delete it |
| Network `lupa` | The machine accepts port 8123 from Cloud Run only, and SSH through IAP |
| Artifact Registry | `lupa` for our images; `lupa-docker-hub` fetches ClickHouse, as the machine cannot reach the internet |
| Secret Manager | ClickHouse password, dashboard password, session key and proxy key, all generated, and the Google client secret and Bing key if you use them |

**Cost:** about $30 a month, nearly all of it the machine. That is an estimate: check it in the [pricing calculator](https://cloud.google.com/products/calculator), and set a budget alert.

## Once

You need `terraform` and `gcloud`, and a project with billing:

```bash
gcloud auth login && gcloud auth application-default login
gcloud config set project PROJECT
gcloud services enable cloudresourcemanager.googleapis.com serviceusage.googleapis.com storage.googleapis.com
gcloud storage buckets create gs://PROJECT-tfstate --location=europe-west1 --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://PROJECT-tfstate --versioning
```

```bash
cd infra
cp terraform.tfvars.example terraform.tfvars   # project and apps
terraform init -backend-config="bucket=PROJECT-tfstate"
```

Commit the `.terraform.lock.hcl` this writes.

## Deploy

```bash
infra/deploy.sh
```

It builds the images from your working copy, applies Terraform (which asks first) and prints the address. If the first run fails with `PERMISSION_DENIED` on the build, run it again: a new account's access takes a minute to work.

```bash
terraform -chdir=infra output -raw dashboard_password
terraform -chdir=infra output write_keys
```

### From GitHub

Once set up, every merge to `main` goes live by itself after its checks pass. **Actions → CI → Run workflow** does the same by hand.

It puts new images on Cloud Run and nothing else, the camera's only when `camera/` changed. After a change in `infra/` or `terraform.tfvars`, run `infra/deploy.sh` as well; the job warns when a merge touched `infra/`. A version that does not start never gets visitors: the one before keeps running.

1. Set `github_repository_id` in `terraform.tfvars` (`gh api repos/OWNER/REPO --jq .id`) and run `infra/deploy.sh`. No key is made: Google accepts only runs of that repository's `main` branch.
2. Give the job its addresses, and turn it on:

   ```bash
   terraform -chdir=infra output -json github_secrets | jq -r 'to_entries[] | "\(.key)=\(.value)"' | gh secret set -f -
   gh variable set DEPLOY --body true
   ```

They are not passwords. As secrets, GitHub keeps them out of the public logs. To stop deploying from GitHub: `gh variable set DEPLOY --body false`.

To go back to an earlier version, revert its merge, or choose an older revision in the Cloud Run console.

### Settings

To add an app, press **Add an app** in the dashboard. Adding it to `apps` in `terraform.tfvars` and deploying also works, and can limit its key to its website.

## Sign in with Google

Until this is set up, the dashboard asks for the generated password. Afterwards the password no longer works, and only the accounts you list get in.

1. In the [Google Auth Platform](https://console.cloud.google.com/auth/overview), choose Lupa's project and press **Get started**. Audience: **External**. The app asks only for the email address, so it needs no test users and no verification.
2. [Create a client](https://console.cloud.google.com/auth/clients/create) of type **Web application**. Under **Authorized redirect URIs**, add Lupa's address followed by `/login/google/callback`, for example `https://lupa-….a.run.app/login/google/callback`.
3. Copy the client ID and secret into `terraform.tfvars` straight away, as Google shows the secret only once. That file is not committed. Add who may come in:

   ```hcl
   google_client_id     = "….apps.googleusercontent.com"
   google_client_secret = "…"
   allowed_emails       = ["you@example.com"]
   ```

4. Deploy. Google can take from 5 minutes to a few hours to accept a new redirect address.

Addresses must be Gmail or Google Workspace. Taking one off the list and deploying signs that person out. To go back to the password, remove the three settings and deploy.

## Search engines

The Search view checks each app's website without any setup: `site` in `apps`, or else its first origin. For the searches and clicks:

**Google**

1. Set `search_console = true` and deploy. That turns the Search Console API on in the project.
2. In [Search Console](https://search.google.com/search-console), add each site if it is not there yet. A Domain property covers http, https and www.
3. For each site, open **Settings → Users and permissions → Add user**, and add the address from `terraform -chdir=infra output -raw service_account` with **Full** permission. Restricted is enough for the numbers, but not for sending sitemaps or looking pages up.

There is no key to keep: Lupa signs in as its own service account.

**Bing**

1. Add the sites in [Bing Webmaster Tools](https://www.bing.com/webmasters). It can import them from Search Console.
2. Create an API key there, under **Settings → API access**. It gives access to every site in that account.
3. Set `bing_webmaster_api_key` and deploy.

## Your own domain

A small Cloudflare Worker (`cloudflare/`) answers on the domain and passes every request to Cloud Run. The dashboard and the collector share the one address, and Cloudflare tells Lupa each visitor's country, and the address to [limit events by](../docs/architecture.md#limits), which is not stored. The `run.app` address keeps working.

1. Have the domain on Cloudflare, without records on the name you will use, and sign in once with `npx wrangler login`.
2. Run `infra/cloudflare/deploy.sh lupa.observer`. It creates the DNS record and the certificate too; the certificate can take a few minutes. Run it again only when something in `cloudflare/` or the generated `proxy-key` changes, right after `infra/deploy.sh`: until the Worker has the same key as Lupa, all its visitors share one allowance.
3. With Google sign-in, add `https://lupa.observer/login/google/callback` to the client's redirect URIs.

Workers' free plan covers 100,000 requests a day.

## Look after ClickHouse

Its logs: `gcloud compute ssh lupa-clickhouse --tunnel-through-iap --zone europe-west1-b --command "docker logs --tail 50 clickhouse"`

- **After changing** `clickhouse/` or `clickhouse_image`, deploy, then restart it: `gcloud compute instances reset lupa-clickhouse --zone europe-west1-b`. It is away for about a minute; the SDKs keep their events and send them again.
- **More disk:** raise `clickhouse_disk_gb`, deploy, restart.
- **Restore a snapshot:** make a disk from it (`gcloud compute disks create … --source-snapshot`), and swap it for `lupa-clickhouse-data`. Up to a day of events is lost.
- **Moving to ClickHouse Cloud** later means copying one table and changing `CLICKHOUSE_URL` and the password in `cloud_run.tf`.
