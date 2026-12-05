variable "subscription_id" { type = string }
variable "location" {
  type    = string
  default = "centralindia"
}
variable "storage_account_name" { type = string }
variable "state_resource_group_name" {
  type        = string
  description = "Resource group for the Terraform state storage account and GitHub identities."
}
variable "github_repository" {
  type    = string
  default = "ContextGridTechnologies/vaak"
}
