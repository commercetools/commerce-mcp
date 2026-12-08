# InStore support in commerce-mcp: implementation

File-by-file changes for [the plan](./README.md). Paths are relative to the
repository root. Phase tags (CM-1, CM-2, …) say when each change lands.

## 1. Dependency (every phase)

Bump `@commercetools/tools-core` in both places it is declared, to the
release that ships the tools-core phase in question:

- `package.json` (root): `"@commercetools/tools-core": "^0.7.1"`
- `typescript/package.json`: `"@commercetools/tools-core": "^0.7.1"`

Then `pnpm install` and commit `pnpm-lock.yaml`.

## 2. Context type (CM-1)

`typescript/src/types/configuration.ts`, in `Context`:

```ts
/** InStore Tenant ID (xxxx-xxxx-xxxx-xxxx). Enables the InStore tools. */
instoreTenantId?: string;
/** InStore API host. Defaults to deriveInstoreUrl(apiUrl). */
instoreApiUrl?: string;
```

Optionally add the InStore nsKeys to `AvailableNamespaces` in
`typescript/src/types/tools.ts`. Several existing nsKeys (`channel`, `quote`,
`states`) are not in the enum and are cast, so this is for readability only.

## 3. Bridge (`typescript/src/shared/bridge.ts`)

### 3.1 API kind (CM-1)

```ts
type ApiKind = "platform" | "checkout" | "instore";
```

`BridgeApiClientFactory` needs no change beyond the type: it already passes
`options.apiKind` to its resolver.

### 3.2 Resource definitions (CM-1, CM-2, CM-3)

Add a flag to `ResourceDef`, and a shared override constant:

```ts
interface ResourceDef {
  // ...existing fields
  /** Listed only when context.instoreTenantId is set. */
  requiresInstoreTenant?: boolean;
}

/** InStore tools configure a tenant: admin context only. */
const ADMIN_ONLY: Partial<Record<Branch, Op[]>> = {
  associate: [],
  customer: [],
  store: [],
};

const INSTORE = {
  apiKind: "instore" as const,
  overrides: ADMIN_ONLY,
  requiresInstoreTenant: true,
};
```

New entries in `RESOURCE_DEFS`. `baseOps` grows with each phase; never list
an operation the handler does not implement in the installed tools-core
version.

| nsKey                       | coreNamespace                | Handler                           | baseOps after CM-1 | after CM-2                 | after CM-3       |
| :-------------------------- | :--------------------------- | :-------------------------------- | :----------------- | :------------------------- | :--------------- |
| `instore-tenant`            | `instore-tenant`             | `InstoreTenantHandler`            | `read`             | `read`, `update`           | same             |
| `instore-location`          | `instore-locations`          | `InstoreLocationsHandler`         | `read`             | `read`, `create`, `update` | same             |
| `instore-workstation`       | `instore-workstations`       | `InstoreWorkstationsHandler`      | —                  | `update`                   | same             |
| `instore-payment-processor` | `instore-payment-processors` | `InstorePaymentProcessorsHandler` | `read`             | `read`, `create`           | same             |
| `instore-payment-option`    | `instore-payment-options`    | `InstorePaymentOptionsHandler`    | `read`             | `read`, `create`, `update` | same             |
| `instore-external-module`   | `instore-external-modules`   | `InstoreExternalModulesHandler`   | `read`             | `read`, `create`, `update` | same             |
| `instore-theme`             | `instore-theme`              | `InstoreThemeHandler`             | `read`             | `read`                     | `read`, `update` |
| `instore-adapter`           | `instore-adapters`           | `InstoreAdaptersHandler`          | —                  | —                          | `update`         |

Each entry spreads `...INSTORE`, for example:

```ts
{
  nsKey: 'instore-location',
  coreNamespace: 'instore-locations',
  Handler: InstoreLocationsHandler,
  baseOps: ['read'],
  ...INSTORE,
},
```

`opsForBranch` already treats an override of `[]` as "no operations", and
`buildResourceTools` drops a resource with no operations. No change there for
D2.

### 3.3 Tenant gating (CM-1, D3)

In `buildResourceTools`:

```ts
for (const def of RESOURCE_DEFS) {
  if (def.requiresInstoreTenant && !context?.instoreTenantId) continue;
  // ...unchanged
}
```

