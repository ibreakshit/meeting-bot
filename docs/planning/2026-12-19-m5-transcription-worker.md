# Move transcription to m5

The scheduler will serve a dedicated worker listener through Tailscale on uvm. It will use the existing Redis queue, lease and manifest. A separate revocable bearer key will be checked against its stored SHA-256 digest. The m5 service will renew leases while it runs the existing pipeline with both inference endpoints on loopback. Its RustFS identity will read recording objects and write immutable transcript revisions. Recovery reads of previously published originals will go through the scheduler for the current lease.

## Cutover

1. Archive the live scheduler Compose file list and uvm transcription unit, drop-ins and adapter. Check listening sockets, established connections and service configuration for consumers of uvm ports 8090 and 8091. Verify the m5 models and local endpoints.
2. Deploy the scheduler source and private listener using a Compose override. Provision the worker key and RustFS identity in private files. Prepare one m5 user unit with restart enabled, a pinned release and correction disabled.
3. Confirm the Redis lease set has no active entry, stop the old worker and recheck the lease set before starting m5. Verify a copied recording under a fresh test identity, including History progress, the transcript and speaker names. Verify the next real meeting and capture title-masked screenshots. Disable the old service after verification and record the deployed versions and commands.
4. Keep the status, retry and relabel CLI on uvm with its operator credentials and local Python for relabel rendering. Paragraph formatting can reach Gemma directly over the existing m5 tailnet endpoint.

## Rollback

Stop m5, allow its lease to expire if needed, restore the previous Compose override list and start the archived uvm service. Restore the bridge only if the archived unit required it. Use the same Redis queue and preserve published revisions. Disable the worker listener and revoke its dedicated credentials after rollback verification.
