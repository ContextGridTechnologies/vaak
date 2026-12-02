# Vaak Azure pilot infrastructure

These are local definitions. No apply, account setup, DNS change, or deployment is automatic. Use a separate Vaak subscription/resource group, state account, key, and identities. Register Microsoft.App, Microsoft.DBforPostgreSQL, Microsoft.Network, Microsoft.KeyVault, Microsoft.ManagedIdentity, Microsoft.OperationalInsights and Microsoft.Storage before an operator applies: automatic provider registration is disabled.

## Validate without Azure credentials

```sh
terraform fmt -check -recursive infra/terraform
terraform -chdir=infra/terraform/bootstrap init -backend=false -input=false
terraform -chdir=infra/terraform/bootstrap validate
terraform -chdir=infra/terraform/azure init -backend=false -input=false
terraform -chdir=infra/terraform/azure validate
```

The checked-in provider lockfiles pin AzureRM 4.x. `terraform init -backend=false` and `validate` check schema, not region quota, SKU availability, network reachability or OIDC/RBAC propagation. Verify PostgreSQL `B_Standard_B1ms` and Container Apps Consumption availability in the chosen subscription/region before approving an apply.

## One-time operator setup

1. Review and apply `bootstrap` with a privileged **separate operator identity**, not either CI identity. Supply subscription ID and a globally unique lowercase storage account name. Its local state contains state infrastructure metadata. Store it securely; once storage exists, migrate this root to a distinct Blob key (`vaak/bootstrap.tfstate`) using an `azurerm` backend block and `terraform init -migrate-state`. Do not use the workload key for bootstrap state. The operator needs storage data access for migration.
2. Copy `azure/backend.hcl.example` and `azure/envs/pilot.tfvars.example` to ignored local files. Use real names/IDs, the public image's immutable digest, an HTTPS API origin, the bootstrap identities' **principal IDs**, and four secret reference URLs. Set `TF_VAR_postgres_admin_password` securely outside files. State stores this password even though Terraform marks it sensitive. The plan identity can read state, so it is trusted; the deploy identity has no state role. Never publish state, plan artifacts, local tfvars, URLs with credentials, or these values through Vite.
3. Initialize the workload Blob backend (`terraform init -backend-config=backend.hcl`); Azure AD/OIDC auth uses `ARM_*` environment variables. The native Azure backend uses Blob leases for state locking. The operator needs Blob Data Contributor; CI plan already has it on the state container. Use a unique key per environment.
4. Bootstrap foundation resources before containers reference secrets. Review a targeted **initial** plan/apply for `azurerm_key_vault.main`, `azurerm_postgresql_flexible_server_database.main`, `azurerm_container_app_environment.main` and dependencies. Targeting is only for this dependency bootstrap, not routine deployment. Keep the full later plan review mandatory. Temporarily grant the operator Key Vault Secrets Officer, create the four named secrets in this vault, then remove that temporary grant. Terraform never reads or writes their values.
5. From an operator-controlled runner connected to this VNET (VPN/private runner/temporary administration host), set the administrator DATABASE_URL plus VAAK_MIGRATION_DB_PASSWORD and VAAK_API_DB_PASSWORD (at least 20 characters each), then run `python -m vaak_backend.maintenance bootstrap-db`. The fixed roles are `vaak_migrator` (DDL owner) and `vaak_api` (runtime DML). Run `python -m alembic upgrade head` with the migration role URL, then rerun bootstrap-db as administrator to tighten existing table grants: runtime cannot alter/delete ledger entries or write the migration marker. The API and maintenance secret use the DML-only URL. Never use `vaakadmin` for runtime. Keep credentials in Key Vault; use TLS certificate verification. The private database deliberately has no public firewall rules and GitHub-hosted runners cannot connect directly. See [backend setup](../../apps/backend/README.md) for local equivalents.
6. Review/apply a targeted initial plan for `azurerm_container_app_job.migration` and dependencies, then run that manual migration job inside the private environment and wait for Succeeded. Review/apply the complete workload plan afterward; API readiness stays false until the schema is current. Routine image deliveries use the protected workflow instead of targeted Terraform operations. Verify `/health/live`, `/health/ready`, Supabase Google provider and the allowed backend callback `${PUBLIC_BASE_URL}/v1/auth/google/callback\?state=*`, and desktop login before enabling any pilot usage. Keep `managed_enabled=false` until explicit launch approval. Payments remain disabled.

