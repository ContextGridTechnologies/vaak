"""Run explicit local credit grants and scheduled, idempotent cleanup/reconciliation."""

import argparse
import asyncio
import json
import uuid

from .infra.bootstrap import bootstrap
from .infra.config import Settings
from .infra.database import Database
from .service.maintenance import MaintenanceService
from .service.transcription import TranscriptionService
from .service.wallet import WalletService


async def execute(args):
    """Execute one maintenance command and return nonzero on ledger mismatch."""
    database = Database(Settings())
    wallet = WalletService(database)
    transcriptions = TranscriptionService(database, wallet)
    maintenance = MaintenanceService(database, transcriptions)
    try:
        if args.command == "bootstrap-db":
            await bootstrap(database)
        if args.command == "grant":
            created = await wallet.grant(args.user_id, args.credit_ms, args.reference, args.reason)
            print(
                json.dumps(
                    {
                        "created": created,
                        "userId": str(args.user_id),
                        "creditMs": args.credit_ms,
                        "reference": args.reference,
                    }
                )
            )
        if args.command in ("expire", "run"):
            print(json.dumps({"expiredReservations": await maintenance.expire()}))
        if args.command in ("reconcile", "run"):
            mismatches = await wallet.reconcile()
            print(json.dumps({"walletMismatches": mismatches}))
            return 1 if mismatches else 0
        return 0
    finally:
        await database.engine.dispose()


def main():
    """Parse CLI arguments; grants require a human audit reference and reason."""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    grant = commands.add_parser(
        "grant", help="Grant pilot/test credits only; not a payment adapter"
    )
    grant.add_argument("--user-id", type=uuid.UUID, required=True)
    grant.add_argument("--credit-ms", type=int, required=True)
    grant.add_argument("--reference", required=True)
    grant.add_argument("--reason", required=True)
    for command in ("expire", "reconcile", "run", "bootstrap-db"):
        commands.add_parser(command)
    raise SystemExit(asyncio.run(execute(parser.parse_args())))


if __name__ == "__main__":
    main()
