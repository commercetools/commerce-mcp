#!/usr/bin/env node

import {
  ACCEPTED_TOOLS,
  applyResolvedToolsToConfiguration,
  type AvailableNamespaces,
  type Configuration,
  CommercetoolsCommerceAgent,
  CommercetoolsCommerceAgentStreamable,
  AuthConfig,
  DEFAULT_HOST,
  LOOPBACK_HOSTNAMES,
  normalizeBindHost,
  resolveToolsForConfiguration,
} from '@commercetools/commerce-agent/modelcontextprotocol';
import {
  FieldFilteringManagerConfig,
  FieldFilteringRule,
  FieldFilteringHandler,
} from '@commercetools/processors';
import {StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import dotenv from 'dotenv';
import colors from 'colors';

const red = colors.red;
const yellow = colors.yellow;

type Options = {
  tools?: string[];
  customerId?: string;
  cartId?: string;
  isAdmin?: boolean;
  storeKey?: string;
  businessUnitKey?: string;
  instore?: boolean;
  instoreTenantId?: string;
  instoreApiUrl?: string;
  dynamicToolLoadingThreshold?: number;
  logging?: boolean;
  toolOutputFormat?: 'json' | 'tabular';
  fieldFiltering?: FieldFilteringManagerConfig;
};

type EnvVars = {
  clientId?: string;
  clientSecret?: string;
  authUrl?: string;
  projectKey?: string;
  apiUrl?: string;
  remote?: boolean;
  stateless?: boolean;
  port?: number;
  host?: string;
  allowedHosts?: string[];
  allowedOrigins?: string[];
  logging?: boolean;
  accessToken?: string;
  authType?: 'client_credentials' | 'auth_token';
};

const HIDDEN_ARGS = ['customerId', 'isAdmin', 'storeKey', 'businessUnitKey'];

const PUBLIC_ARGS = [
  'tools',
  'authType',
  'clientId',
  'clientSecret',
  'accessToken',
  'authUrl',
  'projectKey',
  'apiUrl',
  'instore',
  'instoreTenantId',
  'instoreApiUrl',
  'dynamicToolLoadingThreshold',
  'toolOutputFormat',
  'logging',
  'host',
  'port',
  'allowedHosts',
  'allowedOrigins',
];

const INSTORE_TENANT_ID = /^[0-9a-z]{4}(-[0-9a-z]{4}){3}$/i;

/** Properties of InStore responses and inputs that must never reach the model. */
const INSTORE_SECRET_PROPERTIES = [
  'clientSecret',
  'client_secret',
  'sync_api_key',
  'callback_api_key',
  'webhook_verification_key',
  'apiKey',
  'password',
  'token',
  'refreshToken',
];

/** Adds the InStore redaction rules, keeping any rules the user passed. */
export function withInstoreFieldFiltering(
  config?: FieldFilteringManagerConfig
): FieldFilteringManagerConfig {
  return {
    ...config,
    properties: [
      ...(config?.properties ?? []),
      ...INSTORE_SECRET_PROPERTIES.map((value) => ({
        value,
        caseSensitive: true,
        type: 'redact' as const,
      })),
    ],
  };
}

const ACCEPTED_ARGS = [...PUBLIC_ARGS, ...HIDDEN_ARGS];

export type {
  ToolResolutionMode,
  ToolsConfigurationResolution,
} from '@commercetools/commerce-agent/modelcontextprotocol';
export {
  ACCEPTED_TOOLS,
  applyResolvedToolsToConfiguration,
  resolveToolsForConfiguration,
} from '@commercetools/commerce-agent/modelcontextprotocol';

export function parseArgs(args: string[]): {options: Options; env: EnvVars} {
  const options: Options = {};
  const env: EnvVars = {};

  args.forEach((arg) => {
    if (arg.startsWith('--')) {
      const [key, value] = arg.slice(2).split('=');

      if (key == 'tools') {
        options.tools = value.replace(/\s+/g, '').split(',');
      } else if (key == 'authType') {
        env.authType = value as EnvVars['authType'];
      } else if (key == 'accessToken') {
        env.accessToken = value;
      } else if (key == 'clientId') {
        env.clientId = value;
      } else if (key == 'clientSecret') {
        env.clientSecret = value;
      } else if (key == 'authUrl') {
        env.authUrl = value;
      } else if (key == 'projectKey') {
        env.projectKey = value;
      } else if (key == 'apiUrl') {
        env.apiUrl = value;
      } else if (key == 'remote') {
        env.remote = value == 'true';
      } else if (key == 'stateless') {
        env.stateless = value == 'true';
      } else if (key == 'host') {
        env.host = value;
      } else if (key == 'allowedHosts') {
        env.allowedHosts = splitList(value);
      } else if (key == 'allowedOrigins') {
        env.allowedOrigins = splitList(value);
      } else if (key == 'port') {
        env.port = Number(value);
      } else if (key == 'customerId') {
        options.customerId = value;
      } else if (key == 'isAdmin') {
        options.isAdmin = value === 'true';
      } else if (key == 'dynamicToolLoadingThreshold') {
        options.dynamicToolLoadingThreshold = Number(value);
      } else if (key == 'toolOutputFormat') {
        if (value === 'json' || value === 'tabular') {
          options.toolOutputFormat = value;
        }
      } else if (key == 'fieldFiltering') {
        options.fieldFiltering = tryParseFieldFiltering(value);
      } else if (key == 'logging') {
        options.logging = value == 'true';
      } else if (key == 'cartId') {
        options.cartId = value;
      } else if (key == 'storeKey') {
        options.storeKey = value;
      } else if (key == 'businessUnitKey') {
        options.businessUnitKey = value;
      } else if (key == 'instore') {
        options.instore = value === undefined || value === 'true';
      } else if (key == 'instoreTenantId') {
        options.instoreTenantId = value;
      } else if (key == 'instoreApiUrl') {
        options.instoreApiUrl = value;
      } else {
        throw new Error(
          `Invalid argument: ${key}. Accepted arguments are: ${PUBLIC_ARGS.join(
            ', '
          )}`
        );
      }
    }
  });

  // Check if required tools arguments is present
  if (!options.tools) {
    if (!process.env.TOOLS) {
      throw new Error('The --tools arguments must be provided.');
    }

    options.tools = process.env.TOOLS.split(',');
  }

  // Validate tools against accepted enum values
  options.tools.forEach((tool: string) => {
    if (tool == 'all' || tool == 'read_all') {
      return;
    }
    if (!ACCEPTED_TOOLS.includes(tool.trim())) {
      throw new Error(
        `Invalid tool: ${tool}. Accepted tools are: ${ACCEPTED_TOOLS.join(
          ', '
        )}`
      );
    }
  });

  // Check for commercetools env vars
  env.authType =
    env.authType ||
    (process.env.AUTH_TYPE as EnvVars['authType']) ||
    'client_credentials';
  env.accessToken = env.accessToken || process.env.ACCESS_TOKEN;
  env.clientId = env.clientId || process.env.CLIENT_ID;
  env.clientSecret = env.clientSecret || process.env.CLIENT_SECRET;
  env.authUrl = env.authUrl || process.env.AUTH_URL;
  env.projectKey = env.projectKey || process.env.PROJECT_KEY;
  env.apiUrl = env.apiUrl || process.env.API_URL;

  env.remote = env.remote || process.env.REMOTE == 'true';
  env.logging = env.logging || process.env.LOGGING == 'true';
  env.stateless = env.stateless || process.env.STATELESS == 'true';
  env.host = env.host || process.env.HOST || DEFAULT_HOST;
  env.allowedHosts =
    env.allowedHosts || splitList(process.env.ALLOWED_HOSTS) || undefined;
  env.allowedOrigins =
    env.allowedOrigins || splitList(process.env.ALLOWED_ORIGINS) || undefined;
  env.port = env.port || Number(process.env.PORT);

  options.businessUnitKey =
    options.businessUnitKey || process.env.BUSINESS_UNIT_KEY;
  options.storeKey = options.storeKey || process.env.STORE_KEY;
  options.customerId = options.customerId || process.env.CUSTOMER_ID;
  options.isAdmin = options.isAdmin || process.env.IS_ADMIN === 'true';
  options.logging = options.logging || process.env.LOGGING == 'true';
  options.dynamicToolLoadingThreshold =
    options.dynamicToolLoadingThreshold ||
    (process.env.DYNAMIC_TOOL_LOADING_THRESHOLD
      ? Number(process.env.DYNAMIC_TOOL_LOADING_THRESHOLD)
      : undefined);

  if (
    (process.env.TOOL_OUTPUT_FORMAT &&
      process.env.TOOL_OUTPUT_FORMAT === 'tabular') ||
    process.env.TOOL_OUTPUT_FORMAT === 'json'
  ) {
    options.toolOutputFormat = process.env.TOOL_OUTPUT_FORMAT;
  }

  options.cartId = options.cartId || process.env.CART_ID;

  options.instore =
    options.instore || process.env.INSTORE === 'true' || undefined;
  options.instoreTenantId =
    options.instoreTenantId || process.env.INSTORE_TENANT_ID;
  options.instoreApiUrl = options.instoreApiUrl || process.env.INSTORE_API_URL;
  if (
    options.instoreTenantId &&
    !INSTORE_TENANT_ID.test(options.instoreTenantId)
  ) {
    throw new Error(
      'Invalid instoreTenantId: it must be the InStore Tenant ID, four groups of four letters or digits separated by hyphens (xxxx-xxxx-xxxx-xxxx).'
    );
  }
  if (
    options.tools?.some((tool) => tool.includes('_instore_')) &&
    !options.instore &&
    !options.instoreTenantId
  ) {
    throw new Error(
      'InStore tools need --instore (INSTORE=true) or --instoreTenantId (INSTORE_TENANT_ID).'
    );
  }

  // Validate required commercetools credentials based on auth type
  if (!env.authUrl || !env.projectKey || !env.apiUrl) {
    throw new Error(
      'Missing required options. Please make sure to provide the values for "authUrl", "apiUrl", "projectKey" or via environment variables (AUTH_URL, API_URL, PROJECT_KEY).'
    );
  }

  // Validate auth-specific requirements
  switch (env.authType) {
    case 'client_credentials':
      if (!env.clientId || !env.clientSecret) {
        throw new Error(
          'Missing required client credentials when "authType" is "client_credentials". Please make sure to provide the values for "clientId", "clientSecret" or via environment variables (CLIENT_ID, CLIENT_SECRET).'
        );
      }
      break;
    case 'auth_token':
      if (!env.remote && !env.accessToken) {
        throw new Error(
          'Missing required access token when "authType" is "auth_token". Please make sure to provide the value for "accessToken" or via environment variable (ACCESS_TOKEN).'
        );
      }
      break;
    default:
      throw new Error(
        `Invalid auth type: ${env.authType}. Supported types are: client_credentials, auth_token`
      );
  }

  return {options, env};
}

function tryParseFieldFiltering(
  fieldFilteringString: string
): FieldFilteringManagerConfig | never {
  let fieldFilteringConfig: FieldFilteringManagerConfig;
  try {
    fieldFilteringConfig = JSON.parse(fieldFilteringString);
  } catch (error) {
    throw new Error(
      `Invalid argument: fieldFiltering. Error parsing JSON: ${error}`,
      {cause: error}
    );
  }
  if (
    typeof fieldFilteringConfig !== 'object' ||
    fieldFilteringConfig === null ||
    Array.isArray(fieldFilteringConfig)
  ) {
    throw new Error(
      `Invalid argument: fieldFiltering. Value must be a stringified object of type FieldFilteringManagerConfig.`
    );
  }
  if (fieldFilteringConfig.paths) {
    if (!isFieldFilteringRuleArray(fieldFilteringConfig.paths)) {
      throw new Error(
        `Invalid argument: fieldFiltering.paths. Value must be a stringified array of type { type: "filter" | "redact", value: string, value: boolean }`
      );
    }
  }
  if (fieldFilteringConfig.properties) {
    if (!isFieldFilteringRuleArray(fieldFilteringConfig.properties)) {
      throw new Error(
        `Invalid argument: fieldFiltering.properties. Value must be a stringified array of type { type: "filter" | "redact", value: string, value: boolean }`
      );
    }
  }
  if (fieldFilteringConfig.whitelistPaths) {
    if (
      !isFieldFilteringRuleArray(
        // add value property to whitelistPaths depsite irrelevance to reuse isFieldFilteringRuleArray logic
        fieldFilteringConfig.whitelistPaths.map((path) => ({
          ...path,
          value: 'filter',
        }))
      )
    ) {
      throw new Error(
        `Invalid argument: fieldFiltering.whitelistPaths. Value must be a stringified array of type { value: string, value: boolean }`
      );
    }
  }
  if (fieldFilteringConfig.includes) {
    if (!isFieldFilteringRuleArray(fieldFilteringConfig.includes)) {
      throw new Error(
        `Invalid argument: fieldFiltering.includes. Value must be a stringified array of type { type: "filter" | "redact", value: string, value: boolean }`
      );
    }
  }
  if (fieldFilteringConfig.jsonRedactionText) {
    if (typeof fieldFilteringConfig.jsonRedactionText !== 'string') {
      throw new Error(
        `Invalid argument: fieldFiltering.jsonRedactionText. Value must be of type string`
      );
    }
  }
  if (fieldFilteringConfig.urlRedactionText) {
    if (typeof fieldFilteringConfig.urlRedactionText !== 'string') {
      throw new Error(
        `Invalid argument: fieldFiltering.urlRedactionText. Value must be of type string`
      );
    }
  }

  return fieldFilteringConfig;
}

function isFieldFilteringRuleArray(
  possibleRules: any
): possibleRules is FieldFilteringRule[] {
  if (!Array.isArray(possibleRules)) {
    return false;
  }
  return (
    possibleRules
      .map((rule) => isFieldFilteringRule(rule))
      .findIndex((bool) => bool === false) === -1
  );
}

function isFieldFilteringRule(
  possibleRule: any
): possibleRule is FieldFilteringRule {
  const rule = possibleRule as FieldFilteringRule;
  return (
    !!rule.value &&
    typeof rule.value === 'string' &&
    typeof rule.caseSensitive === 'boolean' &&
    (rule.type === 'filter' || rule.type === 'redact')
  );
}

function createAuthConfig(env: EnvVars): AuthConfig {
  const baseConfig = {
    authUrl: env.authUrl!,
    projectKey: env.projectKey!,
    apiUrl: env.apiUrl!,
  };

  switch (env.authType) {
    case 'client_credentials':
      return {
        type: 'client_credentials',
        clientId: env.clientId!,
        clientSecret: env.clientSecret!,
        ...baseConfig,
      };
    case 'auth_token':
      return {
        type: 'auth_token',
        clientId: env.clientId!,
        clientSecret: env.clientSecret!,
        accessToken: env.accessToken!,
        ...baseConfig,
      };
    default:
      throw new Error(`Unsupported auth type: ${env.authType}`);
  }
}

function splitList(value?: string): string[] | undefined {
  if (!value) return undefined;

  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  return entries.length > 0 ? entries : undefined;
}

/**
 * Hostnames the server will answer for. Loopback always works; the interface
 * it was told to bind is added so addressing the server by that address works
 * without extra configuration, and `--allowedHosts` covers the rest (a domain
 * in front of a proxy, a container hostname, ...).
 */
function resolveAllowedHosts(env: EnvVars): string[] {
  const hosts = new Set([...LOOPBACK_HOSTNAMES, ...(env.allowedHosts ?? [])]);

  const host = env.host;
  if (host && !isWildcardHost(host)) {
    hosts.add(host);
  }

  return [...hosts];
}

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1'];

/** Hosts that mean "listen on every interface" rather than a single address. */
const WILDCARD_HOSTS = ['0.0.0.0', '::', '::0', '*', ''];

function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.includes(host) || host.startsWith('127.');
}

