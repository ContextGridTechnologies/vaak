resource "azurerm_key_vault_secret" "postgres_admin" {
  count            = var.provision_postgres_admin_secret ? 1 : 0
  name             = "db-password"
  key_vault_id     = azurerm_key_vault.main.id
  value_wo         = var.postgres_admin_password_wo
  value_wo_version = 1

  lifecycle { prevent_destroy = true }
}

resource "azurerm_postgresql_flexible_server" "main" {
  count                         = var.provision_postgres_admin_secret ? 0 : 1
  name                          = var.postgres_server_name
  resource_group_name           = azurerm_resource_group.main.name
  location                      = var.database_location
  version                       = "16"
  sku_name                      = "B_Standard_B1ms"
  zone                          = var.postgres_zone
  storage_mb                    = 32768
  backup_retention_days         = 7
  geo_redundant_backup_enabled  = false
  public_network_access_enabled = false
  delegated_subnet_id           = local.separate_database_network ? azurerm_subnet.hyderabad_database[0].id : azurerm_subnet.database.id
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  administrator_login           = "vaakadmin"
  administrator_password        = var.postgres_admin_password
  tags                          = local.tags
  depends_on                    = [azurerm_private_dns_zone_virtual_network_link.database, azurerm_private_dns_zone_virtual_network_link.hyderabad_database]
  lifecycle { prevent_destroy = true }
}

moved {
  from = azurerm_postgresql_flexible_server.main
  to   = azurerm_postgresql_flexible_server.main[0]
}

# AzureRM plans an update on legacy servers when write-only arguments are declared, even when null.
resource "azurerm_postgresql_flexible_server" "write_only" {
  count                             = var.provision_postgres_admin_secret ? 1 : 0
  name                              = var.postgres_server_name
  resource_group_name               = azurerm_resource_group.main.name
  location                          = var.database_location
  version                           = "16"
  sku_name                          = "B_Standard_B1ms"
  zone                              = var.postgres_zone
  storage_mb                        = 32768
  backup_retention_days             = 7
  geo_redundant_backup_enabled      = false
  public_network_access_enabled     = false
  delegated_subnet_id               = local.separate_database_network ? azurerm_subnet.hyderabad_database[0].id : azurerm_subnet.database.id
  private_dns_zone_id               = azurerm_private_dns_zone.database.id
  administrator_login               = "vaakadmin"
  administrator_password_wo         = var.postgres_admin_password_wo
  administrator_password_wo_version = 1
  tags                              = local.tags
  depends_on = [
    azurerm_key_vault_secret.postgres_admin,
    azurerm_private_dns_zone_virtual_network_link.database,
    azurerm_private_dns_zone_virtual_network_link.hyderabad_database,
  ]
  lifecycle { prevent_destroy = true }
}

resource "azurerm_postgresql_flexible_server_database" "main" {
  name      = "vaak"
  server_id = one(concat(azurerm_postgresql_flexible_server.main[*].id, azurerm_postgresql_flexible_server.write_only[*].id))
  charset   = "UTF8"
  collation = "en_US.utf8"
  lifecycle { prevent_destroy = true }
}
