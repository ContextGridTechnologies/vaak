provider "azurerm" {
  features {}
  subscription_id                 = var.subscription_id
  resource_provider_registrations = "none"
}

data "azurerm_client_config" "current" {}

locals {
  prefix = "vaak-${var.environment}"
  tags   = { application = "vaak", environment = var.environment }
}

resource "azurerm_resource_group" "main" {
  name     = coalesce(var.resource_group_name, "${local.prefix}-rg")
  location = var.location
  tags     = local.tags
}
