resource "azurerm_key_vault" "main" {
  name                       = var.key_vault_name
  resource_group_name        = azurerm_resource_group.main.name
  location                   = azurerm_resource_group.main.location
  tenant_id                  = data.azurerm_client_config.current.tenant_id
  sku_name                   = "standard"
  rbac_authorization_enabled = true
  soft_delete_retention_days = 90
  purge_protection_enabled   = true
  tags                       = local.tags
}

resource "azurerm_user_assigned_identity" "runtime" {
  for_each            = toset(["api", "migration", "maintenance"])
  name                = "${local.prefix}-${each.key}"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  tags                = local.tags
}

locals {
  api_secret_refs = {
    database-url             = var.secret_ids.database_url
    supabase-publishable-key = var.secret_ids.supabase_publishable_key
    groq-api-key             = var.secret_ids.groq_api_key
    assemblyai-api-key       = var.secret_ids.assemblyai_api_key
    ghcr-pull-token          = var.secret_ids.ghcr_pull_token
  }
  api_secrets = { for name, id in local.api_secret_refs : name => id if id != null }
  secret_refs = {
    api_database         = { identity = "api", id = var.secret_ids.database_url }
    api_supabase         = { identity = "api", id = var.secret_ids.supabase_publishable_key }
    api_groq             = { identity = "api", id = var.secret_ids.groq_api_key }
    api_assembly         = { identity = "api", id = var.secret_ids.assemblyai_api_key }
    migration            = { identity = "migration", id = var.secret_ids.migration_database_url }
    maintenance          = { identity = "maintenance", id = var.secret_ids.database_url }
    api_registry         = { identity = "api", id = var.secret_ids.ghcr_pull_token }
    migration_registry   = { identity = "migration", id = var.secret_ids.ghcr_pull_token }
    maintenance_registry = { identity = "maintenance", id = var.secret_ids.ghcr_pull_token }
  }
  secret_access = { for name, ref in local.secret_refs : name => ref if ref.id != null }
}

# Secret-scoped RBAC keeps the DDL credential unavailable to API/maintenance identities.
resource "azurerm_role_assignment" "secrets" {
  for_each             = local.secret_access
  scope                = "${azurerm_key_vault.main.id}/secrets/${split("/", each.value.id)[4]}"
  role_definition_name = "Key Vault Secrets User"
  principal_id         = azurerm_user_assigned_identity.runtime[each.value.identity].principal_id
}

resource "azurerm_role_definition" "plan" {
  name  = "${local.prefix}-terraform-reader"
  scope = azurerm_resource_group.main.id
  permissions {
    # AzureRM refresh calls ListSecrets even for Key Vault-backed apps/jobs.
    # This identity is already trusted with the secret-bearing Terraform state.
    actions = ["*/read", "Microsoft.App/containerApps/listSecrets/action", "Microsoft.App/jobs/listSecrets/action"]
  }
  assignable_scopes = [azurerm_resource_group.main.id]
}

resource "azurerm_role_assignment" "plan" {
  scope              = azurerm_resource_group.main.id
  role_definition_id = azurerm_role_definition.plan.role_definition_resource_id
  principal_id       = var.plan_principal_id
}

resource "azurerm_role_definition" "deploy" {
  name  = "${local.prefix}-image-deployer"
  scope = azurerm_resource_group.main.id
  permissions {
    actions = [
      "Microsoft.App/containerApps/read", "Microsoft.App/containerApps/write",
      "Microsoft.App/containerApps/revisions/read",
      "Microsoft.App/jobs/read", "Microsoft.App/jobs/write", "Microsoft.App/jobs/start/action",
      "Microsoft.App/jobs/executions/read", "Microsoft.App/jobs/execution/read", "Microsoft.App/managedEnvironments/read",
      "Microsoft.Resources/subscriptions/resourceGroups/read"
    ]
  }
  assignable_scopes = [azurerm_resource_group.main.id]
}

resource "azurerm_role_assignment" "deploy" {
  scope              = azurerm_resource_group.main.id
  role_definition_id = azurerm_role_definition.deploy.role_definition_resource_id
  principal_id       = var.deploy_principal_id
}
