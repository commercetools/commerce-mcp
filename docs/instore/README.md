# InStore support in commerce-mcp: plan

commerce-mcp is one of the clients of `@commercetools/tools-core`. This plan
covers what commerce-mcp has to change to expose the InStore tools that
tools-core is adding. The tools-core side is planned separately in the
`mcp-tools` repository, under `docs/instore/` on branch `feat/instore-tools`:

| tools-core document            | What it defines that this plan depends on                                                                                         |
| :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| `docs/instore/README.md`       | The tool list, phases (0 to 4), decisions and open questions (Q1 to Q9)                                                           |
| `docs/instore/architecture.md` | The new `apiKind: 'instore'`, the context fields `metadata.instoreApiUrl` and `metadata.instore.tenantId`, and the `token` header |
| `docs/instore/tools.md`        | Each tool's parameters and behaviour                                                                                              |

The file-by-file changes are in [implementation.md](./implementation.md).

## Summary

- **New context:** `--instoreTenantId` (`INSTORE_TENANT_ID`), plus an optional
  `--instoreApiUrl` (`INSTORE_API_URL`). Without a tenant id, no InStore tool
  is listed.
- **New API kind in the bridge:** `instore`, next to `platform` and
  `checkout`. commerce-mcp builds and caches a third ts-client for the InStore
  host and gives it to the tools-core handlers through `BridgeApiClientFactory`,
  the way it already does for Checkout.
- **Admin only.** InStore resources are hidden for the customer, B2B
  associate and store contexts, using the bridge's existing `overrides`.
