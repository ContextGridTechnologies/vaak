// The current wallet API expresses credit amounts in ms. Charges come from the
// ledger, so never recalculate them from the duration of a recording.
const unitsPerCredit = 60_000;
const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 });

export function creditAmount(walletUnits: number) {
  return numberFormat.format(walletUnits / unitsPerCredit);
}

export function creditLabel(walletUnits: number) {
  return `${creditAmount(walletUnits)} ${walletUnits === unitsPerCredit ? "credit" : "credits"}`;
}
