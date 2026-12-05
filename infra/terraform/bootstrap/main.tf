# Bootstrap state starts local; migrate it to its own Blob key after creating storage.
resource "azurerm_resource_group" "state" {
  name     = var.state_resource_group_name
  location = var.location
}
resource "azurerm_storage_account" "state" {
  name                            = var.storage_account_name
  resource_group_name             = azurerm_resource_group.state.name
  location                        = azurerm_resource_group.state.location
  account_tier                    = "Standard"
  account_replication_type        = "LRS"
  min_tls_version                 = "TLS1_2"
  shared_access_key_enabled       = false
  default_to_oauth_authentication = true
  allow_nested_items_to_be_public = false
  blob_properties {
    versioning_enabled = true
    delete_retention_policy { days = 30 }
    container_delete_retention_policy { days = 30 }
  }
  lifecycle { prevent_destroy = true }
}
resource "azurerm_storage_container" "state" {
  name                  = "tfstate"
  storage_account_id    = azurerm_storage_account.state.id
  container_access_type = "private"
  lifecycle { prevent_destroy = true }
}
# Deploy cannot read Terraform state, which contains the PostgreSQL admin password.
resource "azurerm_user_assigned_identity" "github" {
  for_each            = toset(["plan", "deploy"])
  name                = "vaak-github-${each.key}"
  resource_group_name = azurerm_resource_group.state.name
  location            = azurerm_resource_group.state.location
}
resource "azurerm_federated_identity_credential" "github" {
  for_each            = azurerm_user_assigned_identity.github
  name                = "github-${each.key}"
  resource_group_name = azurerm_resource_group.state.name
  parent_id           = each.value.id
  audience            = ["api://AzureADTokenExchange"]
  issuer              = "https://token.actions.githubusercontent.com"
  subject             = "repo:${var.github_repository}:environment:${each.key == "plan" ? "vaak-infra-plan" : "prod"}"
}
resource "azurerm_role_assignment" "plan_state" {
  scope                = azurerm_storage_container.state.id
  role_definition_name = "Storage Blob Data Contributor"
  principal_id         = azurerm_user_assigned_identity.github["plan"].principal_id
}
