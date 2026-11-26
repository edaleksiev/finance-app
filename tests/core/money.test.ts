import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount, DEFAULT_FORMAT } from '../../src/core/money';

describe('parseAmount', () => {
  const cases: [string, number | null][] = [
    ['23,40', 2340], ['23.40', 2340], ['1.234,56', 123456], ['1,234.56', 123456],
    ['1234.5', 123450], [' 12 ', 1200], ['0', 0], ['-5', null], ['abc', null],
    ['', null], ['   ', null], ['1,2,3', null], ['12,345', 1234500], ['12.345', 1234500],
    ['1.234.567', 123456700], ['1,234,567', 123456700], ['1.2345', null], ['1,234.567', null],
    ['12a', null], ['5.', null], ['1.23.4', null], ['1234,567', null], ['12 5', null], ['.5', 50],
    ['1.234,5', 123450], ['0,05', 5],
    // a leading "0" group is never thousands grouping: decimal with at most 2 digits, otherwise invalid
    ['0,500', null], ['0.500', null], ['0,50', 50], ['0.5', 50], ['0.123,45', null], ['0,123.45', null], ['0.000.000', null],
  ];
  for (const [i, o] of cases) it(JSON.stringify(i), () => expect(parseAmount(i)).toBe(o));
});

describe('formatAmount', () => {
  it('formats EUR/TRY/unknown', () => {
    expect(formatAmount(123456, 'EUR')).toBe('1.234,56 €');
    expect(formatAmount(123456, 'TRY')).toBe('1.234,56 ₺');
    expect(formatAmount(123456, 'USD')).toBe('1.234,56 USD');
  });
  it('negatives and small values', () => {
    expect(formatAmount(-500, 'TRY')).toBe('-5,00 ₺');
    expect(formatAmount(5, 'EUR')).toBe('0,05 €');
    expect(formatAmount(0, 'EUR')).toBe('0,00 €');
  });
  it('custom format', () => {
    expect(formatAmount(123456789, 'EUR', { decimal: '.', group: ',' })).toBe('1,234,567.89 €');
    expect(formatAmount(123456, 'EUR', { decimal: ',', group: '' })).toBe('1234,56 €');
    expect(DEFAULT_FORMAT).toEqual({ decimal: ',', group: '.' });
  });
});
