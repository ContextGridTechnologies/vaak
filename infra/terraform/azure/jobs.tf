resource "azurerm_container_app_job" "migration" {
  name                         = "${local.prefix}-migration"
  resource_group_name          = azurerm_resource_group.main.name
  location                     = azurerm_resource_group.main.location
  container_app_environment_id = azurerm_container_app_environment.main.id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 600
  replica_retry_limit          = 0
  manual_trigger_config {
    parallelism              = 1
    replica_completion_count = 1
  }
  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.runtime["migration"].id]
  }
  secret {
    name                = "database-url"
    key_vault_secret_id = var.secret_ids.migration_database_url
    identity            = azurerm_user_assigned_identity.runtime["migration"].id
  }
  secret {
    name                = "ghcr-pull-token"
    key_vault_secret_id = var.secret_ids.ghcr_pull_token
    identity            = azurerm_user_assigned_identity.runtime["migration"].id
  }
  registry {
    server               = "ghcr.io"
    username             = var.ghcr_username
    password_secret_name = "ghcr-pull-token"
  }
  template {
    container {
      name    = "migration"
      image   = var.image
      cpu     = 0.25
      memory  = "0.5Gi"
      command = ["python", "-m", "alembic", "upgrade", "head"]
      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name  = "PGSSLROOTCERT"
        value = "/etc/ssl/certs/ca-certificates.crt"
      }
    }
  }
  lifecycle { ignore_changes = [template[0].container[0].image] }
  depends_on = [azurerm_role_assignment.secrets]
  tags       = local.tags
}

resource "azurerm_container_app_job" "maintenance" {
  name                         = "${local.prefix}-maintenance"
  resource_group_name          = azurerm_resource_group.main.name
  location                     = azurerm_resource_group.main.location
  container_app_environment_id = azurerm_container_app_environment.main.id
  workload_profile_name        = "Consumption"
  replica_timeout_in_seconds   = 240
  replica_retry_limit          = 0
  schedule_trigger_config {
    cron_expression          = "*/5 * * * *"
    parallelism              = 1
    replica_completion_count = 1
  }
  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.runtime["maintenance"].id]
  }
  secret {
    name                = "database-url"
    key_vault_secret_id = var.secret_ids.database_url
    identity            = azurerm_user_assigned_identity.runtime["maintenance"].id
  }
  secret {
    name                = "ghcr-pull-token"
    key_vault_secret_id = var.secret_ids.ghcr_pull_token
    identity            = azurerm_user_assigned_identity.runtime["maintenance"].id
  }
  registry {
    server               = "ghcr.io"
    username             = var.ghcr_username
    password_secret_name = "ghcr-pull-token"
  }
  template {
    container {
      name    = "maintenance"
      image   = var.image
      cpu     = 0.25
      memory  = "0.5Gi"
      command = ["python", "-m", "vaak_backend.maintenance", "run"]
      env {
        name        = "DATABASE_URL"
        secret_name = "database-url"
      }
      env {
        name  = "PGSSLROOTCERT"
        value = "/etc/ssl/certs/ca-certificates.crt"
      }
    }
  }
  lifecycle { ignore_changes = [template[0].container[0].image] }
  depends_on = [azurerm_role_assignment.secrets]
  tags       = local.tags
}
