output "resource_group_name" { value = azurerm_resource_group.main.name }
output "api_name" { value = azurerm_container_app.api.name }
output "api_url" { value = "https://${azurerm_container_app.api.ingress[0].fqdn}" }
output "migration_job_name" { value = azurerm_container_app_job.migration.name }
output "maintenance_job_name" { value = azurerm_container_app_job.maintenance.name }
output "postgres_fqdn" {
  value = one(concat(azurerm_postgresql_flexible_server.main[*].fqdn, azurerm_postgresql_flexible_server.write_only[*].fqdn))
}
output "key_vault_uri" { value = azurerm_key_vault.main.vault_uri }