The pilot intentionally uses PostgreSQL 16 / B1ms / 32 GiB / seven-day backups without HA. `prevent_destroy` protects the server and database; prove backup restore before inviting users. Container Apps has a public HTTPS API and a workload-profiles environment with the Consumption profile, a `/24` delegated subnet and a separate PostgreSQL `/28`. Key Vault stays publicly reachable with Entra RBAC; secrets are separately scoped to API, migration, and maintenance identities. No NAT Gateway, ACR, Redis or dedicated compute is provisioned.

## GitHub configuration and delivery

Create protected GitHub environments **vaak-pilot** and **vaak-infra-plan**, require reviewers, and restrict deployments to `main`. Bootstrap federation subjects match those exact environment names. Environment rules are security configuration outside this repository; configure them before enabling workflows. CI identities have distinct duties: plan has resource read and app/job ListSecrets refresh permissions on the workload RG plus state Blob permissions; deploy has only Container Apps read/write/start permissions and cannot grant roles, edit Key Vault or access the database directly. Azure RBAC cannot restrict container-app write to the image property, so keep the protected workflow reviewed; its `az` commands change only named container images. A privileged operator still owns Terraform applies.

Repository variables:

- `VITE_CLOUD_BASE_URL`: public API origin embedded consistently in every desktop release variant; no secret values.
- `ENABLE_BACKEND_DEPLOY=true`: explicitly enable manual delivery after environment protections are set.
- `ENABLE_INFRA_PLAN=true`: explicitly enable the trusted manual remote-state plan.

`vaak-pilot` variables: `AZURE_RESOURCE_GROUP`, `AZURE_API_NAME`, `AZURE_MIGRATION_JOB`, `AZURE_MAINTENANCE_JOB`, `AZURE_DEPLOY_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`.

`vaak-infra-plan` variables: `AZURE_PLAN_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `STATE_RESOURCE_GROUP`, `STATE_STORAGE_ACCOUNT`, and `AZURE_TFVARS_JSON` containing the nonsecret real pilot tfvars object. Its `POSTGRES_ADMIN_PASSWORD` environment secret must match the existing admin password; a mismatch appears as a proposed rotation in the reviewed plan. It must never be merged blindly.

`backend-ci.yml` runs tests against PostgreSQL 16 and builds the Dockerfile on pull requests without cloud/registry credentials. `infra-plan.yml` performs fmt and both-root validation on untrusted pull requests; Azure credentials are only requested on an explicitly enabled manual main-branch run. It never applies or uploads a plan/state artifact.

`backend-deploy.yml` builds and pushes `ghcr.io/<owner>/<repo>-backend:<commit>`, verifies an **anonymous pull** of the digest (new GHCR packages must first be made public in GitHub package settings), updates/runs the migration job and waits for that exact execution to succeed. It then updates maintenance/API images to the same digest, waits for the latest ready revision, and smokes both health endpoints. Failed delivery restores previous API/maintenance digests and checks rollback health. A failed migration never updates the API. Database downgrade is never automatic: migrations must remain compatible with the previous API. Terraform ignores only the three image fields so later applies retain delivery ownership without hiding configuration drift. Do not run Terraform applies concurrently with image delivery.

The maintenance job runs every five minutes, with a four-minute timeout and no retries. The backend must make its expiry/reconciliation work idempotent and safe if executions overlap. API runs one Uvicorn worker per replica, 0.25 CPU / 0.5 GiB, 0–2 replicas. Managed usage remains disabled in Terraform configuration by default and purchases remain disabled. Uvicorn access logs are disabled so OAuth query parameters do not enter request logs.

Use `secret_ids.assemblyai_api_key` for current desktop live dictation. The
optional `groq_api_key` reference supports the older WAV endpoint. Verify that
the hosted ingress forwards HTTP request chunks before EOF. The
`managed_concurrency_limit` defaults to 2 and can be raised to 20 after
validating ingress, resource use, and provider limits.

## Sources checked for these definitions

- [HashiCorp AzureRM provider](https://registry.terraform.io/providers/hashicorp/azurerm/latest/docs) and provider schema via `terraform validate`.
- [Azure Container Apps custom VNETs](https://learn.microsoft.com/en-us/azure/container-apps/custom-virtual-networks): workload-profile subnets need `/27` or larger and Microsoft.App/environments delegation.
- [PostgreSQL private VNET networking](https://learn.microsoft.com/en-us/azure/postgresql/networking/concepts-networking-private): delegated subnet and private DNS requirements.
- [Azure Container Apps jobs CLI](https://learn.microsoft.com/en-us/cli/azure/containerapp/job) and [execution status](https://learn.microsoft.com/en-us/cli/azure/containerapp/job/execution).
- [Terraform Azure Blob backend](https://developer.hashicorp.com/terraform/language/backend/azurerm): Azure AD/OIDC authentication and native Blob locking.