- **No new authentication flow in the first phases.** The InStore client
  reuses the server's `client_credentials` or `auth_token` setup. The token
  question (tools-core Q1) decides whether that is enough. Section
  [Auth](#auth-depends-on-tools-core-q1) lists the three outcomes and what
  each one costs here.
- **`delete_instore_*` tools are not exposed at first.** The bridge exposes no
  `delete` operation today ("parity with legacy commerce-mcp"). Adding one is a
  separate decision ([D4](#decisions)).

## What users get

Once every tools-core phase has shipped, commerce-mcp exposes these 17 tools
(the three `delete_*` tools are left out, see D4):

| Phase | Tools                                                                                                                                                                                                                                                                                         |
| :---- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `read_instore_tenant`, `read_instore_locations`, `read_instore_payment_processors`, `read_instore_payment_options`, `read_instore_external_modules`, `read_instore_theme`                                                                                                                     |
| 2     | `update_instore_tenant`, `create_instore_locations`, `update_instore_locations`, `update_instore_workstations`, `create_instore_payment_processors`, `create_instore_payment_options`, `update_instore_payment_options`, `create_instore_external_modules`, `update_instore_external_modules` |
| 3     | `update_instore_theme`, `update_instore_adapters`                                                                                                                                                                                                                                             |

Example (stdio, client credentials):

```bash
npx -y @commercetools/commerce-mcp \
  --tools=read_instore_locations,read_instore_payment_options \
  --authType=client_credentials \
  --clientId=$CLIENT_ID --clientSecret=$CLIENT_SECRET \
  --authUrl=https://auth.europe-west1.gcp.commercetools.com \
  --apiUrl=https://api.europe-west1.gcp.commercetools.com \
  --projectKey=my-project \
  --instoreTenantId=abcd-1234-efgh-5678
```

`--tools=all` and `--tools=read_all` include the InStore tools only when
`--instoreTenantId` is set.

## Phases

Each commerce-mcp phase follows the tools-core release that contains the
matching tools-core phase. Each one is a PR from its own branch off `main`,
with a changeset for `@commercetools/commerce-agent` and
`@commercetools/commerce-mcp`.

| commerce-mcp phase                                 | Needs tools-core           | Delivers                                                                                                                                                                                                         |
| :------------------------------------------------- | :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CM-1: plumbing and reads**                       | Phase 0 + Phase 1 released | Context and CLI flags, `deriveInstoreUrl`, the InStore client, `apiKind: 'instore'`, tenant gating, admin-only overrides, the six read tools, README and `server.json` updates, defense-in-depth field filtering |
| **CM-2: writes**                                   | Phase 2 released           | Nine write tools added to `RESOURCE_DEFS`; the three deletes stay out unless D4 says otherwise                                                                                                                   |
| **CM-3: theme and adapters**                       | Phase 3 released           | `update_instore_theme` and `update_instore_adapters`                                                                                                                                                             |
| **CM-4: InStore-only token** (only if Q1 needs it) | none                       | A separate InStore token setting ([option C](#auth-depends-on-tools-core-q1))                                                                                                                                    |
| **CM-5: Python server** (follow-up)                | Phase 1+ released          | The same tools in the Python fastMCP server, once `feat/python` is on `main` (`python/` is git-ignored on `main` today)                                                                                          |

CM-1 cannot land before tools-core Phase 0 ships. The `Configuration.metadata`
fields and the `'instore'` api kind are tools-core types, and the handlers it
registers come with Phase 1.

## Auth (depends on tools-core Q1)

Facts from the code today:

- commerce-mcp creates its own ts-client per API host, with
  `withClientCredentialsFlow` or `withExistingTokenFlow`
  (`typescript/src/shared/api.ts`). `BridgeApiClientFactory` hands that client
  to the tools-core handlers and ignores the `authToken` they pass.
- The `authToken` commerce-mcp puts in the tools-core execution context is
  `authConfig.accessToken ?? ''`. With `client_credentials` it is `''`.
- tools-core will send the context's `authToken` as a `token` header when it is
  not empty, and the client's middleware sends `Authorization: Bearer`.
- In remote (Streamable HTTP) mode, each request's `Authorization: Bearer`
  becomes an `auth_token` config (`typescript/src/modelcontextprotocol/streamable.ts`).

The InStore API today is called with an InStore Center admin token in a
`token` header (the `commercetools-instore` skill). Three outcomes, and what
each one means here:

| Outcome of Q1                                                                         | What commerce-mcp does                                                                                                                                                                                                                                                                                                                                                                                  |
| :------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **A.** The InStore API accepts a commercetools OAuth token as `Authorization: Bearer` | Nothing beyond CM-1. Both auth types work as they are.                                                                                                                                                                                                                                                                                                                                                  |
| **B.** It accepts a commercetools OAuth token, but only in the `token` header         | `auth_token` and remote mode already work, because the context `authToken` is the access token. For `client_credentials`, commerce-mcp passes the client-credentials access token as the `authToken` of InStore executions. Build it once from the existing `getToken()` and cache it until shortly before expiry. Small, in CM-1.                                                                      |
| **C.** It accepts only an InStore Center admin token                                  | Option C, a separate phase (CM-4): an `--instoreAccessToken` / `INSTORE_ACCESS_TOKEN` setting. Its value is used only for the InStore client (existing-token flow) and as the `authToken` of InStore executions. No login, refresh or tenant switch in commerce-mcp: the user obtains the token elsewhere. Remote mode would need a second request header for it; design that only if someone needs it. |

CM-1 is built for A and includes B, because B is cheap and harmless when A
holds. C is not started until Q1 is answered.

## Decisions

| #   | Decision                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                                                                                |
| :-- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | The tenant is configured once per server (`--instoreTenantId`) and never taken from a tool parameter                                                                                                          | Mirrors tools-core D1 (tenant from context only). `customerId`, `storeKey` and `businessUnitKey` work the same way                                                                                                                                                                                                                 |
| D2  | InStore resources have `overrides: { associate: [], customer: [], store: [] }`                                                                                                                                | tools-core refuses these contexts anyway; hiding the tools keeps them out of `tools/list`                                                                                                                                                                                                                                          |
| D3  | Without `instoreTenantId`, no InStore tool is listed, and naming one in `--tools` fails at startup with a clear message                                                                                       | Otherwise every InStore call would fail at run time with "tenant is required"                                                                                                                                                                                                                                                      |
| D4  | `delete_instore_payment_processors`, `delete_instore_payment_options` and `delete_instore_external_modules` are not exposed at first                                                                          | The bridge exposes no `delete` operation today, and the scope mapping has no `delete` permission. Adding one touches the `Op` and `Permission` types, `resolveMethod`, `scopesToActions` and the README. That is a product decision, listed in [implementation.md section 9](./implementation.md#9-optional-a-delete-operation-d4) |
| D5  | The InStore host defaults to `deriveInstoreUrl(apiUrl)`, which turns `https://api.{region}.commercetools.com` into `https://api.instore.{region}.commercetools.com`. `--instoreApiUrl` overrides it           | Same pattern as `deriveCheckoutUrl`. InStore runs in fewer regions (`us-central1.gcp`, `europe-west1.gcp`, `eu-central-1.aws`, `australia-southeast1.gcp`); outside those the override is needed                                                                                                                                   |
| D6  | With `client_credentials`, InStore tools need an admin scope (`manage_project`)                                                                                                                               | `scopesToActions` maps OAuth scopes to resources by name. No `*_instore_*` scope exists, so only the admin-scope branch lets them through. That matches admin-only. Document it rather than invent scopes                                                                                                                          |
| D7  | When InStore tools are enabled, the server adds field-filtering rules that redact `clientSecret`, `client_secret`, `sync_api_key`, `callback_api_key`, `webhook_verification_key` and `apiKey` in tool output | Defense in depth. tools-core already returns allowlisted projections; this catches a field the allowlist misses, using the existing `@commercetools/processors` field filtering                                                                                                                                                    |
| D8  | nsKeys are singular, with an `instore-` prefix (`instore-location`, `instore-payment-option`, …)                                                                                                              | Matches most bridge nsKeys (`cart`, `channel`, `store`) and keeps InStore resources grouped in `list_available_tools`                                                                                                                                                                                                              |

## Open questions (commerce-mcp only)

| #   | Question                                                                                                                       | Default                                                                                                    |
| :-- | :----------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| C1  | Should `--tools=all` include InStore writes when a tenant is set, or require naming them?                                      | Include them, like every other resource. The tenant flag is the opt-in                                     |
| C2  | Remote mode: one server can serve many callers. Should the tenant come from a request header instead of server config?         | No. One tenant per server, like `storeKey` today. Revisit with C in [Auth](#auth-depends-on-tools-core-q1) |
| C3  | Should the InStore regions be checked at startup, warning when `deriveInstoreUrl` produces a host in a region without InStore? | Yes, as a warning, not an error. `--instoreApiUrl` covers non-standard hosts                               |

## Out of scope here

- Anything tools-core marks out of scope: sign-in, the IdP config,
  processors that need API keys, whole-tenant settings, theme reset.
- An InStore login flow in commerce-mcp, under every outcome of Q1.
- The Python server (CM-5) until `feat/python` is merged.
