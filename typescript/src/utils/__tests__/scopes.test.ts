import {scopesToActions} from '../scopes';

const configuration = {
  actions: {
    'instore-external-module': {read: true, update: true, delete: true},
    customer: {read: true, update: true},
  },
};

describe('scopesToActions with delete', () => {
  it('keeps delete for an admin scope', () => {
    expect(scopesToActions(['manage_project'], configuration)).toEqual({
      'instore-external-module': {read: true, update: true, delete: true},
      customer: {read: true, update: true},
    });
  });

  it('does not add delete to resources that never had it', () => {
    const actions = scopesToActions(['manage_project'], configuration);
    expect(actions.customer).not.toHaveProperty('delete');
  });

  it('keeps delete out of a view-only scope', () => {
    const actions = scopesToActions(['view_customers'], configuration);
    expect(actions.customer).toEqual({read: true});
  });
});
