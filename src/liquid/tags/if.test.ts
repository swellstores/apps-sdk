import { describeTag } from '../test-helpers';

describeTag('if, blank and empty', (render) => {
  const data = { text: 'hi', none: '', cart: { items: [1] }, list: [] };

  it.each([
    ['text != blank', 'yes'],
    ['text == blank', 'no'],
    ['none == blank', 'yes'],
    ['none != blank', 'no'],
    ['missing == blank', 'yes'],
    ['missing != blank', 'no'],
    ['cart != empty', 'yes'],
    ['list == empty', 'yes'],
    ['list != empty', 'no'],
  ])('%s is %s', async (condition, expected) => {
    const html = await render(
      `{% if ${condition} %}yes{% else %}no{% endif %}`,
      data,
    );

    expect(html).toBe(expected);
  });
});
