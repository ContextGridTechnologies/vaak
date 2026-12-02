variable "subscription_id" { type = string }
variable "environment" {
  type    = string
  default = "pilot"
  validation {
    condition     = can(regex("^[a-z][a-z0-9]{1,9}$", var.environment))
    error_message = "Use a short lowercase environment name."
  }
}
variable "location" {
  type    = string
  default = "centralindia"
}
variable "key_vault_name" { type = string }
variable "postgres_server_name" { type = string }
variable "postgres_admin_password" {
  type        = string
  sensitive   = true
  description = "Set with TF_VAR_postgres_admin_password. AzureRM stores this in state; restrict state access."
}
variable "image" {
  type = string
  validation {
    condition     = can(regex("^ghcr\\.io/[a-z0-9./_-]+@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Use a public GHCR image pinned to a sha256 digest."
  }
}
variable "public_base_url" {
  type = string
  validation {
    condition     = can(regex("^https://[^/]+$", var.public_base_url))
    error_message = "Use an HTTPS origin without a trailing slash."
  }
}
variable "supabase_url" { type = string }
variable "secret_ids" {
  description = "Existing Key Vault secret reference URLs in this stack's vault; never secret values. Populate after vault creation."
  type = object({
    database_url             = string
    migration_database_url   = string
    supabase_publishable_key = string
    groq_api_key             = optional(string)
    assemblyai_api_key       = optional(string)
  })
  validation {
    condition     = alltrue([for id in values(var.secret_ids) : can(regex("^https://${var.key_vault_name}\\.vault\\.azure\\.net/secrets/[A-Za-z0-9-]+(/[A-Za-z0-9]+)?$", id)) if id != null])
    error_message = "Secret references must be HTTPS secret URLs in key_vault_name."
  }
  validation {
    condition     = try(split("/", var.secret_ids.database_url)[4] != split("/", var.secret_ids.migration_database_url)[4], false)
    error_message = "API and migration database URLs must use separate Key Vault secrets and database roles."
  }
}
variable "managed_concurrency_limit" {
  type    = number
  default = 2
  validation {
    condition     = var.managed_concurrency_limit >= 1 && var.managed_concurrency_limit <= 20 && floor(var.managed_concurrency_limit) == var.managed_concurrency_limit
    error_message = "The managed concurrency limit must be an integer between 1 and 20."
  }
}
variable "pilot_user_ids" {
  type    = string
  default = ""
}
variable "daily_provider_budget_usd" {
  type    = number
  default = 5
  validation {
    condition     = var.daily_provider_budget_usd > 0 && var.daily_provider_budget_usd <= 25
    error_message = "The pilot daily provider budget must be positive and at most USD 25."
  }
}
variable "plan_principal_id" { type = string }
variable "deploy_principal_id" { type = string }
variable "managed_enabled" {
  type        = bool
  default     = false
  description = "Enable only after an authorized pilot launch; delivery CI cannot change this flag."
}
