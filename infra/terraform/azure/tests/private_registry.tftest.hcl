mock_provider "azurerm" {
  mock_data "azurerm_client_config" {
    defaults = { tenant_id = "00000000-0000-0000-0000-000000000004" }
  }
}

variables {
  subscription_id         = "00000000-0000-0000-0000-000000000001"
  key_vault_name          = "vaak-test-vault"
  postgres_server_name    = "vaak-test-postgres"
  postgres_admin_password = "test-only-placeholder"
  image                   = "ghcr.io/contextgridtechnologies/vaak-backend@sha256:0000000000000000000000000000000000000000000000000000000000000000"
  ghcr_username           = "vaak-test-pull"
  public_base_url         = "https://api.vaak.dev"
  supabase_url            = "https://example.supabase.co"
  plan_principal_id       = "00000000-0000-0000-0000-000000000002"
  deploy_principal_id     = "00000000-0000-0000-0000-000000000003"
  secret_ids = {
    database_url             = "https://vaak-test-vault.vault.azure.net/secrets/database-url"
    migration_database_url   = "https://vaak-test-vault.vault.azure.net/secrets/migration-database-url"
    supabase_publishable_key = "https://vaak-test-vault.vault.azure.net/secrets/supabase-publishable-key"
    ghcr_pull_token          = "https://vaak-test-vault.vault.azure.net/secrets/ghcr-pull-token"
  }
}

run "all_workloads_use_private_registry" {
  command = plan

  assert {
    condition     = length(azurerm_key_vault_secret.postgres_admin) == 0 && length(azurerm_postgresql_flexible_server.write_only) == 0
    error_message = "An existing stack must continue to use its existing admin credential unless explicitly migrated."
  }

  assert {
    condition = alltrue([
      for registry in [azurerm_container_app.api.registry, azurerm_container_app_job.migration.registry, azurerm_container_app_job.maintenance.registry] :
      try(one(registry).server == "ghcr.io" && one(registry).password_secret_name == "ghcr-pull-token", false)
    ])
    error_message = "The API and both jobs must authenticate when pulling from GHCR."
  }

  assert {
    condition = alltrue([
      for secrets in [azurerm_container_app.api.secret, azurerm_container_app_job.migration.secret, azurerm_container_app_job.maintenance.secret] :
      one([for secret in secrets : secret.key_vault_secret_id if secret.name == "ghcr-pull-token"]) == var.secret_ids.ghcr_pull_token
    ])
    error_message = "All three registry credentials must reference the Key Vault pull token."
  }
}

run "api_cold_start_probe_timing" {
  command = plan

  assert {
    condition     = azurerm_container_app.api.template[0].min_replicas == 0 && azurerm_container_app.api.template[0].max_replicas == 2
    error_message = "Stacks without an explicit warm replica must still scale to zero."
  }

  assert {
    condition = alltrue([
      for c in azurerm_container_app.api.template[0].container : (
        one(c.startup_probe).interval_seconds <= 2 &&
        one(c.startup_probe).interval_seconds * one(c.startup_probe).failure_count_threshold >= 300 &&
        one(c.readiness_probe).path == "/health/ready" &&
        one(c.readiness_probe).success_count_threshold == 2 &&
        one(c.readiness_probe).interval_seconds <= 2
      )
    ])
    error_message = "Check startup promptly, retain the five-minute startup budget and verify database readiness twice."
  }
}

run "api_keeps_one_replica_when_requested" {
  command = plan

  variables {
    keep_api_warm = true
  }

  assert {
    condition     = azurerm_container_app.api.template[0].min_replicas == 1 && azurerm_container_app.api.template[0].max_replicas == 2
    error_message = "A warm API must keep one replica after idle and retain the existing maximum."
  }
}

run "new_postgres_admin_password_is_write_only" {
  command = plan

  variables {
    postgres_admin_password         = null
    postgres_admin_password_wo      = "test-only-postgres-admin"
    provision_postgres_admin_secret = true
  }

  assert {
    condition = (
      length(azurerm_postgresql_flexible_server.main) == 0 &&
      one(azurerm_postgresql_flexible_server.write_only).administrator_password == null &&
      one(azurerm_postgresql_flexible_server.write_only).administrator_password_wo_version == 1 &&
      one(azurerm_key_vault_secret.postgres_admin).name == "db-password" &&
      one(azurerm_key_vault_secret.postgres_admin).value_wo_version == 1
    )
    error_message = "New PostgreSQL provisioning must save the versioned write-only credential in Key Vault."
  }
}