function isWildcardHost(host: string): boolean {
  return WILDCARD_HOSTS.includes(host.trim());
}

/**
 * Binding beyond loopback puts the server on the network, where anything that
 * can reach the port can talk to it. That is a legitimate choice behind a
 * gateway, but it should never happen without the operator noticing — and a
 * wildcard bind deserves a louder warning than a single chosen interface,
 * since it also covers interfaces the operator may not have had in mind.
 */
function warnIfPubliclyBound(host: string) {
  if (isLoopbackHost(host)) return;

  const exposure = isWildcardHost(host)
    ? `bound to ${host || '0.0.0.0'} — every network interface on this machine, including\n` +
      `   any that is publicly routable`
    : `bound to ${host}, so it is reachable from outside this machine`;

  console.error(
    yellow(
      `\n\u26a0\ufe0f  The MCP server is ${exposure}.\n` +
        `   Callers still need a valid "Authorization: Bearer <token>" header, but make sure the port\n` +
        `   is only exposed to networks you trust. Use --host=127.0.0.1 to keep it local.\n`
    )
  );
}

/**
 * Stateful mode is on its way out (DEVX-888). The 2026-07-28 spec removes
 * protocol sessions and `Mcp-Session-Id` entirely, and the v2 handler answers
 * the session operations (GET/DELETE) with 405.
 *
 * An audit found nothing kept across calls but the transport instance and the
 * token fingerprint that binds a session to its opener, so per-request auth
 * already covers what sessions were carrying. Nothing changes yet — this only
 * warns, because remote currently defaults to stateful and silently flipping
 * that would break clients mid-release.
 */
