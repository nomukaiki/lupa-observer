# Lupa on Google Cloud

```
SDKs, browser ──HTTPS──▶ Cloud Run  lupa ──private network──▶ VM  lupa-clickhouse ──▶ data disk ──▶ daily snapshots
                         collector and dashboard               ClickHouse, no public address
```

| Resource | Notes |
|----------|-------|
| Cloud Run `lupa` | Scales to zero, 3 instances at most |
| VM `lupa-clickhouse` | e2-medium (2 shared CPUs, 4 GB), Container-Optimized OS. `clickhouse/start.sh` starts ClickHouse at every boot |
| Disk `lupa-clickhouse-data` | 20 GB, a snapshot at 03:00 UTC kept 14 days. Terraform refuses to delete it |
| Network `lupa` | The machine accepts port 8123 from Cloud Run only, and SSH through IAP |
| Artifact Registry | `lupa` for our images; `lupa-docker-hub` fetches ClickHouse, as the machine cannot reach the internet |
| Secret Manager | ClickHouse password, dashboard password and session key, all generated, and the Google client secret |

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

It builds the image from your working copy, applies Terraform (which asks first) and prints the address. If the first run fails with `PERMISSION_DENIED` on the build, run it again: a new account's access takes a minute to work.

```bash
terraform -chdir=infra output -raw dashboard_password
terraform -chdir=infra output write_keys
```

To add an app, add it to `apps` in `terraform.tfvars` and deploy.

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

## Your own domain

1. Verify the domain in [Search Console](https://search.google.com/search-console) with the account that runs Terraform.
2. Set `domain` in `terraform.tfvars` and deploy.
3. Add two DNS records, `ingest` and `app`, each a CNAME to `ghs.googlehosted.com`. In Cloudflare, set them to "DNS only", or Google cannot issue the certificates.
4. With Google sign-in, add `https://app.<domain>/login/google/callback` to the client's redirect URIs.

Without Cloudflare's proxy in front, nothing tells Lupa the visitor's country, so the Countries list stays empty.

## Look after ClickHouse

Its logs: `gcloud compute ssh lupa-clickhouse --tunnel-through-iap --zone europe-west1-b --command "docker logs --tail 50 clickhouse"`

- **After changing** `clickhouse/` or `clickhouse_image`, deploy, then restart it: `gcloud compute instances reset lupa-clickhouse --zone europe-west1-b`. It is away for about a minute; the SDKs keep their events and send them again.
- **More disk:** raise `clickhouse_disk_gb`, deploy, restart.
- **Restore a snapshot:** make a disk from it (`gcloud compute disks create … --source-snapshot`), and swap it for `lupa-clickhouse-data`. Up to a day of events is lost.
- **Moving to ClickHouse Cloud** later means copying one table and changing `CLICKHOUSE_URL` and the password in `cloud_run.tf`.
