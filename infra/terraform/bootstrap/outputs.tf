output "state_resource_group" { value = azurerm_resource_group.state.name }
output "storage_account_name" { value = azurerm_storage_account.state.name }
output "state_container" { value = azurerm_storage_container.state.name }
output "github_identities" {
  value = { for name, identity in azurerm_user_assigned_identity.github : name => {
    client_id = identity.client_id, principal_id = identity.principal_id
  } }
}
