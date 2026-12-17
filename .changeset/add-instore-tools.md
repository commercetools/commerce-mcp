---
"@commercetools/commerce-agent": minor
"@commercetools/commerce-mcp": minor
---

Add the InStore tools. They are listed for an admin context when `--instore` or `--instoreTenantId` (`INSTORE=true`, `INSTORE_TENANT_ID`) is set, and `--instoreApiUrl` (`INSTORE_API_URL`) overrides the host. `create_instore_session` signs in to InStore; the session stays in the server process. The `delete` operation is now available for `delete_instore_external_modules` and `delete_instore_payment_processors`. Secrets in InStore results are redacted.
