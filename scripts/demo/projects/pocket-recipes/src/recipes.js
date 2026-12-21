/** Every ingredient the recipes need, the same ones added up, sorted by name. */
export function shoppingList(recipes) {
  const amounts = new Map();
  for (const { ingredients } of recipes) {
    for (const { name, grams } of ingredients) amounts.set(name, (amounts.get(name) ?? 0) + grams);
  }
  return [...amounts].map(([name, grams]) => ({ name, grams })).sort((a, b) => a.name.localeCompare(b.name));
}
