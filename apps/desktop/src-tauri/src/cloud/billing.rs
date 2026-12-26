use super::{access, base, client, decode_authenticated, error, get, network, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum BillingAction {
    Offer,
    Checkout {
        pack_id: String,
        country: String,
        key: String,
    },
    Resume {
        order_id: String,
    },
    Order {
        order_id: String,
    },
}

fn billing_error() -> crate::providers::errors::ProviderError {
    error(
        "billing_unavailable",
        "Could not verify the payment details.",
    )
}

fn order_uuid(id: &str) -> Result<Uuid> {
    Uuid::parse_str(id).map_err(|_| billing_error())
}

// Only the native layer handles checkout URLs. Never forward provider links to the renderer.
fn checkout_url(raw: &str, debug: bool) -> Result<&str> {
    let prefix = if debug {
        "https://test.checkout.dodopayments.com/session/cks_"
    } else {
        "https://checkout.dodopayments.com/session/cks_"
    };
    let suffix = raw.strip_prefix(prefix).ok_or_else(billing_error)?;
    if suffix.is_empty()
        || suffix.len() > 128
        || !suffix
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
    {
        return Err(billing_error());
    }
    Ok(raw)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Pack {
    pack_id: String,
    amount_minor: u64,
    currency: String,
    credit_ms: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    #[serde(default)]
    packs: Vec<Pack>,
    eligible: bool,
    countries: Vec<String>,
    pack_id: String,
    amount_minor: u64,
    currency: String,
    credit_ms: u64,
    pending_order_id: Option<String>,
}

fn valid_country(code: &str) -> bool {
    code.len() == 2 && code.bytes().all(|byte| byte.is_ascii_uppercase()) && code != "IN"
}

fn public_offer(body: Value) -> Result<Value> {
    let mut offer: Offer = serde_json::from_value(body).map_err(|_| billing_error())?;
    if let Some(id) = &offer.pending_order_id {
        order_uuid(id)?;
    }
    if offer.pack_id != "usd_5_500m"
        || offer.currency != "USD"
        || offer.amount_minor != 500
        || offer.credit_ms != 30_000_000
    {
        return Err(billing_error());
    }
    let mut seen = std::collections::HashSet::new();
    for pack in &offer.packs {
        if pack.currency != "USD"
            || !seen.insert(&pack.pack_id)
            || !matches!(
                (pack.pack_id.as_str(), pack.amount_minor, pack.credit_ms),
                ("usd_5_500m", 500, 30_000_000)
                    | ("usd_10_1100", 1000, 66_000_000)
                    | ("usd_20_2500", 2000, 150_000_000)
            )
        {
            return Err(billing_error());
        }
    }
    offer.countries.retain(|code| valid_country(code));
    serde_json::to_value(offer).map_err(|_| billing_error())
}

fn public_order(body: &Value) -> Result<Value> {
    let id = order_uuid(body["orderId"].as_str().ok_or_else(billing_error)?)?;
    let status = body["status"].as_str().ok_or_else(billing_error)?;
    if !matches!(
        status,
        "pending" | "credited" | "review" | "failed" | "refunded"
    ) {
        return Err(billing_error());
    }
    Ok(json!({"orderId":id.to_string(),"status":status}))
}

pub async fn execute(app: tauri::AppHandle, action: BillingAction) -> Result<Value> {
    execute_inner(app, action).await.map_err(|err| {
        if matches!(
            err.code.as_str(),
            "invalid_session" | "cloud_sign_in_required"
        ) {
            error("invalid_session", "Sign in again to check your balance.")
        } else {
            billing_error()
        }
    })
}

async fn execute_inner(app: tauri::AppHandle, action: BillingAction) -> Result<Value> {
    // No production billing commands until the live checkout is enabled.
    if !cfg!(debug_assertions) || super::capabilities().await?["paymentsEnabled"] != true {
        return Err(billing_error());
    }
    match action {
        BillingAction::Offer => public_offer(get("/v1/billing/offer").await?),
        BillingAction::Order { order_id } => {
            let id = order_uuid(&order_id)?;
            let result = public_order(&get(&format!("/v1/billing/orders/{id}")).await?)?;
            if result["orderId"] != id.to_string() {
                return Err(billing_error());
            }
            Ok(result)
        }
        BillingAction::Checkout {
            pack_id,
            country,
            key,
        } => {
            if !valid_country(&country) {
                return Err(billing_error());
            }
            let key = order_uuid(&key)?;
            let request = client()?
                .post(format!("{}/v1/billing/checkouts", base()?))
                .header("Idempotency-Key", key.to_string())
                .json(&json!({"packId":pack_id,"country":country}));
            open_checkout(app, request, None).await
        }
        BillingAction::Resume { order_id } => {
            let id = order_uuid(&order_id)?;
            let request = client()?.post(format!("{}/v1/billing/orders/{id}/resume", base()?));
            open_checkout(app, request, Some(id)).await
        }
    }
}

async fn open_checkout(
    app: tauri::AppHandle,
    request: reqwest::RequestBuilder,
    expected: Option<Uuid>,
) -> Result<Value> {
    let token = access().await?;
    let response = request
        .bearer_auth(&token)
        .timeout(std::time::Duration::from_secs(25))
        .send()
        .await
        .map_err(network)?;
    let body = decode_authenticated(response, &token).await?;
    let mut result = public_order(&body)?;
    if expected.is_some_and(|id| result["orderId"] != id.to_string()) {
        return Err(billing_error());
    }
    if result["status"] == "pending" {
        let opened = body["checkoutUrl"]
            .as_str()
            .and_then(|s| checkout_url(s, cfg!(debug_assertions)).ok())
            .is_some_and(|url| app.opener().open_url(url, None::<&str>).is_ok());
        result["opened"] = json!(opened);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    #[test]
    fn validates_offered_packs() {
        let mut offer = json!({"eligible":true,"countries":["US"],"packId":"usd_5_500m","amountMinor":500,"creditMs":30000000,"currency":"USD"});
        assert!(public_offer(offer.clone()).is_ok());
        let pack = json!({"packId":"usd_20_2500","amountMinor":2000,"creditMs":150000000,"currency":"USD"});
        offer["packs"] = json!([pack]);
        assert!(public_offer(offer.clone()).is_ok());
        offer["packs"][0]["amountMinor"] = json!(500);
        assert!(public_offer(offer.clone()).is_err());
        offer["packs"] = json!([pack, pack]);
        assert!(public_offer(offer).is_err());
    }

    use super::*;

    #[test]
    fn checkout_accepts_only_exact_provider_origins() {
        assert!(checkout_url(
            "https://checkout.dodopayments.com/session/cks_example",
            false
        )
        .is_ok());
        let test_url = "https://test.checkout.dodopayments.com/session/cks_example";
        assert!(checkout_url(test_url, true).is_ok());
        assert!(checkout_url(test_url, false).is_err());
        for url in [
            "http://checkout.dodopayments.com/session/cks_example",
            "https://checkout.dodopayments.com.fake.invalid/pay",
            "https://user@checkout.dodopayments.com/session/cks_example",
            "https://checkout.dodopayments.com@fake.invalid/pay",
            "https://checkout.dodopayments.com:8888/session/cks_example",
            "https://checkout.dodopayments.com/session/cks_example#token",
            "https://test.checkout.dodopayments.com/session/cks_example?next=evil",
            "https://test.checkout.dodopayments.com/session/cks_../secret",
            "file:///checkout",
        ] {
            assert!(checkout_url(url, true).is_err());
            assert!(checkout_url(url, false).is_err());
        }
    }

    #[test]
    fn renderer_receives_only_order_id_and_status() {
        let id = Uuid::new_v4().to_string();
        let body =
            json!({"orderId":id,"status":"pending","checkoutUrl":"private","customer":"private"});
        assert_eq!(
            public_order(&body).unwrap(),
            json!({"orderId":id,"status":"pending"})
        );
        assert!(order_uuid("../wallet").is_err());
        assert!(!valid_country("IN"));
        assert!(serde_json::from_value::<BillingAction>(
            json!({"type":"checkout","packId":"p","country":"US","key":id})
        )
        .is_ok());
    }
}
