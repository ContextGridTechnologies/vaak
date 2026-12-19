resource "azurerm_log_analytics_workspace" "main" {
  name                = "${local.prefix}-logs"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  sku                 = "PerGB2018"
  retention_in_days   = 30
  daily_quota_gb      = 0.1
  tags                = local.tags
}

resource "azurerm_container_app_environment" "main" {
  name                       = "${local.prefix}-environment"
  resource_group_name        = azurerm_resource_group.main.name
  location                   = azurerm_resource_group.main.location
  infrastructure_subnet_id   = azurerm_subnet.apps.id
  log_analytics_workspace_id = azurerm_log_analytics_workspace.main.id
  workload_profile {
    name                  = "Consumption"
    workload_profile_type = "Consumption"
  }
  tags = local.tags
}

resource "azurerm_container_app" "api" {
  name                         = "${local.prefix}-api"
  resource_group_name          = azurerm_resource_group.main.name
  container_app_environment_id = azurerm_container_app_environment.main.id
  workload_profile_name        = "Consumption"
  revision_mode                = "Single"
  identity {
    type         = "UserAssigned"
    identity_ids = [azurerm_user_assigned_identity.runtime["api"].id]
  }
  dynamic "secret" {
    for_each = local.api_secrets
    content {
      name                = secret.key
      key_vault_secret_id = secret.value
      identity            = azurerm_user_assigned_identity.runtime["api"].id
    }
  }
  registry {
    server               = "ghcr.io"
    username             = var.ghcr_username
    password_secret_name = "ghcr-pull-token"
  }
  ingress {
    external_enabled           = true
    allow_insecure_connections = false
    target_port                = 8000
    transport                  = "http"
    traffic_weight {
      percentage      = 100
      latest_revision = true
    }
  }
  template {
    min_replicas = var.keep_api_warm ? 1 : 0
    max_replicas = 2
    container {
      name    = "api"
      image   = var.image
      cpu     = 0.25
      memory  = "0.5Gi"
      command = ["python", "-m", "uvicorn", "vaak_backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--no-access-log"]
      dynamic "env" {
        for_each = {
          APP_ENV                   = "production"
          PUBLIC_BASE_URL           = var.public_base_url
          SUPABASE_URL              = var.supabase_url
          MANAGED_ENABLED           = tostring(var.managed_enabled)
          MANAGED_CONCURRENCY_LIMIT = tostring(var.managed_concurrency_limit)
          PAYMENTS_ENABLED          = "false"
          PGSSLROOTCERT             = "/etc/ssl/certs/ca-certificates.crt"
          PILOT_USER_IDS            = var.pilot_user_ids
          DAILY_PROVIDER_BUDGET_USD = tostring(var.daily_provider_budget_usd)
        }
        content {
          name  = env.key
          value = env.value
        }
      }
      dynamic "env" {
        for_each = {
          for name, secret in {
            DATABASE_URL             = "database-url"
            SUPABASE_PUBLISHABLE_KEY = "supabase-publishable-key"
            GROQ_API_KEY             = "groq-api-key"
            ASSEMBLYAI_API_KEY       = "assemblyai-api-key"
          } : name => secret if contains(keys(local.api_secrets), secret)
        }
        content {
          name        = env.key
          secret_name = env.value
        }
      }
      liveness_probe {
        transport = "HTTP"
        port      = 8000
        path      = "/health/live"
      }
      readiness_probe {
        transport               = "HTTP"
        port                    = 8000
        path                    = "/health/ready"
        interval_seconds        = 2
        success_count_threshold = 2
        failure_count_threshold = 15
      }
      startup_probe {
        transport = "HTTP"
        port      = 8000
        path      = "/health/live"
        # Detect startup promptly without shortening the five-minute startup budget.
        interval_seconds        = 2
        failure_count_threshold = 150
      }
    }
    http_scale_rule {
      name                = "http"
      concurrent_requests = "10"
    }
  }
  # CI owns image delivery only. Terraform still detects config, identity, and scale drift.
  lifecycle { ignore_changes = [template[0].container[0].image] }
  depends_on = [azurerm_role_assignment.secrets]
  tags       = local.tags
}
