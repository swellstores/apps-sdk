import { describeFilter } from '../test-helpers';

describeFilter('prototype isolation', (render) => {
  it('does not invoke inherited Object methods as filters', async () => {
    expect(await render('{{ 1 | valueOf }}')).toBe('1');
  });

  it('does not expose the engine through an inherited filter', async () => {
    const result = await render(
      '{% assign internal = 1 | valueOf %}{{ internal.liquid.locale }}',
    );

    expect(result).toBe('');
  });
});
