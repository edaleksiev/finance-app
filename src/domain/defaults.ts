import type { Category } from './types';

const META: [string, string][] = [
  ['🛒', '#4caf50'], ['🧹', '#26a69a'], ['🍽️', '#ff7043'], ['🎬', '#ab47bc'], ['🚌', '#42a5f5'],
  ['🚬', '#8d6e63'], ['💡', '#fdd835'], ['🏠', '#5c6bc0'], ['💳', '#ef5350'], ['💊', '#ec407a'],
  ['👕', '#29b6f6'], ['🛋️', '#9ccc65'], ['🎁', '#ffa726'], ['📦', '#78909c'], ['❓', '#9e9e9e'],
];

const NAMES = {
  en: ['Groceries', 'Cleaning', 'Restaurant & Café', 'Entertainment', 'Transport', 'Tobacco', 'Bills', 'Rent', 'Loans & Installments', 'Health', 'Clothing', 'Home Goods', 'Gifts', 'Other', 'Uncategorized'],
  tr: ['Market', 'Temizlik', 'Restoran & Kafe', 'Eğlence', 'Ulaşım', 'Tütün', 'Faturalar', 'Kira', 'Kredi & Taksit', 'Sağlık', 'Giyim', 'Ev Eşyası', 'Hediye', 'Diğer', 'Kategorisiz'],
};

export function defaultCategories(lang: 'en' | 'tr'): Omit<Category, 'id'>[] {
  return NAMES[lang].map((name, i) => ({ name, icon: META[i][0], color: META[i][1] }));
}
