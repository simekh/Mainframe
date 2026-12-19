import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shoppingList } from '../src/recipes.js';

const pancakes = { name: 'Pancakes', servings: 4, ingredients: [{ name: 'flour', grams: 250 }, { name: 'milk', grams: 500 }] };
const bread = { name: 'Bread', servings: 8, ingredients: [{ name: 'flour', grams: 500 }, { name: 'salt', grams: 10 }] };

test('the shopping list adds up what the recipes share', () => {
  assert.deepEqual(shoppingList([pancakes, bread]), [
    { name: 'flour', grams: 750 },
    { name: 'milk', grams: 500 },
    { name: 'salt', grams: 10 },
  ]);
});
