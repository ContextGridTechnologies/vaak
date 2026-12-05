locals {
  separate_database_network = var.database_location != var.location
}

resource "azurerm_virtual_network" "main" {
  name                = "${local.prefix}-vnet"
  resource_group_name = azurerm_resource_group.main.name
  location            = azurerm_resource_group.main.location
  address_space       = [var.virtual_network_cidr]
  tags                = local.tags
}

resource "azurerm_subnet" "apps" {
  name                 = "container-apps"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [cidrsubnet(var.virtual_network_cidr, 8, 0)]
  delegation {
    name = "container-apps"
    service_delegation {
      name    = "Microsoft.App/environments"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_subnet" "database" {
  name                 = "postgresql"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.main.name
  address_prefixes     = [cidrsubnet(var.virtual_network_cidr, 12, 16)]
  service_endpoints    = ["Microsoft.Storage"]
  delegation {
    name = "postgresql"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_private_dns_zone" "database" {
  name                = "${local.prefix}.postgres.database.azure.com"
  resource_group_name = azurerm_resource_group.main.name
  tags                = local.tags
}

resource "azurerm_private_dns_zone_virtual_network_link" "database" {
  name                  = "${local.prefix}-database"
  resource_group_name   = azurerm_resource_group.main.name
  private_dns_zone_name = azurerm_private_dns_zone.database.name
  virtual_network_id    = azurerm_virtual_network.main.id
}

resource "azurerm_virtual_network" "database" {
  count               = local.separate_database_network ? 1 : 0
  name                = "vaak-hyderabad-db-vnet"
  resource_group_name = azurerm_resource_group.main.name
  location            = var.database_location
  address_space       = ["10.78.0.0/24"]
  tags                = local.tags
}

resource "azurerm_subnet" "hyderabad_database" {
  count                = local.separate_database_network ? 1 : 0
  name                 = "postgresql"
  resource_group_name  = azurerm_resource_group.main.name
  virtual_network_name = azurerm_virtual_network.database[0].name
  address_prefixes     = ["10.78.0.0/28"]
  service_endpoints    = ["Microsoft.Storage"]
  delegation {
    name = "postgresql"
    service_delegation {
      name    = "Microsoft.DBforPostgreSQL/flexibleServers"
      actions = ["Microsoft.Network/virtualNetworks/subnets/join/action"]
    }
  }
}

resource "azurerm_private_dns_zone_virtual_network_link" "hyderabad_database" {
  count                 = local.separate_database_network ? 1 : 0
  name                  = "vaak-hyderabad-db"
  resource_group_name   = azurerm_resource_group.main.name
  private_dns_zone_name = azurerm_private_dns_zone.database.name
  virtual_network_id    = azurerm_virtual_network.database[0].id
}

resource "azurerm_virtual_network_peering" "database_to_apps" {
  count                     = local.separate_database_network ? 1 : 0
  name                      = "to-pune"
  resource_group_name       = azurerm_resource_group.main.name
  virtual_network_name      = azurerm_virtual_network.database[0].name
  remote_virtual_network_id = azurerm_virtual_network.main.id
}

resource "azurerm_virtual_network_peering" "apps_to_database" {
  count                     = local.separate_database_network ? 1 : 0
  name                      = "to-hyderabad-db"
  resource_group_name       = azurerm_resource_group.main.name
  virtual_network_name      = azurerm_virtual_network.main.name
  remote_virtual_network_id = azurerm_virtual_network.database[0].id
  depends_on                = [azurerm_virtual_network_peering.database_to_apps]
}

moved {
  from = azurerm_virtual_network.database
  to   = azurerm_virtual_network.database[0]
}

moved {
  from = azurerm_subnet.hyderabad_database
  to   = azurerm_subnet.hyderabad_database[0]
}

moved {
  from = azurerm_private_dns_zone_virtual_network_link.hyderabad_database
  to   = azurerm_private_dns_zone_virtual_network_link.hyderabad_database[0]
}

moved {
  from = azurerm_virtual_network_peering.database_to_apps
  to   = azurerm_virtual_network_peering.database_to_apps[0]
}

moved {
  from = azurerm_virtual_network_peering.apps_to_database
  to   = azurerm_virtual_network_peering.apps_to_database[0]
}