function warnIfStateful(stateless: boolean) {
  if (stateless) return;

  console.error(
    yellow(
      `\n\u26a0\ufe0f  Stateful session mode is deprecated and will be removed.\n` +
        `   The 2026-07-28 MCP spec has no protocol sessions, so this mode cannot carry\n` +
        `   forward. Nothing is stored across calls today beyond the session's own auth\n` +
        `   binding, which per-request credentials already provide.\n` +
        `   Pass --stateless=true to adopt the future default now.\n`
    )
  );
}

type MaybeServer = {
  address?: () => unknown;
  on?: (
    event: string,
    listener: (error: NodeJS.ErrnoException) => void
  ) => void;
};

/** True once the server actually holds an address. */
function isBound(server: unknown): boolean {
  const address = (server as MaybeServer)?.address;
  return typeof address === 'function' ? address.call(server) !== null : true;
}

function onServerError(
  server: unknown,
  listener: (error: NodeJS.ErrnoException) => void
) {
  const on = (server as MaybeServer)?.on;
  if (typeof on === 'function') on.call(server, 'error', listener);
}

export function handleError(error: any) {
  console.error(red('\n🚨  Error initializing commercetools MCP server:\n'));
  console.error(yellow(`   ${error.message}\n`));
}

export async function main() {
  dotenv.config({quiet: true});
  const {options, env} = parseArgs(process.argv.slice(2));

  // Create the CommercetoolsCommerceAgent instance
  const selectedTools = options.tools!;
  const fieldFilteringConfig =
    options.instore || options.instoreTenantId
      ? withInstoreFieldFiltering(options.fieldFiltering)
      : options.fieldFiltering;
  const configuration: Configuration = {
    actions: {},
    context: {
      customerId: options.customerId,
      isAdmin: options.isAdmin,
      dynamicToolLoadingThreshold: options.dynamicToolLoadingThreshold,
      toolOutputFormat: options.toolOutputFormat,
      cartId: options.cartId,
      storeKey: options.storeKey,
      businessUnitKey: options.businessUnitKey,
      instore: options.instore,
      instoreTenantId: options.instoreTenantId,
      instoreApiUrl: options.instoreApiUrl,
      logging: options.logging,
      fieldFiltering: fieldFilteringConfig
        ? new FieldFilteringHandler(fieldFilteringConfig)
        : undefined,
    },
  };

  const resolution = resolveToolsForConfiguration(
    selectedTools,
    Boolean(options.isAdmin)
  );
  applyResolvedToolsToConfiguration(configuration, resolution);

  const authConfig = createAuthConfig(env);

  // eslint-disable-next-line require-await
  async function getServer() {
    return CommercetoolsCommerceAgent.create({
      authConfig,
      configuration,
    });
  }

  if (env.remote) {
    warnIfStateful(Boolean(env.stateless));

    const streamServer = new CommercetoolsCommerceAgentStreamable({
      authConfig,
      configuration,
      stateless: env.stateless,
      allowedHosts: resolveAllowedHosts(env),
      allowedOrigins: env.allowedOrigins,
    });

    const port = env.port || 8080;
    // `*` and an empty value mean "every interface"; the OS needs 0.0.0.0.
    const host = normalizeBindHost(env.host);

    warnIfPubliclyBound(host);

    /**
     * Kept in a holder so the listen callback can read the server without a
     * binding that is still in its temporal dead zone should an app
     * implementation invoke the callback synchronously.
     */
    const bound: {server?: unknown} = {};

    bound.server = streamServer.listen(port, host, function () {
      /**
       * Express runs this callback even when the bind failed (an unresolvable
       * host leaves `address()` null), so confirm before claiming success —
       * the error handler below reports the failure instead.
       */
      if (!isBound(bound.server)) return;

      console.error(`Stream server listening on ${host}:${port}`);
    });

    /**
     * A bind failure — port already taken, address not available, a host that
     * does not resolve — arrives as an 'error' event. Left unhandled it kills
     * the process with no explanation of what went wrong.
     */
    onServerError(bound.server, (error) => {
      handleError(
        new Error(
          `Unable to bind ${host}:${port}${error.code ? ` (${error.code})` : ''}. ${error.message}`
        )
      );
      process.exitCode = 1;
    });
  } else {
    const server = await getServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('MCP server is running...');
  }
}
