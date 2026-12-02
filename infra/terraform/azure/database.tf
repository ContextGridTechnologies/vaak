resource "azurerm_postgresql_flexible_server" "main" {
  name                          = var.postgres_server_name
  resource_group_name           = azurerm_resource_group.main.name
  location                      = azurerm_resource_group.main.location
  version                       = "16"
  sku_name                      = "B_Standard_B1ms"
  storage_mb                    = 32768
  backup_retention_days         = 7
  geo_redundant_backup_enabled  = false
  public_network_access_enabled = false
  delegated_subnet_id           = azurerm_subnet.database.id
  private_dns_zone_id           = azurerm_private_dns_zone.database.id
  administrator_login           = "vaakadmin"
  administrator_password        = var.postgres_admin_password
  tags                          = local.tags
  depends_on                    = [azurerm_private_dns_zone_virtual_network_link.database]
  lifecycle { prevent_destroy = true }
}

resource "azurerm_postgresql_flexible_server_database" "main" {
  name      = "vaak"
  server_id = azurerm_postgresql_flexible_server.main.id
  charset   = "UTF8"
  collation = "en_US.utf8"
  lifecycle { prevent_destroy = true }
}