Leave `listAllToolMethods` and `resolveMethod` unfiltered. The CLI uses them to
validate `--tools`, and a name has to be valid before the tenant check can
explain what is missing (section 5).

### 3.4 Core configuration (CM-1)

```ts
/** https://api.{region}.commercetools.com → https://api.instore.{region}.commercetools.com */
export function deriveInstoreUrl(apiUrl?: string): string | undefined {
  if (!apiUrl) return undefined;
  return apiUrl.replace("//api.", "//api.instore.");
}
```

In `buildCoreConfiguration`, add to `metadata`:

```ts
...(context?.instoreTenantId && {
  instore: {tenantId: context.instoreTenantId},
  instoreApiUrl: context.instoreApiUrl ?? deriveInstoreUrl(apiUrl),
}),
```

`mergeContextIntoParams` does not change: the tenant reaches tools-core
through configuration, never through parameters (D1).

## 4. API client (`typescript/src/shared/api.ts`, CM-1)

### 4.1 The InStore client

Add an `instoreClient` next to `checkoutClient`, and a branch in
`getBridgeClient`:

```ts
private instoreClient: Client | undefined;

private getBridgeClient(apiKind: 'platform' | 'checkout' | 'instore'): Client {
  if (apiKind === 'instore') {
    if (!this.instoreClient) {
      const instoreUrl =
        this.context?.instoreApiUrl ??
        deriveInstoreUrl((this.authConfig as {apiUrl?: string}).apiUrl);
      this.instoreClient = this.createClient(
        instoreUrl ? {apiUrl: instoreUrl} : undefined
      );
    }
    return this.instoreClient;
  }
  // ...existing checkout and platform branches
}
```

`createClient` keeps the same middleware and auth flow, so the InStore client
authenticates exactly like the Platform one (outcome A).

### 4.2 The `token` header for client credentials (outcome B)

In `run`, when the resolved definition has `apiKind === 'instore'` and the
auth type is `client_credentials`, pass a real access token as the
execution's `authToken` instead of `''`:

- Add `private async getInstoreAuthToken(): Promise<string>`. It returns
  `accessToken` for `auth_token`. For `client_credentials`, it returns a cached
  token, renewed when it is within 60 seconds of expiry. The existing
  `getToken()` returns only `access_token`; have it also return `expires_in`
  from the same `TokenInfo` response so the cache knows when to renew.
- Do this only for InStore definitions. Platform and Checkout calls keep
  passing `''`, so their behaviour does not change.
- Never log the token, and never add it to errors. The logger middleware logs
  only the correlation id today; keep it that way.

### 4.3 Option C (CM-4, only if Q1 needs it)

- `typescript/src/types/auth.ts`: add `instoreAccessToken?: string` to
  `BaseAuthConfig`.
- The InStore client uses `withExistingTokenFlow('Bearer ' + instoreAccessToken)`
  instead of the server's flow, and InStore executions pass it as `authToken`.
- No login, refresh or tenant switch.

## 5. CLI (`modelcontextprotocol/src/index.ts`, CM-1)

