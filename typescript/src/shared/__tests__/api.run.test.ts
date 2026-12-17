import * as platformSdk from '@commercetools/platform-sdk';
import {
  CartsHandler,
  CustomersHandler,
  InstoreLocationsHandler,
  InstoreSessionHandler,
  OrderEditsHandler,
} from '@commercetools/tools-core';
import CommercetoolsAPI from '../api';
import type {AuthConfig} from '../../types/auth';

// Keep the ts-client builder inert so the CommercetoolsAPI constructor succeeds.
jest.mock('@commercetools/ts-client', () => {
  const builder = new Proxy(
    {},
    {
      get: (_t, prop) => (prop === 'build' ? () => ({}) : () => builder),
    }
  );
  return {ClientBuilder: jest.fn(() => builder)};
});

jest.mock('@commercetools/platform-sdk', () => ({
  createApiBuilderFromCtpClient: jest.fn(() => ({})),
}));

const authConfig = {
  type: 'auth_token',
  projectKey: 'proj-1',
  apiUrl: 'https://api.europe-west1.gcp.commercetools.com',
  authUrl: 'https://auth.europe-west1.gcp.commercetools.com',
  accessToken: 'tok',
} as unknown as AuthConfig;

describe('CommercetoolsAPI.run bridge dispatch', () => {
  afterEach(() => jest.restoreAllMocks());

  it('routes read_customers into the core CustomersHandler with a self-service scoped context', async () => {
    // Stub the handler execution so the SDK layer is never touched; assert the
    // ToolExecutionContext the bridge builds.
    const executeSpy = jest
      .spyOn(CustomersHandler.prototype, 'execute')
      .mockResolvedValue({id: 'cust-self'});

    const api = new CommercetoolsAPI(authConfig, {customerId: 'cust-self'});
    const result = await api.run('read_customers', {id: 'someone-else'});

    expect(result).toEqual({id: 'cust-self'});
    expect(executeSpy).toHaveBeenCalledTimes(1);
    const ctx = executeSpy.mock.calls[0][0];
    expect(ctx.toolName).toBe('read_customers');
    expect(ctx.configuration.projectKey).toBe('proj-1');
    expect(ctx.configuration.metadata?.customer).toEqual({
      typeId: 'customer',
      id: 'cust-self',
    });
    // params are forwarded (self-service scoping is enforced inside the handler).
    expect(ctx.parameters).toMatchObject({id: 'someone-else'});
  });

  it('injects context.storeKey into parameters for store-scoped calls', async () => {
    const executeSpy = jest
      .spyOn(CustomersHandler.prototype, 'execute')
      .mockResolvedValue({results: []});

    const api = new CommercetoolsAPI(authConfig, {storeKey: 'store-1'});
    await api.run('read_customers', {});

    const ctx = executeSpy.mock.calls[0][0];
    expect(ctx.parameters).toMatchObject({storeKey: 'store-1'});
  });

  it('routes replicate_carts to the core CartsHandler replicate operation', async () => {
    const replicateSpy = jest
      .spyOn(CartsHandler.prototype, 'replicate')
      .mockResolvedValue({id: 'cart-copy'} as never);

    const api = new CommercetoolsAPI(authConfig, {isAdmin: true});
    const result = await api.run('replicate_carts', {
      reference: {id: 'cart-1', typeId: 'cart'},
    });

    expect(result).toEqual({id: 'cart-copy'});
    expect(replicateSpy).toHaveBeenCalledTimes(1);
    expect(replicateSpy.mock.calls[0][0].toolName).toBe('replicate_carts');
  });

  it('routes apply_order_edits to the core OrderEditsHandler apply operation', async () => {
    const applySpy = jest
      .spyOn(OrderEditsHandler.prototype, 'apply')
      .mockResolvedValue({id: 'edit-1'} as never);

    const api = new CommercetoolsAPI(authConfig, {isAdmin: true});
    await api.run('apply_order_edits', {
      id: 'edit-1',
      editVersion: 1,
      resourceVersion: 3,
    });

    expect(applySpy).toHaveBeenCalledTimes(1);
  });

  it('gives InStore handlers a session store that survives between calls', async () => {
    const seen: unknown[] = [];
    jest
      .spyOn(InstoreSessionHandler.prototype, 'execute')
      .mockImplementation(async (ctx) => {
        seen.push(ctx.instoreSessionStore);
        if (ctx.toolName === 'create_instore_session') {
          await ctx.instoreSessionStore!.set(ctx, {
            token: 't',
            tenantId: 'abcd-1234-efgh-5678',
            clientId: 'c',
          });
          return {};
        }
        return ctx.instoreSessionStore!.get(ctx);
      });

    const api = new CommercetoolsAPI(authConfig, {instore: true});
    await api.run('create_instore_session', {});
    const session = await api.run('read_instore_session', {});

    expect(seen[0]).toBe(seen[1]);
    expect(session).toMatchObject({tenantId: 'abcd-1234-efgh-5678'});
  });

  it('puts the InStore configuration on the execution context', async () => {
    const executeSpy = jest
      .spyOn(InstoreLocationsHandler.prototype, 'execute')
      .mockResolvedValue({});

    const api = new CommercetoolsAPI(authConfig, {
      instoreTenantId: 'abcd-1234-efgh-5678',
    });
    await api.run('read_instore_locations', {});

    const ctx = executeSpy.mock.calls[0][0];
    expect(ctx.configuration.metadata).toMatchObject({
      instore: {tenantId: 'abcd-1234-efgh-5678'},
      instoreApiUrl: 'https://api.instore.europe-west1.gcp.commercetools.com',
    });
  });

  it('builds one InStore client per host, so a session can sit on another region', () => {
    const api = new CommercetoolsAPI(authConfig, {
      instore: true,
    }) as unknown as {
      getBridgeClient: (kind: string, url?: string) => unknown;
    };
    const home = api.getBridgeClient('instore');
    const other = api.getBridgeClient(
      'instore',
      'https://api.instore.us-central1.gcp.commercetools.com'
    );
    expect(api.getBridgeClient('instore')).toBe(home);
    expect(
      api.getBridgeClient(
        'instore',
        'https://api.instore.us-central1.gcp.commercetools.com'
      )
    ).toBe(other);
    expect(other).not.toBe(home);
  });

  it('does not give Platform handlers an InStore session store', async () => {
    const executeSpy = jest
      .spyOn(CustomersHandler.prototype, 'execute')
      .mockResolvedValue({});
    await new CommercetoolsAPI(authConfig, {isAdmin: true}).run(
      'read_customers',
      {}
    );
    expect(executeSpy.mock.calls[0][0].instoreSessionStore).toBeUndefined();
  });

  it('passes a custom execute function through unchanged', async () => {
    const api = new CommercetoolsAPI(authConfig, {isAdmin: true});
    const execute = jest.fn(() => Promise.resolve('custom-result'));

    const result = await api.run('any_custom_tool', {foo: 'bar'}, execute);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(result).toBe('custom-result');
  });

  it('throws on an unknown method', async () => {
    const api = new CommercetoolsAPI(authConfig, {isAdmin: true});
    await expect(api.run('not_a_real_tool', {})).rejects.toThrow(
      /Invalid method/
    );
  });

  it('uses createApiBuilderFromCtpClient to build the platform apiRoot', () => {
    // eslint-disable-next-line no-new
    new CommercetoolsAPI(authConfig, {isAdmin: true});
    expect(platformSdk.createApiBuilderFromCtpClient).toHaveBeenCalled();
  });
});
