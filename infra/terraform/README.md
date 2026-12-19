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

The checked-in provider lockfiles pin AzureRM 4.x. `terraform init -backend=false` and `validate` check schema, not region quota, SKU availability, network reachability or OIDC/RBAC propagation. Verify PostgreSQL `B_Standard_B1ms` in India South Central and Container Apps Consumption in Central India for the chosen subscription before approving an apply.

## One-time operator setup

1. Review and apply `bootstrap` with a privileged **separate operator identity**, not either CI identity. Supply the subscription ID, the state resource group name, and a globally unique lowercase storage account name. For an existing bootstrap state, use its existing resource group name. Its local state contains state infrastructure metadata. After storage exists, keep an ignored backup of the local state and add an `azurerm` backend block in the ignored `bootstrap/backend.tf`. Run `terraform init -migrate-state` with Entra authentication and a distinct bootstrap Blob key. The operator needs Storage Blob Data Contributor access to the state container for this migration.
2. Copy `azure/backend.hcl.example` and `azure/envs/pilot.tfvars.example` to ignored local files. Set the immutable private GHCR image digest, pull account username, HTTPS API origin, the bootstrap identities' **principal IDs**, and Key Vault secret reference URLs. An operator with package write access must publish and verify the first private image before provisioning the app and jobs. Link the package to the Vaak repository and grant that repository Actions access. Keep database credentials out of tfvars, logs, plan artifacts and Vite. The plan identity can read state and the deploy identity has no state role. [GHCR package permissions](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)
3. Initialize the workload Blob backend (`terraform init -backend-config=backend.hcl`); Azure AD/OIDC auth uses `ARM_*` environment variables. The native Azure backend uses Blob leases for state locking. The operator needs Blob Data Contributor; CI plan already has it on the state container. Use a unique key per environment.
4. Bootstrap foundation resources before containers reference secrets. For a **new PostgreSQL server**, create the vault first with a targeted initial apply and give the operator temporary Key Vault secret write access. Set `provision_postgres_admin_secret = true` and supply the same `TF_VAR_postgres_admin_password_wo` securely for plan and apply. The database apply writes `db-password` to the vault and uses the same write-only value for PostgreSQL. Keep this setting disabled on an existing server that uses the legacy password input. The first plan records a Terraform address move for the legacy server. Verify that it proposes no Azure resource additions, updates, or deletions before applying any state change. Adopting write-only provisioning for that server needs a separate state and credential migration, since older state versions may still contain the credential. Create the remaining referenced secrets, including the GHCR read-only pull token as `ghcr-pull-token`, then remove temporary vault access. The API and jobs use Key Vault references. [Terraform write-only arguments](https://developer.hashicorp.com/terraform/language/manage-sensitive-data/write-only) · [GHCR authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
5. From an operator-controlled runner connected to this VNET (VPN/private runner/temporary administration host), set the administrator DATABASE_URL plus VAAK_MIGRATION_DB_PASSWORD and VAAK_API_DB_PASSWORD (at least 20 characters each), then run `python -m vaak_backend.maintenance bootstrap-db`. The fixed roles are `vaak_migrator` (DDL owner) and `vaak_api` (runtime DML). Run `python -m alembic upgrade head` with the migration role URL, then rerun bootstrap-db as administrator to tighten existing table grants: runtime cannot alter/delete ledger entries or write the migration marker. The API and maintenance secret use the DML-only URL. Never use `vaakadmin` for runtime. Keep credentials in Key Vault; use TLS certificate verification. The private database deliberately has no public firewall rules and GitHub-hosted runners cannot connect directly. See [backend setup](../../apps/backend/README.md) for local equivalents.
6. Review/apply a targeted initial plan for `azurerm_container_app_job.migration` and dependencies, then run that manual migration job inside the private environment and wait for Succeeded. Review/apply the complete workload plan afterward; API readiness stays false until the schema is current. Routine image deliveries use the protected workflow instead of targeted Terraform operations. Verify `/health/live`, `/health/ready`, Supabase Google provider and the allowed backend callback `${PUBLIC_BASE_URL}/v1/auth/google/callback\?state=*`, and desktop login before enabling any pilot usage. Keep `managed_enabled=false` until explicit launch approval. Payments remain disabled.

The pilot uses PostgreSQL 16 / B1ms / 32 GiB / seven-day backups without HA. `prevent_destroy` protects the server and database. Prove backup restore before inviting users. Container Apps has a public HTTPS API on a `/24` delegated subnet with the Consumption workload profile. PostgreSQL uses a separate `/28` delegated subnet. If the database is in a separate region, verify both network peerings are connected and ensure that private DNS resolves from the application VNet before bootstrapping roles. Key Vault stays publicly reachable with Entra RBAC and secret-scoped runtime identities.

The pilot API origin is `https://api.vaak.dev`. After Azure creates the API, point the DNS-only `api` CNAME directly at its generated Container Apps hostname and add Azure's verification value as TXT at `asuid.api`. Bind the Azure-managed certificate, then check `https://api.vaak.dev/health/ready`. Use that same HTTPS origin for the Supabase callback allowlist and `VITE_CLOUD_BASE_URL`. [Azure custom domains and managed certificates](https://learn.microsoft.com/en-us/azure/container-apps/custom-domains-managed-certificates)

For a co-located deployment, set both `location` and `database_location` to the same region. The database uses the PostgreSQL subnet in the Container Apps VNet. Use the deployment's protected GitHub environment and excluded local tfvars for its resource names, CIDR, state key and Key Vault references.

## GitHub configuration and delivery

Create protected GitHub environments **prod** and **vaak-infra-plan**, require reviewers, and allow `release/backend/*` in **prod** and only `main` in **vaak-infra-plan**. Restrict creation and pushes for backend release branches to the deployment owner, with force pushes and deletion disabled. Bootstrap federation subjects match those exact environment names. Environment rules are security configuration outside this repository; configure them before enabling workflows. CI identities have distinct duties: plan has resource read and app/job ListSecrets refresh permissions on the workload RG plus state Blob permissions; deploy has only Container Apps read/write/start permissions and cannot grant roles, edit Key Vault or access the database directly. Azure RBAC cannot restrict container-app write to the image property, so keep the protected workflow reviewed; its `az` commands change only named container images. A privileged operator still owns Terraform applies.

Repository variables:

- `VITE_CLOUD_BASE_URL`: public API origin embedded consistently in every desktop release variant; no secret values.
- `ENABLE_BACKEND_DEPLOY=true`: explicitly enable backend release delivery after environment and release branch protections are set.
- `VAAK_DEPLOY_OWNER_ID` and `VAAK_DEPLOY_OWNER_LOGIN`: GitHub account ID and login of the authorized deployment operator.
- `ENABLE_INFRA_PLAN=true`: explicitly enable the trusted manual remote-state plan.

`prod` variables: `AZURE_RESOURCE_GROUP`, `AZURE_API_NAME`, `AZURE_MIGRATION_JOB`, `AZURE_MAINTENANCE_JOB`, `AZURE_DEPLOY_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`. Use the actual workload and OIDC identifiers from Azure.

`vaak-infra-plan` variables: `AZURE_PLAN_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `STATE_RESOURCE_GROUP`, `STATE_STORAGE_ACCOUNT`, `STATE_KEY`, and `AZURE_TFVARS_JSON` containing the actual environment's nonsecret tfvars object. Its `POSTGRES_ADMIN_PASSWORD` environment secret must match the existing admin password; a mismatch appears as a proposed rotation in the reviewed plan. It must never be merged blindly.

| GitHub Actions scope | Variable | Purpose |
| --- | --- | --- |
| Repository | `VITE_CLOUD_BASE_URL` | `https://api.vaak.dev` |
| `prod` | `AZURE_RESOURCE_GROUP` | API and jobs' resource group |
| `prod` | `AZURE_API_NAME` | Public API Container App |
| `prod` | `AZURE_MIGRATION_JOB` | Manual Alembic schema migration inside the database VNet |
| `prod` | `AZURE_MAINTENANCE_JOB` | Scheduled expiry and reconciliation job |
| `vaak-infra-plan` | `STATE_RESOURCE_GROUP` | Terraform state storage resource group |
| `vaak-infra-plan` | `STATE_STORAGE_ACCOUNT` | Terraform state storage account |
| `vaak-infra-plan` | `STATE_KEY` | Workload state blob key in the `tfstate` container |
| `vaak-infra-plan` | `AZURE_TFVARS_JSON` | Central US tfvars JSON, with Key Vault references and public settings |

Deployment OIDC uses the deploy identity's client ID. Infrastructure planning uses the plan identity's client ID. Both use the Azure tenant and subscription IDs from the deployed stack.

`backend-ci.yml` runs tests against PostgreSQL 16 and builds the Dockerfile on backend pull requests without cloud or registry credentials. Create a new branch named `release/backend/vMAJOR.MINOR.PATCH` from a checked commit on `main` to begin a backend release. The workflow verifies that the branch's creation commit is in `main` and runs the same checks on that exact commit before requesting production approval. Merging to `main` and later pushes to the release branch do not start a deployment. The workflow requires the named GitHub deployment owner for both the original run and any rerun. `infra-plan.yml` performs fmt and both-root validation on untrusted pull requests; Azure credentials are only requested on an explicitly enabled manual main-branch run. It never applies or uploads a plan/state artifact.

`backend-deploy.yml` checks that the GHCR package is private before it pushes `ghcr.io/<owner>/<repo>-backend:<commit>`. It verifies the digest with authenticated registry access, updates/runs the migration job and waits for that exact execution to succeed using Azure's configured pull credential. It then updates maintenance/API images to the same digest, waits for the latest ready revision, and smokes both health endpoints. Failed delivery restores previous API/maintenance digests and checks rollback health. A failed migration never updates the API. Database downgrade is never automatic: migrations must remain compatible with the previous API. Terraform ignores only the three image fields so later applies retain delivery ownership without hiding configuration drift. Do not run Terraform applies concurrently with image delivery.

The maintenance job runs every five minutes, with a four-minute timeout and no retries. The backend must make its expiry/reconciliation work idempotent and safe if executions overlap. The API runs one Uvicorn worker per replica, 0.25 CPU / 0.5 GiB, and scales from zero to two replicas by default. For production dictation, set `keep_api_warm = true` in the environment's private Terraform inputs to keep one replica running during idle periods. This can incur idle charges. Verify the minimum and readiness after deployment and repeat a request after the previous idle timeout. Set the flag to false to restore scale-to-zero. Managed usage remains disabled in Terraform configuration by default and purchases remain disabled. Uvicorn access logs are disabled so OAuth query parameters do not enter request logs.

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