| Change              | Detail                                                                                                                                                                                                |
| :------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Options`           | Add `instoreTenantId?: string`, `instoreApiUrl?: string` (and `instoreAccessToken` in CM-4, in `EnvVars`)                                                                                             |
| `PUBLIC_ARGS`       | Add `instoreTenantId`, `instoreApiUrl`                                                                                                                                                                |
| `parseArgs`         | `--instoreTenantId=…` and `INSTORE_TENANT_ID`; `--instoreApiUrl=…` and `INSTORE_API_URL`                                                                                                              |
| Validation          | `instoreTenantId` must match `/^[0-9a-z]{4}(-[0-9a-z]{4}){3}$/i`. If `--tools` names an `*_instore_*` tool and no tenant id is set, throw: "InStore tools need --instoreTenantId (INSTORE_TENANT_ID)" |
| Context             | Pass both values into `configuration.context` where `storeKey` and `businessUnitKey` are passed today                                                                                                 |
| Region warning (C3) | If the derived InStore host is not in one of the four InStore regions and no `--instoreApiUrl` is given, print a yellow warning                                                                       |

## 6. Field filtering (CM-1, D7)

When `instoreTenantId` is set, add these rules to the `properties` list of
the context's `FieldFilteringManagerConfig` (`@commercetools/processors`).
Keep any rules the user passed with `--fieldFiltering`:

```ts
const INSTORE_SECRET_PROPERTIES = [
  "clientSecret",
  "client_secret",
  "sync_api_key",
  "callback_api_key",
  "webhook_verification_key",
  "apiKey",
].map((value) => ({ value, caseSensitive: true, type: "redact" as const }));
```

`typescript/src/modelcontextprotocol/agent.ts` applies field filtering to tool
output only when `context.fieldFiltering` is set. So setting the config when
InStore is enabled is enough. If the user passed a ready-made
`FieldFilteringManager` instance instead of a config, leave it as is and log
that the InStore rules were not added.

## 7. Docs (each phase)

- `README.md`: a new "InStore" section after "Customer context":
  - the flags and environment variables;
  - admin only, and that a tenant id is required;
  - the token outcome that applies;
  - `manage_project` for client credentials (D6);
  - that `delete_*` is not exposed (D4).
    Add the InStore rows to the "Individual Tools" table as each phase ships.
- `server.json`: add `--instoreTenantId`, `--instoreApiUrl` and the
  `INSTORE_TENANT_ID`, `INSTORE_API_URL` environment variables, with
  descriptions in the existing style.
- `modelcontextprotocol/README.md` and `modelcontextprotocol/.env.template`:
  the same two settings.

## 8. Tests

| File                                                                 | Cases                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `typescript/src/shared/__tests__/bridge.test.ts`                     | InStore resources are absent without `instoreTenantId`; present in the admin branch with it; absent in the customer, associate and store branches even with it; `methodName` gives `read_instore_locations`, `read_instore_tenant`; `resolveMethod('read_instore_locations')` resolves; `buildCoreConfiguration` sets `metadata.instore.tenantId` and `instoreApiUrl` (derived, and the override); `deriveInstoreUrl` for each InStore region |
| `typescript/src/shared/__tests__/api.run.test.ts`                    | An InStore method asks the factory for `apiKind: 'instore'`; the InStore client is built once with the InStore host; with `client_credentials`, the execution `authToken` is the cached access token for InStore and `''` for Platform (outcome B)                                                                                                                                                                                            |
| `typescript/src/utils/__tests__/resolve-tools-configuration.test.ts` | `all` and `read_all` expand to the InStore tools; the bridge then hides them without a tenant (so the expansion is harmless)                                                                                                                                                                                                                                                                                                                  |
| `modelcontextprotocol/src/test/index.test.ts`                        | `--instoreTenantId` and `INSTORE_TENANT_ID` parse; a badly formed tenant id throws; an `*_instore_*` tool without a tenant throws with the message from section 5; `--instoreApiUrl` parses                                                                                                                                                                                                                                                   |
| Field filtering                                                      | A tool result containing `clientSecret` comes back redacted when InStore is enabled                                                                                                                                                                                                                                                                                                                                                           |

Mock the tools-core handlers' client the way the existing bridge tests do. No
call reaches a real tenant.

## 9. Optional: a `delete` operation (D4)

Only if the product decision is to expose `delete_instore_*`. All of these
change together:

- `bridge.ts`:
  - `Op` gains `'delete'`;
  - the `resolveMethod` regex gains `delete`;
  - the InStore `baseOps` gain `delete` for payment processors, payment
    options and external modules;
  - the comment "`delete` is never exposed" is updated to "only for InStore
    resources".
- `types/configuration.ts`: `Permission` gains `'delete'`.
- `utils/scopes.ts`: `manage` scopes add `delete` to their permission list.
  Only resources whose `baseOps` include `delete` are affected, because
  `scopesToActions` copies only permissions present in `configuration.actions`.
- `utils/resolve-tools-configuration.ts`: no change; `all` already expands
  every accepted method.
- `modelcontextprotocol/agent.ts`: update the comment "(no tool deletes)".
  Annotations already come from tools-core, where `delete` is destructive.
- README: document the delete tools and that they are destructive.
- Tests: `resolveMethod('delete_instore_payment_options')`, and scope mapping
  with and without `manage_project`.

## 10. Changesets

One per phase:

```md
---
"@commercetools/commerce-agent": minor
"@commercetools/commerce-mcp": minor
---

Add InStore tools (<phase>): <tool list>. Requires --instoreTenantId.
```
