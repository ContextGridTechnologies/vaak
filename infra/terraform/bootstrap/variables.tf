variable "subscription_id" { type = string }
variable "location" {
  type    = string
  default = "centralindia"
}
variable "storage_account_name" { type = string }
variable "github_repository" {
  type    = string
  default = "ContextGridTechnologies/vaak"
}
