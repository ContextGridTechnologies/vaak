variable "subscription_id" { type = string }
variable "keep_api_warm" {
  type        = bool
  default     = false
  description = "Keep one API replica running between requests. This can incur idle charges."
}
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
variable "database_location" {
  type        = string
  default     = "indiasouthcentral"
  description = "PostgreSQL region. Set to the application region to share its virtual network."
}
variable "virtual_network_cidr" {
  type        = string
  default     = "10.77.0.0/16"
  description = "IPv4 /16 CIDR for the application and co-located database subnets."
  validation {
    condition     = can(cidrnetmask(var.virtual_network_cidr)) && endswith(var.virtual_network_cidr, "/16")
    error_message = "Use an IPv4 /16 CIDR."
  }
}
variable "resource_group_name" {
  type        = string
  default     = null
  description = "Override the workload resource group name while keeping the environment's resource prefix."
}
variable "key_vault_name" { type = string }
variable "postgres_server_name" { type = string }
variable "postgres_zone" {
  type        = string
  default     = null
  description = "PostgreSQL availability zone. Pin the zone after Azure chooses it for an existing server."
}
variable "postgres_admin_password" {
  type        = string
  default     = null
  sensitive   = true
  description = "Compatibility input for existing PostgreSQL servers managed with the legacy password field."
  validation {
    condition = var.provision_postgres_admin_secret ? (
      var.postgres_admin_password == null
    ) : try(length(var.postgres_admin_password) > 0, false)
    error_message = "Supply the legacy admin password only for a server using the legacy password field."
  }
}
variable "postgres_admin_password_wo" {
  type        = string
  default     = null
  sensitive   = true
  ephemeral   = true
  description = "Write-only PostgreSQL admin password for an operator provisioning a new server and its vault secret."
  validation {
    condition = var.provision_postgres_admin_secret ? (
      try(length(var.postgres_admin_password_wo) >= 20, false)
    ) : var.postgres_admin_password_wo == null
    error_message = "Supply a write-only admin password of at least 20 characters only when provisioning a new credential."
  }
}
variable "provision_postgres_admin_secret" {
  type        = bool
  default     = false
  description = "Provision a new PostgreSQL server with a write-only admin password and save it to Key Vault."
}
variable "image" {
  type = string
  validation {
    condition     = can(regex("^ghcr\\.io/[a-z0-9./_-]+@sha256:[a-f0-9]{64}$", var.image))
    error_message = "Use a GHCR image pinned to a sha256 digest."
  }
}
variable "ghcr_username" {
  type        = string
  description = "GitHub account that owns the read-only package token in Key Vault."
  nullable    = false
  validation {
    condition     = length(trimspace(var.ghcr_username)) > 0
    error_message = "Set the GitHub account that owns the GHCR pull token."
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
    ghcr_pull_token          = string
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
